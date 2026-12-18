import {
  encodeCloudTemplateMessage,
  formatAppointmentDateParts,
  renderCloudTemplate,
  sanitizeTemplateParam,
  type CloudTemplateMessage,
} from "@/lib/whatsapp-cloud-templates";
import { prisma } from "@/lib/prisma";
import { PUBLIC_APP_URL } from "@/lib/public-url";
import {
  classifyConversation,
  classifyAttendanceReply,
  classifySellerTransferReply,
  generateLeadReply,
  TOOL_DEFINITIONS_CLINIC,
  TOOL_DEFINITIONS_STORE,
  type AgentTools,
  type ChatTurn,
  type AttendanceReplyDecision,
  type SellerTransferReplyDecision,
} from "@/lib/anthropic";
import {
  checkAvailability,
  createCalendarEvent,
  updateCalendarEvent,
  updateCalendarEventDescription,
  getRawBusyPeriods,
  BUSINESS_HOURS_START_UTC,
  BUSINESS_HOURS_END_UTC,
} from "@/lib/google-calendar";
import {
  getInstagramUserProfile,
  getInstagramConversationParticipantUsername,
  getInstagramProfilePicture,
  getInstagramConversationHistory,
  type InstagramConversationHistoryItem,
} from "@/lib/instagram";
import { PROFILE_PICTURE_REFRESH_WINDOW_MS } from "@/lib/lead-profile-picture-backfill";
import { decryptToken } from "@/lib/crypto";
import { computeAdaptiveDelaySeconds, FAST_REPLY_DELAY_SECONDS } from "@/lib/scheduler";
import { DEFAULT_CONVERSATION_SYSTEM_PROMPT } from "@/lib/default-prompt";
import {
  formatAppointmentConfirmationMessage,
  validateBrazilianPhone,
  formatBrazilianPhoneForDisplay,
  formatDateTimeLabel,
  sendWhatsappMessage,
  formatQualifiedLeadAlert,
  encodeWhatsappLocation,
  type WhatsappLocation,
} from "@/lib/whatsapp";
import {
  cancelPendingFollowUp,
  getSilenceHours,
  applyTemplateVariables,
  getFollowUpWindowSettings,
  isFollowUpMessage,
  renderFollowUpMessage,
} from "@/lib/follow-up";
import { nextValidSendTime } from "@/lib/follow-up-window";
import { toChatHistory, toLabeledChatHistory } from "@/lib/chat-history";
import {
  RESULT_PHOTO_MESSAGE_CONTENT,
  planResultPhotoDispatch,
  canSendResultPhoto,
  findBestResultPhotoMatch,
  textMentionsRegisteredCategory,
  buildResultPhotoHintContext,
  type ResultPhotoInput,
} from "@/lib/result-photo-message";
import { detectStagnation, STAGNATION_SIMILARITY_THRESHOLD, STAGNATION_WINDOW_SIZE } from "@/lib/loop-guard";
import { findMostRecentAttendedAppointment, buildReturningPatientContext } from "@/lib/returning-patient-context";
import { findMostRecentNoShowAppointment, buildNoShowReplyContext, buildColdLeadReengagementContext } from "@/lib/card-reply-context";
import { parseBrazilLocalDateTime, formatAsBrazilLocalDateTime, startOfBrazilDay } from "@/lib/timezone";
import { resolveBatchTimestamps } from "@/lib/message-batch-timestamps";
import { withConversationLock } from "@/lib/conversation-lock";
import { buildClinicAddressCard, buildClinicAddressMessage, claimAddressMessage, clinicMapLinks, encodeAddressCard } from "@/lib/clinic-location";

export { toChatHistory } from "@/lib/chat-history";

// Usado quando Clinic.confirmationVideoCaption está vazio (editável em
// /crm/clinicas/[id]/agente-ia) — ver a ferramenta scheduleAppointment mais abaixo.
const DEFAULT_CONFIRMATION_VIDEO_CAPTION = "Vou te mandar um vídeo rápido mostrando como é o nosso atendimento 🙂";

// Textos fixos do cartão de contato da clínica (Generic Template, ver
// sendInstagramGenericTemplateCard, instagram.ts) mandado ao lead que pede
// pra falar com humano, no lugar do link cru de WhatsApp em texto — pedido
// explícito: subtítulo e texto do botão sempre iguais, só o título (nome
// da clínica) e a URL do botão mudam por clínica/conversa.
export const CLINIC_CONTACT_CARD_SUBTITLE = "Fale com a equipe pelo WhatsApp";
export const CLINIC_CONTACT_CARD_BUTTON_TITLE = "Abrir WhatsApp";

// Bug real em produção: o cartão saía DE NOVO num turno sem nenhum pedido
// novo de humano (classificador reagindo a um pedido antigo que nunca
// "saiu" do histórico — ver classifierCutoff/clinicContactCardSentAt,
// mais abaixo). Mesmo com esse corte corrigido, um pedido LEGÍTIMO e novo
// dentro de uma janela curta (ex.: o lead insiste, ou pede de novo por
// impaciência) não deveria gerar um SEGUNDO cartão — a conversa já tem um
// válido por essa janela. Nomeada (não um número solto) pra deixar
// explícito o que esse intervalo significa.
export const CLINIC_CONTACT_CARD_RESEND_COOLDOWN_MS = 60 * 60 * 1000;

// Mesma validação de Lead.phone (ver validateBrazilianPhone/saveLeadPhone)
// aplicada a Clinic.clientWhatsappNumber — null/vazio/inválido (ex.:
// faltando DDD) devolve null, o que mantém o comportamento de sempre
// (escalar pra NEEDS_HUMAN) no branch de needsHuman, mais abaixo. Exportada
// só pra teste (mesmo padrão de buildAvailabilityCheck, acima) — é usada
// dentro de handleInboundInstagramMessage, que não dá pra testar direto.
export function resolveClinicWhatsappLink(clientWhatsappNumber: string | null | undefined): string | null {
  const validation = validateBrazilianPhone(clientWhatsappNumber ?? "");
  return validation.valid ? validation.e164 : null;
}

// Números que recebem o aviso do orçamento: só os válidos, sem repetir
// (o mesmo número escrito de jeitos diferentes conta uma vez).
export function resolveOwnerAlertNumbers(numbers: readonly string[]): string[] {
  const out: string[] = [];
  for (const n of numbers) {
    const e164 = resolveClinicWhatsappLink(n);
    if (e164 && !out.includes(e164)) out.push(e164);
  }
  return out;
}

// Monta e envia o aviso de lead qualificado a todos os números de uma conta
// STORE (ver AccountType, Clinic.ownerWhatsappNumbers, formatQualifiedLeadAlert),
// e marca a trava final de "uma vez só" (Conversation.qualifiedLeadAlertSentAt)
// — reaproveitada pelos 3 caminhos até esse aviso: pedido explícito de
// humano/mensagem hostil (classifyConversation, dentro de
// handleInboundInstagramMessage), confirmação explícita da oferta de
// transferência + WhatsApp dado (idem), e o timeout de 24h sem telefone
// (processSellerTransferTimeouts, abaixo — roda fora de qualquer turno,
// então nunca tem `lead`/`clinic`/`chatHistory` de uma closure pra
// reaproveitar; por isso todos os dados entram explícitos por parâmetro).
// Só envia quando há instância WhatsApp e ao menos um número válido. Envia
// a todos ao mesmo tempo; a falha de um não impede os outros e só fica no
// log. Marca qualifiedLeadAlertSentAt se ao menos um recebeu (não repete
// pros que já receberam); se todos falharem, não marca, pra tentar de novo
// (próximo turno, ou próximo ciclo do job de timeout).
async function sendQualifiedLeadAlert(params: {
  clinicId: string;
  conversationId: string;
  whatsappInstanceName: string | null;
  ownerWhatsappNumbers: readonly string[];
  leadName: string | null;
  leadPhone: string | null;
  leadIgUsername: string | null;
  reason: string | null;
  recentMessages: { sender: "LEAD" | "IA"; content: string }[];
}): Promise<void> {
  const targets = resolveOwnerAlertNumbers(params.ownerWhatsappNumbers);
  if (targets.length === 0) return;
  // Com WhatsApp oficial conectado, o aviso sai SÓ por ele (modelo, uma
  // mensagem por número, pela fila — falha fica "não enviou" no Status, sem
  // repetir); sem ele, pela Evolution como sempre.
  const cloudAccount = await prisma.whatsappCloudAccount.findUnique({ where: { clinicId: params.clinicId }, select: { id: true } });
  if (cloudAccount) {
    try {
      const contact = params.leadPhone ?? (params.leadIgUsername ? `@${params.leadIgUsername} (Instagram)` : "não informado");
      const leadLines = params.recentMessages.filter((m) => m.sender === "LEAD").slice(-3).map((m) => m.content);
      const resumo = params.reason?.trim() || leadLines.join(" / ");
      const alert = (to: string): CloudTemplateMessage => ({
        name: "vexo_aviso_lead",
        params: { nome: params.leadName ?? "", telefone: contact, resumo: sanitizeTemplateParam(resumo, 300) },
        to,
      });
      const now = new Date();
      await prisma.$transaction([
        ...targets.map((to) =>
          prisma.message.create({
            data: {
              conversationId: params.conversationId,
              direction: "OUTBOUND",
              sender: "SYSTEM",
              channel: "WHATSAPP",
              content: renderCloudTemplate(alert(to)),
              whatsappTemplate: encodeCloudTemplateMessage(alert(to)),
              status: "PENDING",
              scheduledFor: now,
            },
          })
        ),
        prisma.conversation.update({ where: { id: params.conversationId }, data: { qualifiedLeadAlertSentAt: now } }),
      ]);
    } catch (err) {
      console.error(`[vexo:store-alert] Falha ao enfileirar aviso pelo WhatsApp oficial (conversa=${params.conversationId}):`, err);
    }
    return;
  }
  const instanceName = params.whatsappInstanceName;
  if (!instanceName) return;
  try {
    const alertText = formatQualifiedLeadAlert({
      leadName: params.leadName,
      leadPhone: params.leadPhone,
      leadIgUsername: params.leadIgUsername,
      reason: params.reason,
      recentMessages: params.recentMessages,
    });
    const results = await Promise.allSettled(targets.map((to) => sendWhatsappMessage(instanceName, to, alertText)));
    results.forEach((r, i) => {
      if (r.status === "rejected") {
        console.error(`[vexo:store-alert] Falha ao avisar ${targets[i]} (conversa=${params.conversationId}):`, r.reason);
      }
    });
    if (!results.some((r) => r.status === "fulfilled")) return;
    await prisma.conversation.update({
      where: { id: params.conversationId },
      data: { qualifiedLeadAlertSentAt: new Date() },
    });
  } catch (err) {
    console.error(`[vexo:store-alert] Falha ao avisar dono/vendedor (conversa=${params.conversationId}):`, err);
  }
}

// Peça pura do backfill de histórico (ver bloco de backfill em
// handleInboundInstagramMessage, não testável direto) — recebe o que
// getInstagramConversationHistory devolveu e monta as linhas de Message
// pra createMany, já excluindo o que está no lote atual do webhook
// (currentBatchIds) pra não tentar duplicar a própria mensagem do lead que
// chegou agora. Dedupe final contra o que já existe no banco é por
// skipDuplicates (igMessageId é @unique no schema), não aqui.
export function buildHistoryBackfillRows(
  historyItems: InstagramConversationHistoryItem[],
  currentBatchIds: Set<string>,
  conversationId: string
): {
  conversationId: string;
  direction: "INBOUND" | "OUTBOUND";
  sender: "AI" | "LEAD";
  content: string;
  igMessageId: string;
  sentAt: Date;
  createdAt: Date;
  status: "SENT";
}[] {
  return historyItems
    .filter((item) => !currentBatchIds.has(item.igMessageId))
    .map((item) => ({
      conversationId,
      direction: item.fromBusiness ? ("OUTBOUND" as const) : ("INBOUND" as const),
      // AI (não SYSTEM): toChatHistory (chat-history.ts) exclui SYSTEM do
      // contexto da IA de propósito — pra isso realmente entrar no que a
      // IA lê, precisa ser um sender que vira turno "assistant". Mesma
      // convenção já usada pelo passo automático de WhatsApp do Follow-up
      // (follow-up.ts) pra conteúdo "mandado pela clínica", não gerado
      // palavra por palavra pela IA.
      sender: item.fromBusiness ? ("AI" as const) : ("LEAD" as const),
      content: item.text,
      igMessageId: item.igMessageId,
      sentAt: item.createdAt,
      createdAt: item.createdAt,
      status: "SENT" as const,
    }));
}

// Até onde cortar a janela do classificador (classifyConversation julga a
// conversa INTEIRA, não só a mensagem nova — ver comentário grande em
// handleInboundInstagramMessage) — usa o corte mais recente entre
// Conversation.humanReviewedAt (escalonamento resolvido manualmente por
// um humano) e Conversation.clinicContactCardSentAt (cartão de contato já
// enviado pra esse mesmo pedido). CAUSA RAIZ do bug real corrigido aqui:
// o cartão nunca escalona pra NEEDS_HUMAN (esse é o ponto dele), então
// humanReviewedAt nunca era marcado nesse caminho — sem
// clinicContactCardSentAt, o pedido de humano que gerou o cartão nunca
// "saía" do transcript, e a primeira mensagem comercial normal de um
// turno seguinte reclassificava needsHuman=true de novo, reenviando o
// cartão sem nenhum pedido novo. Função pura, extraída e exportada só
// pra teste (mesmo padrão de buildAvailabilityCheck, acima) — usada
// dentro de handleInboundInstagramMessage, que não dá pra testar direto.
export function resolveClassifierHistoryCutoff(params: {
  humanReviewedAt: Date | null;
  clinicContactCardSentAt: Date | null;
}): Date | null {
  return [params.humanReviewedAt, params.clinicContactCardSentAt].reduce<Date | null>(
    (latest, d) => (d && (!latest || d > latest) ? d : latest),
    null
  );
}

// Decide, pro turno atual, se o cartão de contato deve ser mandado e se a
// escalação pra NEEDS_HUMAN deve ser suprimida — separado do corte do
// classificador acima porque resolve um problema DIFERENTE: mesmo com o
// corte corrigindo a causa raiz (classificador não resuscita mais um
// pedido antigo), um pedido NOVO e legítimo de humano, repetido pelo lead
// dentro de uma janela curta (ex.: insistência, impaciência), ainda não
// deveria gerar um SEGUNDO cartão — ver CLINIC_CONTACT_CARD_RESEND_COOLDOWN_MS,
// acima. Em cooldown, a escalação continua suprimida mesmo assim (nunca
// escala só porque está em cooldown — a resposta certa é a IA responder
// normalmente, sem cartão novo e sem nenhuma instrução especial). Função
// pura, exportada só pra teste.
export function resolveClinicContactCardDecision(params: {
  needsHuman: boolean;
  hasValidClinicWhatsapp: boolean;
  clinicContactCardSentAt: Date | null;
  now: Date;
}): { suppressHumanEscalation: boolean; wantsHumanWithClinicWhatsapp: boolean } {
  const cardSentRecently = Boolean(
    params.clinicContactCardSentAt &&
      params.now.getTime() - params.clinicContactCardSentAt.getTime() < CLINIC_CONTACT_CARD_RESEND_COOLDOWN_MS
  );
  const suppressHumanEscalation = params.needsHuman && params.hasValidClinicWhatsapp;
  const wantsHumanWithClinicWhatsapp = suppressHumanEscalation && !cardSentRecently;
  return { suppressHumanEscalation, wantsHumanWithClinicWhatsapp };
}

// Monta o bloco de contexto pra IA quando o cartão de contato vai sair
// neste mesmo turno (ver clinicContactContext/wantsHumanWithClinicWhatsapp,
// mais abaixo) — ao contrário da versão anterior, a IA não recebe mais
// nenhum link ou número pra repassar: o cartão (com o botão "Abrir
// WhatsApp") é montado e enviado inteiramente pelo sistema, numa Message
// separada (ver buildClinicContactCardMessage e o bloco logo depois de
// generateLeadReply). Pedido explícito: a IA nunca deve escrever link nem
// número nesta resposta — só responder normalmente ao pedido do lead.
// Exportada só pra teste.
export function buildClinicContactContext(clinicName: string): string {
  return (
    `[O lead pediu para falar com a equipe/um humano. O sistema vai enviar, junto com esta sua ` +
    `resposta, um cartão clicável com o contato da ${clinicName} pelo WhatsApp — você NÃO deve ` +
    `escrever nenhum link, número de telefone ou instrução de como entrar em contato nesta ` +
    `resposta; o cartão já resolve isso. Só responda normalmente ao lead (ex.: confirmando que vai ` +
    `passar o contato da equipe), sem mencionar WhatsApp, número ou link nenhum.]`
  );
}

// Dados do cartão de contato guardados em Message.clinicContactCard (JSON)
// — mesmo padrão de PendingAttendanceStep/encodePendingAttendanceStep, mais
// abaixo: dispatchOneMessage (dispatch.ts) decodifica isso na hora de
// enviar pra montar o Generic Template (sendInstagramGenericTemplateCard,
// instagram.ts). clinicId só serve pra log/diagnóstico em caso de erro — a
// URL do botão já vem pronta em whatsappE164.
export type ClinicContactCard = { clinicId: string; clinicName: string; whatsappE164: string };

export function encodeClinicContactCard(card: ClinicContactCard): string {
  return JSON.stringify(card);
}

// null em qualquer JSON inválido/inesperado — mesmo espírito defensivo de
// decodePendingAttendanceStep, mais abaixo: um valor corrompido não pode
// travar o despacho da mensagem, só forçar o fallback em texto (ver
// dispatchOneMessage, dispatch.ts).
export function decodeClinicContactCard(raw: string): ClinicContactCard | null {
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof parsed.clinicId === "string" &&
      typeof parsed.clinicName === "string" &&
      typeof parsed.whatsappE164 === "string"
    ) {
      return parsed as ClinicContactCard;
    }
  } catch {
    // ignora — JSON inválido cai no null abaixo
  }
  return null;
}

// Texto de fallback mandado como mensagem de texto normal no lugar do
// cartão, só quando a Graph API rejeita o cartão (ver dispatchOneMessage,
// dispatch.ts) — nunca mostra o número da clínica, só o link de redirect
// do próprio VEXO (rota pública /c/[id], src/app/c/[id]/route.ts), que
// resolve pra https://wa.me/<dígitos> sem expor nenhum outro dado da
// clínica. Domínio público (PUBLIC_APP_URL), mesma ideia de
// src/app/acesso/[token]/route.ts (nunca inferida da requisição). Exportada
// só pra teste.
export function buildClinicContactFallbackText(clinicName: string, clinicId: string): string {
  return `Pra falar direto com a equipe da ${clinicName} pelo WhatsApp, é só clicar aqui: ${PUBLIC_APP_URL}/c/${clinicId}`;
}

// Sequência de confirmação de presença (apresentação -> vídeo institucional
// -> cafezinho -> frase final) — ver fireAttendanceConfirmationSequence,
// PendingAttendanceStep e dispatch.ts. Constantes nomeadas de propósito
// (antes eram números soltos dentro da função) — ajuste aqui pra mudar o
// timing sem precisar caçar literais pelo arquivo.
//
// Intervalo entre o fim do turno (ou o disparo do job de timeout) e a
// frase que anuncia o vídeo — a API do Instagram não deixa combinar texto
// + mídia numa única mensagem, então vídeo e apresentação saem sempre como
// dois envios separados.
//
// 10s -> 15s (ajuste anterior): o gap entre a resposta da IA (confirmação
// do agendamento) e a apresentação do vídeo era MENOR que o intervalo do
// worker de despacho (dispatchDueMessages, a cada 15s — ver
// DISPATCH_INTERVAL_MS, src/worker/index.ts) — mesmo com a âncora corrigida
// (afterScheduledFor buscado no banco, nunca no passado — ver
// fireAttendanceConfirmationSequence), ainda existia uma janela estrutural
// em que as duas mensagens caíam no MESMO ciclo de 15s e saíam coladas, sem
// pausa real entre elas. 15s elimina essa janela por completo: o gap
// agendado nunca é menor que o próprio intervalo do worker. Mantida nesse
// valor no ajuste atual (pedido explícito).
const ATTENDANCE_VIDEO_INTRO_DELAY_MS = 15_000;
// Vídeo, cafezinho e frase final: cada um ancorado no ENVIO REAL (sentAt,
// confirmado por dispatchDueMessages) do elo ANTERIOR — nunca num
// scheduledFor calculado adiantado no momento da criação de um elo mais
// cedo na cadeia. Mesmo motivo sempre: a Meta aceita o pedido de um vídeo
// rápido, mas busca/processa a mídia de forma assíncrona do lado deles —
// um elo de texto puro (entrega quase instantânea) agendado num relógio
// cego podia chegar ANTES do elo anterior mesmo com os scheduledFor/sentAt
// na ordem certa dos dois lados nossos. Ver PendingAttendanceStep,
// encodePendingAttendanceStep/decodePendingAttendanceStep e o uso em
// dispatch.ts — cada elo só é criado depois de CONFIRMAR o SENT do
// anterior, nunca em lote junto com ele (o que também garante, por
// construção, que dois elos consecutivos nunca saem no mesmo ciclo do
// dispatch: a Message do próximo elo não existe ainda quando o `due` do
// ciclo atual foi lido — só entra na consulta do ciclo seguinte).
//
// 10s -> 5s (ajuste pedido): investigação mostrou que o intervalo REAL
// entre apresentação e vídeo chegava a ~30s, bem acima deste valor
// nominal — não por ele estar errado, mas porque o elo criado aqui só era
// pego pelo PRÓXIMO ciclo do cron de 15s (dispatchDueMessages), somando
// até 15s de espera adicional + o próprio tempo de envio. A partir desta
// mudança, dispatch.ts agenda um despacho antecipado (scheduleEagerDispatch)
// pra este elo logo depois de criado, em vez de esperar o próximo ciclo —
// o intervalo real passa a bater perto deste valor nominal.
export const ATTENDANCE_VIDEO_DELAY_AFTER_INTRO_MS = 5_000;
// Exportada pra dispatch.ts reaproveitar o mesmo número, sem duplicar a
// constante. 20s -> 10s (ajuste pedido: toda a cadeia unificada em +10s
// por elo).
export const ATTENDANCE_TIP_DELAY_AFTER_VIDEO_MS = 10_000;
// Frase final ("Perfeito, até [dia].") — mesmo intervalo dos outros elos.
export const ATTENDANCE_FINAL_DELAY_AFTER_TIP_MS = 10_000;
// Mensagem de endereço (📍 + Google Maps + Waze, ver clinic-location.ts)
// — último elo da sequência, mesmo intervalo dos outros.
export const ATTENDANCE_ADDRESS_DELAY_MS = 10_000;
// Tempo de espera pela resposta do lead à pergunta de presença antes do
// job de timeout disparar a sequência sozinho (ver
// processAttendanceConfirmationTimeouts) — respeitando a janela de envio
// do follow-up (FollowUpSettings): se vencer fora da janela, adia pro
// próximo ciclo em que a janela estiver aberta, nunca descarta.
const ATTENDANCE_AUTO_SEND_AFTER_MS = 60 * 60 * 1000; // 1h

// Legenda cadastrada -> foto de resultado (ver send_result_photo,
// planResultPhotoDispatch em result-photo-message.ts). Quando a IA envia
// uma foto, o texto livre do turno é DESCARTADO (ver o bloco de criação
// da Message de resposta, mais abaixo) — a legenda (ou, sem legenda, a
// própria foto) passa a ser a ÚNICA coisa que sai neste turno, então não
// faz sentido herdar o delay adaptativo de uma resposta em texto normal
// (computeAdaptiveDelaySeconds): sai rápido, igual à apresentação da
// sequência de presença (ATTENDANCE_VIDEO_INTRO_DELAY_MS), só que bem mais
// curto — aqui não há nada antes pra esperar, a prioridade é minimizar o
// atraso total até a legenda/foto chegar.
export const RESULT_PHOTO_CAPTION_DELAY_MS = 2_000;
// Delay entre o ENVIO REAL (sentAt, confirmado por dispatchOneMessage) da
// legenda e o scheduledFor da foto — nunca um relógio cego calculado no
// momento em que a legenda foi criada. Mesmo motivo de sempre (ver
// ATTENDANCE_VIDEO_DELAY_AFTER_INTRO_MS, acima): a Meta aceita o pedido de
// enviar uma imagem rápido, mas processa a mídia de forma assíncrona do
// lado deles — por isso a Message da foto só é CRIADA depois que
// dispatch.ts confirma o SENT da legenda (ver PendingAttendanceStep
// "resultPhoto" e o despacho antecipado — scheduleEagerDispatch,
// dispatch.ts, mesmo mecanismo das PRs #99/#106/#107), nunca em lote junto
// com ela — garante a ordem (foto nunca antes da legenda) por construção,
// não só por scheduledFor/sentAt estarem na ordem certa.
export const RESULT_PHOTO_DELAY_AFTER_CAPTION_MS = 2_000;

// Áudio do orçamento (ver Clinic.budgetAudioUrl) — reaproveita os MESMOS
// dois delays de RESULT_PHOTO_CAPTION_DELAY_MS/RESULT_PHOTO_DELAY_AFTER_CAPTION_MS
// (acima) em vez de duplicar os mesmos dois números: o motivo é idêntico
// (texto sai rápido, a mídia em si só é CRIADA depois que dispatch.ts
// confirma o SENT do texto — nunca um relógio cego), só muda o que é
// encadeado (PendingAttendanceStep "budgetAudio" em vez de "resultPhoto").
//
// Texto fixo mandado ANTES do áudio, com o nome do lead — ver
// renderFollowUpMessage (follow-up.ts) pra como "{{primeiro_nome}}" é
// preenchido (removido com limpeza, nunca deixa vírgula sobrando, se o
// nome for desconhecido).
export const BUDGET_AUDIO_INTRO_TEXT = "Anotei seu número, {{primeiro_nome}}! 👇";
// Mandado no lugar do texto+áudio quando NÃO há áudio cadastrado
// (Clinic.budgetAudioUrl null), E reaproveitado como
// Message.budgetAudioFallbackText — dispatchOneMessage (dispatch.ts) manda
// este texto se o envio do áudio em si esgotar as tentativas e falhar.
export const BUDGET_AUDIO_FALLBACK_TEXT =
  "Anotei seu número, {{primeiro_nome}}! Daqui a pouco te chamo no WhatsApp pra falar do orçamento. Se puder, " +
  "já vai separando as medidas ou fotos do ambiente.";
// Conteúdo de EXIBIÇÃO (histórico da conversa no CRM) da Message do áudio
// em si — nunca mandado como texto de verdade ao lead (sendInstagramMessage
// manda mediaUrl como anexo, ignora `content` nesse caso; ver dispatch.ts).
// Mesmo papel exato de RESULT_PHOTO_MESSAGE_CONTENT (result-photo-message.ts).
export const BUDGET_AUDIO_MESSAGE_CONTENT = "[áudio do orçamento]";

// Usado quando Clinic.attendanceTipMessage está vazio (editável em
// /crm/clinicas/[id]/agente-ia) — mesmo padrão de
// DEFAULT_CONFIRMATION_VIDEO_CAPTION acima. Antes esse texto era escrito
// livremente pela própria IA a cada vez; agora é fixo (por clínica), pra
// garantir ordem (sempre depois do vídeo) e permitir disparo sem
// depender de uma mensagem nova do lead (ver timeout de 1h acima).
const DEFAULT_ATTENDANCE_TIP_MESSAGE =
  "Se puder, chegue uns 15 minutinhos antes, teremos um cafezinho te esperando.";

// Última mensagem da cadeia (ver ATTENDANCE_FINAL_DELAY_AFTER_TIP_MS acima)
// — mesmo padrão de DEFAULT_ATTENDANCE_TIP_MESSAGE: texto fixo por clínica
// (Clinic.attendanceFinalMessage), nunca escrito pela IA. "{{dia}}" é
// substituído por describeAppointmentDay (abaixo) — "amanhã", "hoje" ou o
// dia da semana, calculado a partir de Appointment.scheduledAt no momento
// em que a sequência começa (ver fireAttendanceConfirmationSequence). Sem
// exclamação/emoji/travessão (pedido explícito) — tom neutro, mesma família
// das outras mensagens fixas da sequência.
const DEFAULT_ATTENDANCE_FINAL_MESSAGE = "Perfeito, até {{dia}}.";

const WEEKDAY_NAMES_PT_BR = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

// "amanhã"/"hoje"/dia da semana, comparando o DIA em Brasília (startOfBrazilDay,
// src/lib/timezone.ts) do agendamento contra o de "agora" — nunca a
// diferença em horas corridas (um agendamento às 23h50 de "hoje" não pode
// virar "amanhã" só porque faltam poucas horas, e um às 00h10 de "amanhã"
// não pode virar "hoje" só por estar a poucas horas de distância).
function describeAppointmentDay(scheduledAt: Date, now: Date): string {
  const diffDays = Math.round(
    (startOfBrazilDay(scheduledAt).getTime() - startOfBrazilDay(now).getTime()) / (24 * 60 * 60 * 1000)
  );
  if (diffDays === 0) return "hoje";
  if (diffDays === 1) return "amanhã";
  // startOfBrazilDay devolve o instante UTC correspondente à meia-noite em
  // Brasília daquele dia — como o deslocamento fixo (+3h) nunca atravessa
  // a virada de dia em UTC partindo de 00:00 BRT, getUTCDay() já é o dia da
  // semana certo em Brasília, sem precisar de mais nenhuma conversão.
  return WEEKDAY_NAMES_PT_BR[startOfBrazilDay(scheduledAt).getUTCDay()]!;
}

function resolveAttendanceFinalMessage(clinicTemplate: string | null | undefined, scheduledAt: Date, now: Date): string {
  const template = clinicTemplate?.trim() || DEFAULT_ATTENDANCE_FINAL_MESSAGE;
  return template.replaceAll("{{dia}}", describeAppointmentDay(scheduledAt, now));
}

// Os 4 itens da sequência de confirmação de presença, SEMPRE nesta ordem
// (um item desmarcado é pulado — a ordem relativa dos que restam nunca
// muda): apresentação (frase antes do vídeo) -> vídeo -> cafezinho ->
// final. "intro" só pode aparecer junto de "video" (ver
// buildAttendanceSequenceItems, abaixo — a frase diz "vou te mandar um
// vídeo", não faz sentido sem ele).
// "address" (mensagem de endereço, ver clinic-location.ts) NUNCA vem de
// buildAttendanceSequenceItems — é anexado no fim da cadeia por
// fireAttendanceConfirmationSequence quando a conta tem endereço, pra ser
// sempre a ÚLTIMA mensagem do fluxo (depois da frase final).
export type AttendanceStepKind = "video" | "tip" | "final" | "address";
export type AttendanceSequenceItem = "intro" | AttendanceStepKind;

// Delay (ms) entre o ENVIO REAL (sentAt, confirmado por dispatchOneMessage)
// do item anterior que de fato saiu e a criação deste item — fixo por
// item, não por par de itens adjacentes: pular um item no meio não muda o
// delay de quem vem depois (ver ATTENDANCE_TIP_DELAY_AFTER_VIDEO_MS/
// ATTENDANCE_FINAL_DELAY_AFTER_TIP_MS, acima — os "10s entre mensagens"
// do pedido original). "video" só usa este valor quando vem depois de
// "intro" na mesma cadeia (dispatch.ts) — quando é o PRIMEIRO item ativo
// da sequência inteira (intro desmarcada/sem vídeo-habilitado), usa
// ATTENDANCE_VIDEO_INTRO_DELAY_MS em vez disso (ver
// fireAttendanceConfirmationSequence), o mesmo delay de entrada que
// qualquer item usaria se fosse o primeiro.
export const ATTENDANCE_ITEM_DELAY_MS: Record<AttendanceStepKind, number> = {
  video: ATTENDANCE_VIDEO_DELAY_AFTER_INTRO_MS,
  tip: ATTENDANCE_TIP_DELAY_AFTER_VIDEO_MS,
  final: ATTENDANCE_FINAL_DELAY_AFTER_TIP_MS,
  address: ATTENDANCE_ADDRESS_DELAY_MS,
};

// Monta a lista ORDENADA dos itens que vão sair de verdade, já aplicando
// as 2 regras de dependência do vídeo: "video" só entra se a caixinha
// estiver marcada E houver arquivo de verdade (hasVideoFile — mesmo sem
// isso já devendo estar garantido por quem salva a configuração, checado
// de novo aqui, defensivo); "intro" só entra se "video" também entrar
// (nunca manda a frase "vou te mandar um vídeo" sem o vídeo). Lista vazia
// = nenhum item ativo = a sequência não dispara (ver
// fireAttendanceConfirmationSequence).
export function buildAttendanceSequenceItems(
  flags: { introEnabled: boolean; videoEnabled: boolean; tipEnabled: boolean; finalEnabled: boolean },
  hasVideoFile: boolean
): AttendanceSequenceItem[] {
  const videoIncluded = flags.videoEnabled && hasVideoFile;
  const introIncluded = flags.introEnabled && videoIncluded;

  const items: AttendanceSequenceItem[] = [];
  if (introIncluded) items.push("intro");
  if (videoIncluded) items.push("video");
  if (flags.tipEnabled) items.push("tip");
  if (flags.finalEnabled) items.push("final");
  return items;
}

// Decide se a IA deve ser instruída a NÃO se despedir neste turno (ver
// attendanceConfirmedContext, handleInboundInstagramMessage) — só quando a
// sequência de confirmação de presença vai disparar no fim deste mesmo
// turno (decision === "NAO_REMARCA") E a mensagem FINAL dela está
// marcada pra sair. Com a final desmarcada, nenhuma frase de encerramento
// sai pelo código (mesmo que vídeo/cafezinho disparem), então a IA
// precisa se despedir normalmente — nunca fica sem despedida nenhuma.
export function shouldSuppressAiFarewell(
  decision: AttendanceReplyDecision | undefined,
  flags: { introEnabled: boolean; videoEnabled: boolean; tipEnabled: boolean; finalEnabled: boolean },
  hasVideoFile: boolean
): boolean {
  if (decision !== "NAO_REMARCA") return false;
  return buildAttendanceSequenceItems(flags, hasVideoFile).includes("final");
}

// Sinal que a IA usa pra dizer "não tenho nada a acrescentar neste turno,
// não mande nenhuma mensagem minha" — ver o bloco que cria a Message da
// IA, mais abaixo (reply.text === NO_AI_REPLY_SIGNAL não cria Message
// nenhuma). Esta constante NUNCA é escrita em Clinic.aiSystemPrompt nem no
// prompt padrão — a instrução de QUANDO usar este sinal é combinada
// manualmente no prompt de cada clínica (fora deste código); aqui só fica
// a detecção. Pedido explícito (item 2 do ajuste de 3 pontos): depois que
// o lead confirma presença, a sequência automática (aviso + vídeo +
// cafezinho, ver fireAttendanceConfirmationSequence) já cobre tudo — a IA
// só deve escrever alguma coisa se o lead tiver dito mais alguma coisa
// (uma pergunta, um agradecimento) além da própria confirmação.
export const NO_AI_REPLY_SIGNAL = "SEM_RESPOSTA";

// Instrução interna (nunca Clinic.aiSystemPrompt nem o prompt padrão) pra
// avisar a IA que o lead ACABOU de confirmar presença — usada em
// attendanceConfirmedContext, handleInboundInstagramMessage. Reaproveita a
// MESMA condição de "o lead confirmou" que shouldSuppressAiFarewell já usa
// (decision === "NAO_REMARCA"), nunca uma segunda detecção.
//
// Bug real corrigido: com a sequência de confirmação de presença
// desligada (as 4 caixinhas da PR #252 desmarcadas, ou sem vídeo
// cadastrado — ver buildAttendanceSequenceItems), nenhum aviso chegava à
// IA, que respondia qualquer coisa sem sentido a um "sim, claro." (ex.:
// "Por nada."). Dois avisos possíveis, nunca os dois juntos:
//
// - sequência VAI mandar a frase final (willSuppressFarewell=true, ver
//   shouldSuppressAiFarewell): a IA não pode se despedir, pra não
//   duplicar a despedida que o sistema já vai mandar separadamente.
// - lead confirmou, mas NADA mais vai sair depois (sequência desligada,
//   caixinha da final desmarcada, ou sem vídeo): a IA PODE (e deve) se
//   despedir ela mesma neste turno — sem este aviso, ela nem saberia que
//   o lead tinha confirmado.
export function buildAttendanceConfirmedContext(
  decision: AttendanceReplyDecision | undefined,
  flags: { introEnabled: boolean; videoEnabled: boolean; tipEnabled: boolean; finalEnabled: boolean },
  hasVideoFile: boolean
): string | null {
  if (decision !== "NAO_REMARCA") return null;

  if (shouldSuppressAiFarewell(decision, flags, hasVideoFile)) {
    return (
      `[O lead acabou de confirmar presença. O sistema já vai enviar, automaticamente e na ordem ` +
      `certa, todo o resto (aviso do vídeo, o vídeo, e a mensagem do cafezinho) — você NÃO precisa ` +
      `escrever nada sobre isso. Se o lead não disse mais nada além de confirmar a presença, não ` +
      `escreva absolutamente nada: responda SOMENTE com o sinal combinado de "sem resposta" (sem ` +
      `nenhum outro texto, nenhuma pontuação extra, nenhuma saudação). Se o lead tiver dito mais ` +
      `alguma coisa junto da confirmação (um agradecimento, uma pergunta, um aviso — ex.: "vou ` +
      `chegar atrasada"), responda só essa parte, de forma breve e natural, sem nenhuma despedida ` +
      `ou frase de encerramento (ex.: "até amanhã", "até mais", "nos vemos", "até sexta").]`
    );
  }

  return (
    `[O lead acabou de confirmar presença. Responda de forma breve e natural, confirmando ` +
    `que anotou (ex.: "te esperamos sábado às 9h") e pode se despedir normalmente — nenhuma ` +
    `outra mensagem automática vai sair depois desta. Não pergunte de novo se ele vai ` +
    `comparecer. Se o lead tiver dito mais alguma coisa junto da confirmação (uma pergunta, ` +
    `um aviso — ex.: "vou chegar atrasada"), responda essa parte normalmente.]`
  );
}

// Conteúdo de texto de um item da sequência — "video" não tem texto
// próprio (vai como mídia pura, ver mediaUrl no caller); os outros 3 usam
// o texto já resolvido (com o default aplicado quando o campo da clínica
// está vazio, ou "{{dia}}" substituído no caso da mensagem final).
export function attendanceItemContent(
  kind: AttendanceSequenceItem,
  // introText opcional — nunca usado fora de fireAttendanceConfirmationSequence
  // (o único lugar onde "intro" pode ser o kind), já que "intro" nunca
  // aparece em PendingAttendanceStep.remaining (ver comentário no tipo).
  texts: { introText?: string; tipText: string; finalText: string; addressText?: string | null }
): string {
  switch (kind) {
    case "intro":
      return texts.introText ?? "";
    case "video":
      return "[vídeo de confirmação de agendamento]";
    case "tip":
      return texts.tipText;
    case "final":
      return texts.finalText;
    case "address":
      return texts.addressText ?? "";
  }
}

// Carregado no campo Message.pendingAttendanceStep (JSON) — descreve os
// itens AINDA PENDENTES da sequência de confirmação de presença (o
// primeiro de `remaining` é o próximo a ser criado) e tudo que eles vão
// precisar (appointmentId/scheduledAtMs/mediaUrl/tipText/finalText viajam
// por toda a cadeia, resolvidos uma única vez em
// fireAttendanceConfirmationSequence). Ver dispatch.ts — só é consumido
// depois de confirmar o SENT do item atual. `remaining` nunca inclui
// "intro" (só pode ser o PRIMEIRO item da sequência inteira, sempre
// criado direto em fireAttendanceConfirmationSequence, nunca através
// desta cadeia).
//
// "resultPhoto" (abaixo) é um elo de um fluxo TOTALMENTE diferente —
// legenda cadastrada -> foto de resultado (ver send_result_photo,
// RESULT_PHOTO_DELAY_AFTER_CAPTION_MS) — sem nenhuma relação com
// agendamento/presença. Reaproveita este mesmo campo/tipo/mecanismo de
// despacho antecipado (scheduleEagerDispatch, dispatch.ts) só pra não
// precisar de uma coluna nova (sem migration): o problema é idêntico —
// a foto só pode ser CRIADA depois que a legenda foi confirmada SENT, e
// precisa saber rápido depois disso, sem esperar o próximo ciclo do cron.
// Nunca altera o comportamento da sequência de presença.
export type PendingAttendanceStep =
  | {
      next: "attendance";
      remaining: AttendanceStepKind[];
      mediaUrl: string | null;
      tipText: string;
      finalText: string;
      // Texto pronto da mensagem de endereço (ver buildClinicAddressMessage,
      // clinic-location.ts), resolvido uma vez no início da sequência —
      // só presente quando "address" está em `remaining`.
      addressText?: string | null;
      appointmentId: string;
      scheduledAtMs: number;
    }
  | { next: "resultPhoto"; mediaUrl: string }
  // Terceiro elo reaproveitando o mesmo mecanismo — áudio do orçamento,
  // contas STORE (ver BUDGET_AUDIO_INTRO_TEXT, mais abaixo, e
  // Clinic.budgetAudioUrl). `fallbackText` viaja junto pra
  // dispatchOneMessage (dispatch.ts) poder mandar esse texto no lugar se
  // o envio do áudio em si acabar falhando (ver Message.budgetAudioFallbackText).
  | { next: "budgetAudio"; mediaUrl: string; fallbackText: string };

export function encodePendingAttendanceStep(step: PendingAttendanceStep): string {
  return JSON.stringify(step);
}

// null em qualquer JSON inválido/inesperado — defensivo (nunca deveria
// acontecer, já que só este arquivo escreve este campo), mas um valor
// corrompido não pode travar o despacho da mensagem em si, só pular o
// próximo elo (mesmo espírito de "falha num elo nunca envia o próximo
// sozinho", ver comentário grande em fireAttendanceConfirmationSequence).
export function decodePendingAttendanceStep(raw: string): PendingAttendanceStep | null {
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      ((parsed.next === "attendance" && Array.isArray(parsed.remaining) && parsed.remaining.length > 0) ||
        parsed.next === "resultPhoto" ||
        parsed.next === "budgetAudio")
    ) {
      return parsed as PendingAttendanceStep;
    }
  } catch {
    // ignora — JSON inválido cai no null abaixo
  }
  return null;
}

// Resultado de recordInboundInstagramMessage (abaixo) — uma mensagem do
// lead JÁ GRAVADA no banco, assim que o webhook chega (sem esperar o
// debounce). sentAt já é o horário real resolvido (ver
// resolveBatchTimestamps) — a mesma Message, nunca recalculado de novo.
export type RecordedInboundMessage = {
  id: string;
  conversationId: string;
  clinicId: string;
  igUserId: string;
  leadIgScopedId: string;
  leadIgUsername?: string;
  text: string;
  igMessageId?: string;
  sentAt: Date;
  // true só quando ESTA mensagem, no instante em que foi gravada, reengajou
  // a conversa (voltou de FOLLOW_UP, ou ficou calada mais que o limiar de
  // silêncio — mesmo cálculo que já existia em handleInboundInstagramMessage,
  // agora feito por mensagem em vez de por lote, porque cada mensagem grava
  // e atualiza a Conversation no instante em que chega, não mais todas
  // juntas no fim do debounce). Sempre false pra uma mensagem redescoberta
  // via reentrega (ver recordInboundInstagramMessage) — reentrega nunca
  // reengaja de novo algo que já tinha sido tratado na gravação original.
  // Quem usa isto pro LOTE inteiro (handleInboundInstagramMessage) lê o
  // valor da PRIMEIRA mensagem do lote — é a mesma semântica de antes
  // (reengaged calculado uma vez, no início do lote).
  reengaged: boolean;
};

export type InboundInstagramEvent = {
  igUserId: string; // ID da conta profissional do Instagram da clínica (destinatária)
  leadIgScopedId: string;
  leadIgUsername?: string;
  clinicId: string;
  conversationId: string;
  // Em ordem cronológica, sempre com pelo menos 1 item. Mais de 1 quando o
  // debounce (ver src/lib/inbound-debounce.ts) agrupa mensagens do MESMO
  // lead chegando em sequência rápida — bug real reportado: o lead mandou
  // "Oi" e, poucos segundos depois, "Ainda não pensei nisso"; como cada
  // mensagem virava sua PRÓPRIA chamada desta função, a IA respondia "Oi"
  // isoladamente (um cumprimento solto) antes de sequer ter visto a
  // segunda mensagem, em vez de responder as duas juntas com o contexto
  // completo. Só a geração da resposta da IA considera o lote inteiro de
  // uma vez, não mensagem por mensagem — cada mensagem em si JÁ FOI
  // GRAVADA (ver recordInboundInstagramMessage, chamada no webhook, antes
  // do debounce) com seu próprio igMessageId (proteção de reentrega) e já
  // aparece no CRM assim que chega, sem esperar o lote fechar.
  messages: RecordedInboundMessage[];
};

// Fronteira entre a IA (que só fala em horário de Brasília, sem nenhuma
// conversão — ver src/lib/timezone.ts) e checkAvailability (que trabalha
// inteiramente em UTC, formato exigido pela API do Google Calendar). Toda
// a matemática de fuso fica aqui, nunca do lado do modelo.
//
// Bug real em produção, investigado a fundo depois de descartar o PR #33
// como causa: o lead questionou um horário JÁ CONFIRMADO ("tem certeza que
// às 10h está ocupado?"), a IA rechamou check_availability, viu esse
// horário como ocupado — CORRETO, o evento existe mesmo, foi a própria IA
// quem criou — e concluiu, errado, que havia um conflito de verdade,
// dizendo ao lead que o agendamento não era válido. Não é bug de fuso
// horário nem de escrita/leitura inconsistente no Google Calendar
// (confirmado: createCalendarEvent e checkAvailability sempre usam
// .toISOString() puro, sempre UTC, nunca há um campo timeZone separado
// pra divergir) — é a ausência de qualquer sinal dizendo à IA "esse
// horário ocupado é a SUA PRÓPRIA reserva". A ferramenta em si (freebusy
// do Google) não distingue "ocupado por mim" de "ocupado por outra
// pessoa" — nunca distinguiu — então essa distinção precisa ser feita
// aqui, cruzando o horário consultado com o Appointment ativo desta
// conversa, e devolvida explicitamente pra IA em vez de depender dela
// adivinhar pela ausência do horário em `slots`.
// onGoogleFailure: chamado só quando checkAvailability (a chamada de
// verdade ao Google) falha de fato — nunca em erro de parsing das datas
// (isso é a IA passando algo inválido, não uma falha de sistema). Bug real
// corrigido aqui: antes, QUALQUER erro dentro deste try (incluindo
// invalid_grant/token revogado/5xx do Google) virava só `{error:
// err.message}` devolvido pra IA — que podia acabar dizendo ao lead algo
// como "esse horário não está disponível", uma causa inventada pra um
// problema que não tinha nada a ver com a agenda estar ocupada. Agora esse
// caso é sinalizado pro chamador (handleInboundInstagramMessage) via este
// callback, que decide separadamente escalar pra revisão humana e mandar
// uma mensagem neutra ao lead — nunca "indisponível", nunca "confirmado".
// Exportado (só pra teste, ver conversation-pipeline.test.ts) — reaproveita
// o mesmo padrão já usado por toChatHistory (re-exportado no topo deste
// arquivo): expõe uma função internamente pura o bastante pra testar
// isolada, sem precisar montar todo o resto de handleInboundInstagramMessage.
// Instrução sobre o WhatsApp do lead (vai no bloco de contexto da IA).
// Já confirmado NESTA conversa: não pede de novo, nem numa remarcação, e
// cita o final do número salvo. Ainda não confirmado: pede antes de agendar
// (um número de outra conversa antiga nunca dispensa a pergunta — a pessoa
// do outro lado pode ser outra, ex.: filha usando o Instagram da mãe).
export function buildLeadWhatsappInstruction(confirmedThisConversation: boolean, savedPhone: string | null): string {
  const lastDigits = savedPhone?.replace(/\D/g, "").slice(-4);
  if (confirmedThisConversation && lastDigits) {
    return (
      `WhatsApp do lead NESTA conversa: já confirmado (termina em ${lastDigits}). Não peça o WhatsApp de novo, ` +
      `inclusive numa remarcação — use o número salvo e siga direto pro agendamento.`
    );
  }
  return (
    `WhatsApp do lead NESTA conversa: AINDA NÃO confirmado. Peça o WhatsApp antes de confirmar o agendamento, ` +
    `mesmo que o lead já tenha informado um número em outra conversa antiga — a pessoa do outro lado pode ser ` +
    `diferente (ex.: filha usando o Instagram da mãe). Assim que ele informar, chame save_lead_phone ` +
    `imediatamente. schedule_appointment recusa confirmar sem o WhatsApp confirmado nesta mesma conversa (pode ` +
    `ser na mesma mensagem em que você pergunta o nome, ou logo antes/depois).`
  );
}

// Registro enxuto de cada consulta da IA à agenda (o que pediu e o que
// veio), nos logs do Railway — filtrar por "[vexo:agenda]".
export function logAgendaCheck(
  tool: "check_availability" | "schedule_appointment",
  conversationId: string,
  requested: string,
  outcome: string
): void {
  console.log(`[vexo:agenda] ${tool} conversa=${conversationId} pediu=${requested} -> ${outcome}`);
}

export function buildAvailabilityCheck(
  clinicId: string,
  conversationId: string,
  onGoogleFailure: (reason: string) => void
): AgentTools["checkAvailability"] {
  return async ({ dateFromLocal, dateToLocal }) => {
    let dateFrom: string;
    let dateTo: string;
    try {
      dateFrom = parseBrazilLocalDateTime(dateFromLocal).toISOString();
      dateTo = parseBrazilLocalDateTime(dateToLocal).toISOString();
    } catch (err) {
      logAgendaCheck("check_availability", conversationId, `${dateFromLocal}..${dateToLocal}`, "datas inválidas");
      return { error: err instanceof Error ? err.message : "Datas inválidas." };
    }

    // Bug real corrigido (caso Mauro Camargo, 06/10 ~19:38): nada aqui
    // comparava dateFrom com dateTo antes de repassar os dois pro Google
    // como timeMin/timeMax — ao reconfirmar um horário específico ("9h
    // fica bom"), o modelo chamou check_availability com dateFromLocal ==
    // dateToLocal (tratando como um instante, não uma janela), gerando um
    // intervalo de largura ZERO. O Google rejeita isso com "The specified
    // time range is empty", que virava uma falha "real" de sistema
    // (NEEDS_HUMAN) pra um lead que só confirmou um horário normalmente.
    //
    // dateTo === dateFrom não é tratado como erro — é a forma mais comum
    // de o modelo pedir "esse horário específico está livre?", então
    // estende a janela sozinho pra 1h (mesma duração de todo agendamento,
    // ver createCalendarEvent) e segue a consulta normalmente, sem nunca
    // devolver isso como problema pra IA. Só dateTo < dateFrom (datas
    // realmente invertidas — sem leitura razoável) vira erro de
    // ferramenta, do mesmo jeito que qualquer outro argumento inválido já
    // tratado aqui (ex.: Datas inválidas acima) — o modelo corrige e tenta
    // de novo no mesmo turno, sem precisar de nenhuma instrução nova de
    // prompt.
    if (dateTo < dateFrom) {
      return {
        error:
          "dateToLocal não pode ser antes de dateFromLocal (intervalo invertido) — confira as duas datas e " +
          "tente de novo.",
      };
    }
    if (dateTo === dateFrom) {
      dateTo = new Date(new Date(dateFrom).getTime() + 60 * 60 * 1000).toISOString();
    }

    let slots: string[];
    try {
      slots = await checkAvailability(clinicId, dateFrom, dateTo);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Erro ao consultar o Google Calendar.";
      logAgendaCheck("check_availability", conversationId, `${dateFromLocal}..${dateToLocal}`, `erro do Google: ${message}`);
      onGoogleFailure(`Falha ao consultar disponibilidade no Google Calendar (check_availability): ${message}`);
      return {
        error:
          "Sistema de agenda temporariamente indisponível — isto é uma falha real do sistema, NÃO diga ao lead " +
          "que algum horário está confirmado ou indisponível; isso será resolvido manualmente pela equipe.",
      };
    }

    const ownAppointment = await prisma.appointment.findFirst({
      where: {
        conversationId,
        status: { in: ["SCHEDULED", "CONFIRMED"] },
        scheduledAt: { gte: new Date(dateFrom), lt: new Date(dateTo) },
      },
      orderBy: { createdAt: "desc" },
    });

    const result = {
      slots: slots.map((iso) => formatAsBrazilLocalDateTime(new Date(iso))),
      ...(ownAppointment ? { ownAppointmentLocal: formatAsBrazilLocalDateTime(ownAppointment.scheduledAt) } : {}),
    };

    logAgendaCheck(
      "check_availability",
      conversationId,
      `${dateFromLocal}..${dateToLocal}`,
      `livres=${JSON.stringify(result.slots)}${result.ownAppointmentLocal ? ` agendamento_atual=${result.ownAppointmentLocal}` : ""}`
    );

    return result;
  };
}

// Decisão pura (sem chamada de rede/banco) usada dentro de scheduleAppointment
// pra decidir se start/end estão realmente livres, ignorando especificamente
// o período ocupado que corresponde ao evento GOOGLE ATUAL do agendamento já
// ativo desta conversa (se houver um, via ownAppointmentWindow) — bug real
// corrigido: remarcar pra um horário que se sobrepõe ao horário ATUAL do
// próprio agendamento (ex.: 14:00 -> 14:30) era recusado como "não está
// livre", porque o evento antigo ainda está no Google até ser movido (mais
// abaixo, se este passo passar) e o freebusy do Google não distingue
// "ocupado por mim mesmo" de "ocupado por outra pessoa". Só ignora o período
// que bate EXATAMENTE com ownAppointmentWindow (mesmo start/end) — qualquer
// outro período ocupado na janela (evento de outra pessoa, ou algo que não
// bate exatamente) continua bloqueando normalmente.
// Exportada só pra teste (mesmo padrão de buildAvailabilityCheck, acima).
export function isSlotFreeIgnoringOwnAppointment(params: {
  start: Date;
  end: Date;
  rawBusy: { start?: string | null; end?: string | null }[];
  ownAppointmentWindow?: { start: Date; end: Date };
}): boolean {
  const { start, end, rawBusy, ownAppointmentWindow } = params;
  return !rawBusy.some((b) => {
    if (!b.start || !b.end) return false;
    const busyStart = new Date(b.start).getTime();
    const busyEnd = new Date(b.end).getTime();
    if (
      ownAppointmentWindow &&
      busyStart === ownAppointmentWindow.start.getTime() &&
      busyEnd === ownAppointmentWindow.end.getTime()
    ) {
      return false;
    }
    return start.getTime() < busyEnd && end.getTime() > busyStart;
  });
}

// Prisma não expõe sua classe de erro de violação de constraint única por
// import direto neste arquivo (nenhum outro ponto do código faz isso, ver
// grep por P2002 — não há precedente), então duck-typing no `code` basta:
// é o formato documentado de PrismaClientKnownRequestError, estável entre
// versões.
function isUniqueConstraintViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "P2002";
}

// Grava UMA mensagem do lead no banco ASSIM QUE o webhook chega, sem
// esperar o debounce (ver LEAD_DEBOUNCE_WINDOW_MS, inbound-debounce.ts).
//
// Bug real corrigido: antes desta função existir, a mensagem do lead só
// virava uma linha no banco quando o debounce estourava (15s de silêncio,
// até 30s sob carga contínua — ver MAX_DEBOUNCE_TOTAL_WAIT_MS) — então ela
// literalmente não existia ainda no CRM por esse tempo todo. Isso aparecia
// mal no vídeo de review do Meta: o lead manda "oi" e a tela não mostra
// nada por 15-20s, até a resposta da IA aparecer sozinha, sem a pergunta
// que a originou. Agora cada mensagem aparece no CRM no instante em que
// chega. O debounce continua existindo, só não decide mais SE a mensagem
// é gravada — só decide QUANDO a IA processa o lote inteiro de uma vez
// (ver handleInboundInstagramMessage, chamada só depois que o debounce
// fecha, lendo do banco as mensagens que esta função já gravou — nunca
// grava elas de novo).
//
// Idempotência contra reentrega da Meta (webhook duplicado — documentado,
// acontece de verdade) ou contra duas requisições quase simultâneas da
// mesma mensagem: igMessageId é @unique no schema (ver model Message,
// prisma/schema.prisma). Duas camadas: 1) um findFirst ANTES de criar, já
// DENTRO do lock por lead (evita a maior parte dos casos sem gastar uma
// violação de constraint); 2) um catch do código P2002 (violação de
// unique) ao redor da escrita em si, como rede de segurança final contra
// uma corrida genuína entre dois processos — sem isso, a checagem do item
// 1 sozinha teria uma janela TOCTOU entre o findFirst e o create/$transaction.
// Em qualquer dos dois casos, devolve os dados da mensagem JÁ existente —
// nunca lança, nunca duplica.
//
// withConversationLock pela MESMA chave que route.ts usa pra serializar o
// processamento do lote no debounce (`${igUserId}:${leadIgScopedId}`) —
// evita duas mensagens quase simultâneas do MESMO lead criando duas
// Conversation (ou dois Lead) em paralelo na primeira mensagem de um lead
// novo, e serializa os updates de Conversation (lastLeadMessageAt/status)
// entre mensagens consecutivas do mesmo lote.
export async function recordInboundInstagramMessage(
  params: {
    igUserId: string;
    leadIgScopedId: string;
    leadIgUsername?: string;
    text: string;
    igMessageId?: string;
    timestamp: Date;
  },
  // Mesmo motivo de sempre (ver handleInboundInstagramMessage, abaixo):
  // só pra gravar de volta o motivo do descarte em WebhookLog quando a
  // conta não é encontrada.
  webhookLogId?: string
): Promise<RecordedInboundMessage | null> {
  return withConversationLock(`${params.igUserId}:${params.leadIgScopedId}`, async () => {
    let igAccount = await prisma.instagramAccount.findFirst({
      where: { igUserId: params.igUserId },
      include: { clinic: true },
    });

    if (!igAccount) {
      // Auto-correção — mesma lógica e mesmo motivo de
      // handleInboundInstagramMessage (ver comentário grande lá, mantido
      // intacto): só corrige sozinho quando existe EXATAMENTE uma conta
      // ainda não confirmada.
      const unverified = await prisma.instagramAccount.findMany({
        where: { webhookIdVerified: false },
        include: { clinic: true },
      });

      const [onlyUnverified] = unverified;
      if (unverified.length === 1 && onlyUnverified) {
        const previousId = onlyUnverified.igUserId;
        igAccount = await prisma.instagramAccount.update({
          where: { id: onlyUnverified.id },
          data: { igUserId: params.igUserId, webhookIdVerified: true },
          include: { clinic: true },
        });
        const reason =
          `ID do webhook corrigido automaticamente pra clínica "${igAccount.clinic.name}": ` +
          `${previousId} → ${params.igUserId} (primeiro evento real confirmou o valor).`;
        console.warn(`[vexo] ${reason}`);
        if (webhookLogId) {
          await prisma.webhookLog
            .update({ where: { id: webhookLogId }, data: { matchFailureReason: reason } })
            .catch((err) => console.error("[vexo] Falha ao gravar correção automática de ID no WebhookLog:", err));
        }
      } else {
        const knownAccounts = await prisma.instagramAccount.findMany({
          select: { igUserId: true, igUsername: true },
        });
        const reason =
          `Nenhuma InstagramAccount encontrada pra igUserId="${params.igUserId}" (vindo do webhook) — ` +
          `${unverified.length === 0 ? "nenhuma" : unverified.length} conta(s) não confirmada(s), auto-correção pulada ` +
          `por ambiguidade. Contas conhecidas no banco: ${
            knownAccounts.length
              ? knownAccounts.map((a) => `${a.igUsername ?? "?"}=${a.igUserId}`).join(", ")
              : "(nenhuma)"
          }.`;
        console.warn(`[vexo] ${reason}`);
        if (webhookLogId) {
          await prisma.webhookLog
            .update({ where: { id: webhookLogId }, data: { matchFailureReason: reason } })
            .catch((err) => console.error("[vexo] Falha ao gravar motivo do descarte no WebhookLog:", err));
        }
        return null;
      }
    }
    const clinic = igAccount.clinic;

    // Camada 1 de idempotência (ver comentário grande da função) — se já
    // existe, devolve o que já foi gravado em vez de tentar de novo.
    if (params.igMessageId) {
      const existing = await prisma.message.findFirst({
        where: { igMessageId: params.igMessageId },
        select: { id: true, conversationId: true, content: true, sentAt: true, createdAt: true },
      });
      if (existing) {
        return {
          id: existing.id,
          conversationId: existing.conversationId,
          clinicId: clinic.id,
          igUserId: params.igUserId,
          leadIgScopedId: params.leadIgScopedId,
          leadIgUsername: params.leadIgUsername,
          text: existing.content,
          igMessageId: params.igMessageId,
          sentAt: existing.sentAt ?? existing.createdAt,
          reengaged: false,
        };
      }
    }

    const lead = await prisma.lead.upsert({
      where: { clinicId_igScopedId: { clinicId: clinic.id, igScopedId: params.leadIgScopedId } },
      update: { igUsername: params.leadIgUsername ?? undefined },
      create: {
        clinicId: clinic.id,
        igScopedId: params.leadIgScopedId,
        igUsername: params.leadIgUsername,
      },
    });

    let conversation = await prisma.conversation.findFirst({
      where: {
        leadId: lead.id,
        status: { in: ["NEW", "IN_CONVERSATION", "SCHEDULED", "FOLLOW_UP", "NEEDS_HUMAN"] },
      },
      orderBy: { createdAt: "desc" },
    });
    if (!conversation) {
      conversation = await prisma.conversation.create({
        data: { clinicId: clinic.id, leadId: lead.id, status: "NEW" },
      });
    }

    // sentAt: horário real resolvido do Instagram (clamp se ausente/
    // implausível — ver resolveBatchTimestamps, chamada aqui com um único
    // item porque cada mensagem agora é gravada sozinha, uma por vez,
    // nunca mais em lote).
    //
    // createdAt (coluna) é OMITIDO de propósito ao criar a Message abaixo
    // — é o cerne da correção do bug do cursor (ver comentário grande em
    // message-visibility.ts): deixa o Postgres atribuir @default(now())
    // no INSTANTE REAL da gravação, nunca o timestamp que a Meta reportou
    // (que pode chegar atrasado por uma entrega lenta da própria Meta).
    // messageVisibleAt() já trata INBOUND.createdAt como "o instante em
    // que a mensagem ficou visível pro atendente" — com isso, esse
    // instante é, de verdade, sempre "agora", nunca um horário passado que
    // o cursor de polling da tela já tinha deixado atrás. Mensagens de
    // BACKFILL (buildHistoryBackfillRows, chamadas de dentro de
    // handleInboundInstagramMessage, nunca daqui) continuam de propósito
    // com o createdAt histórico real — não são "live", o lead não está
    // esperando elas aparecerem agora.
    const sentAt = resolveBatchTimestamps([params.timestamp])[0]!.sentAt;
    const messageData = {
      conversationId: conversation.id,
      direction: "INBOUND" as const,
      sender: "LEAD" as const,
      content: params.text,
      igMessageId: params.igMessageId,
      sentAt,
    };

    // Conversa já escalonada pra humano: grava normalmente (pedido
    // explícito — hoje isso já valia via createMany, aqui é só uma
    // mensagem por vez), mas sem nenhum dos efeitos de reengajamento
    // abaixo (que só fazem sentido pra conversa ativa na IA).
    if (conversation.status === "NEEDS_HUMAN") {
      let message;
      try {
        message = await prisma.message.create({ data: messageData });
      } catch (err) {
        if (isUniqueConstraintViolation(err) && params.igMessageId) {
          const raced = await prisma.message.findFirst({ where: { igMessageId: params.igMessageId } });
          if (raced) {
            return {
              id: raced.id,
              conversationId: raced.conversationId,
              clinicId: clinic.id,
              igUserId: params.igUserId,
              leadIgScopedId: params.leadIgScopedId,
              leadIgUsername: params.leadIgUsername,
              text: raced.content,
              igMessageId: params.igMessageId,
              sentAt: raced.sentAt ?? raced.createdAt,
              reengaged: false,
            };
          }
        }
        throw err;
      }
      return {
        id: message.id,
        conversationId: conversation.id,
        clinicId: clinic.id,
        igUserId: params.igUserId,
        leadIgScopedId: params.leadIgScopedId,
        leadIgUsername: params.leadIgUsername,
        text: params.text,
        igMessageId: params.igMessageId,
        sentAt,
        reengaged: false,
      };
    }

    // Reengajamento (mesmo cálculo que já existia antes, só que agora por
    // MENSAGEM em vez de por lote — ver comentário grande do campo
    // `reengaged` em RecordedInboundMessage, acima). silenceHours: mesmo
    // limiar que dispara o follow-up automático (getSilenceHours,
    // follow-up.ts), pra não ter dois números diferentes definindo
    // "esfriou".
    const reopeningFromFollowUp = conversation.status === "FOLLOW_UP";
    const silenceHours = await getSilenceHours();
    const wentSilent =
      Boolean(conversation.lastLeadMessageAt) &&
      sentAt.getTime() - conversation.lastLeadMessageAt!.getTime() > silenceHours * 60 * 60 * 1000;
    const reengaged = reopeningFromFollowUp || wentSilent;

    const activeConversationId = conversation.id;
    const activeConversationStatus = conversation.status;
    let createdMessage: { id: string };
    try {
      const [created] = await prisma.$transaction([
        prisma.message.create({ data: messageData }),
        prisma.conversation.update({
          where: { id: activeConversationId },
          data: {
            lastLeadMessageAt: sentAt,
            lastMessageAt: sentAt,
            status: activeConversationStatus === "NEW" || reopeningFromFollowUp ? "IN_CONVERSATION" : activeConversationStatus,
            ...(reengaged ? { resultPhotoSentAt: sentAt } : {}),
          },
        }),
      ]);
      createdMessage = created;
    } catch (err) {
      if (isUniqueConstraintViolation(err) && params.igMessageId) {
        const raced = await prisma.message.findFirst({ where: { igMessageId: params.igMessageId } });
        if (raced) {
          return {
            id: raced.id,
            conversationId: raced.conversationId,
            clinicId: clinic.id,
            igUserId: params.igUserId,
            leadIgScopedId: params.leadIgScopedId,
            leadIgUsername: params.leadIgUsername,
            text: raced.content,
            igMessageId: params.igMessageId,
            sentAt: raced.sentAt ?? raced.createdAt,
            reengaged: false,
          };
        }
      }
      throw err;
    }

    // Lead respondeu durante uma sequência de follow-up ativa: fecha o(s)
    // log(s) aberto(s) e cancela qualquer mensagem de follow-up já
    // enfileirada (mas ainda não enviada) — mesmo efeito de sempre, só que
    // agora disparado na gravação imediata em vez de no fim do lote.
    if (reopeningFromFollowUp) {
      await cancelPendingFollowUp(activeConversationId, sentAt);
    }

    return {
      id: createdMessage.id,
      conversationId: activeConversationId,
      clinicId: clinic.id,
      igUserId: params.igUserId,
      leadIgScopedId: params.leadIgScopedId,
      leadIgUsername: params.leadIgUsername,
      text: params.text,
      igMessageId: params.igMessageId,
      sentAt,
      reengaged,
    };
  });
}

export async function handleInboundInstagramMessage(
  event: InboundInstagramEvent,
  // ID da linha em WebhookLog dessa requisição (ver
  // api/webhooks/instagram/route.ts) — só usado pra gravar de volta nela o
  // motivo do descarte quando a conta não é encontrada, tornando isso
  // visível na tela /crm/webhook-logs em vez de só um console.warn
  // perdido nos logs do Railway (sem acesso). Opcional pra não quebrar
  // quem já chamava essa função sem esse contexto.
  webhookLogId?: string
) {
  // Diagnóstico TEMPORÁRIO (ver comentário grande mais abaixo, junto do log
  // de timing do delay artificial) — marca o início do processamento deste
  // evento pra medir quanto tempo a classificação + geração da resposta da
  // IA consomem ANTES do delay artificial (computeAdaptiveDelaySeconds)
  // sequer entrar em jogo — separa "tempo de processamento real" de "delay
  // configurado", que são coisas diferentes mas se somam no tempo total que
  // o lead observa.
  const pipelineStartedAt = Date.now();

  // Cada mensagem do lote já foi gravada no banco por
  // recordInboundInstagramMessage (chamada no webhook, antes do debounce —
  // ver comentário grande dela e do tipo RecordedInboundMessage) — esta
  // função só LÊ o que já existe, nunca grava a mensagem do lead de novo.
  // Desduplica por id como rede de segurança final contra uma corrida rara
  // (duas requisições quase simultâneas da mesma reentrega, cada uma
  // passando pela checagem de idempotência de recordInboundInstagramMessage
  // antes da outra terminar de escrever — ver comentário grande da função):
  // sem isso, a MESMA Message apareceria duas vezes neste array, inflando
  // leadBatchText e potencialmente mudando firstResolvedAt/lastResolvedAt.
  const dedupedMessages = Array.from(new Map(event.messages.map((m) => [m.id, m])).values());
  const firstResolvedAt = dedupedMessages[0]!.sentAt;
  const lastResolvedAt = dedupedMessages[dedupedMessages.length - 1]!.sentAt;

  const igAccount = await prisma.instagramAccount.findUnique({
    where: { clinicId: event.clinicId },
    include: { clinic: true },
  });
  if (!igAccount) {
    // Não deveria acontecer — recordInboundInstagramMessage já resolveu
    // (ou criou) esta mesma conta pra conseguir gravar as mensagens do
    // lote. Mantido como rede de segurança (ex.: conta desconectada entre
    // a gravação e o debounce fechar) em vez de assumir que isto é
    // impossível.
    console.error(`[vexo] InstagramAccount não encontrada pra clinicId=${event.clinicId} (já tinha sido resolvida ao gravar as mensagens) — abortando processamento da IA.`);
    return;
  }
  const clinic = igAccount.clinic;

  const lead = await prisma.lead.findUnique({
    where: { clinicId_igScopedId: { clinicId: clinic.id, igScopedId: event.leadIgScopedId } },
  });
  if (!lead) {
    // Mesmo racional do igAccount acima: recordInboundInstagramMessage já
    // fez o upsert deste lead pra gravar as mensagens do lote.
    console.error(`[vexo] Lead não encontrado pra clinicId=${clinic.id} igScopedId=${event.leadIgScopedId} (já tinha sido resolvido ao gravar as mensagens) — abortando processamento da IA.`);
    return;
  }

  // O payload do webhook (event.sender.id) NUNCA traz nome/username do
  // lead — só o ID opaco (ver leadIgUsername acima, que na prática nunca
  // é preenchido por quem chama esta função a partir do webhook real).
  // Sem essa busca extra, Lead.name/igUsername ficam null pra sempre, e
  // {{primeiro_nome}} (ver applyTemplateVariables mais abaixo) substitui
  // certinho por uma string vazia — não é bug de substituição, é falta de
  // dado.
  //
  // Só tenta UMA VEZ por lead (nameLookupAttempted) — bug real em produção
  // encontrado ao investigar por que a busca "tentava de novo em toda
  // mensagem": pra uma conta pública normal, sem nada de privado, a busca
  // voltava vazia (sem "name" na resposta) EM TODA mensagem da conversa,
  // gastando uma chamada de API à toa a cada turno pra sempre, sem nunca
  // ter chance de dar certo (resultado consistente, não uma falha
  // transitória). @default(false) preserva a autocorreção pra leads já
  // existentes antes deste campo — a primeira mensagem seguinte ainda
  // tenta uma vez. Best effort, uma falha aqui não pode impedir a
  // conversa de continuar — mas registra o resultado (sucesso, falha ou
  // "sem nome retornado") em WebhookLog.processingError, senão uma falha
  // nessa chamada específica ficaria invisível pra sempre (só no console
  // do Railway, sem acesso), indistinguível de "a Meta genuinamente não
  // devolveu nome".
  if (!lead.name && !lead.nameLookupAttempted) {
    try {
      const profile = await getInstagramUserProfile(decryptToken(igAccount.accessTokenEnc), lead.igScopedId);
      if (profile.name) {
        await prisma.lead.update({ where: { id: lead.id }, data: { name: profile.name, nameLookupAttempted: true } });
        lead.name = profile.name;
      } else {
        await prisma.lead.update({ where: { id: lead.id }, data: { nameLookupAttempted: true } });
        if (webhookLogId) {
          await prisma.webhookLog
            .update({
              where: { id: webhookLogId },
              data: { processingError: `getInstagramUserProfile não devolveu "name" pra igScopedId=${lead.igScopedId} (resposta sem esse campo).` },
            })
            .catch((updateErr) => console.error("[vexo] Falha ao gravar diagnóstico de perfil do lead:", updateErr));
        }
      }
    } catch (err) {
      // NÃO marca nameLookupAttempted aqui — um erro pode ser transitório
      // (timeout, instabilidade da API), diferente de uma resposta válida
      // sem "name" (que é definitivo). Tenta de novo na próxima mensagem.
      console.error("[vexo] Falha ao buscar nome do perfil do lead:", err);
      if (webhookLogId) {
        const detail = err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err);
        await prisma.webhookLog
          .update({ where: { id: webhookLogId }, data: { processingError: `Falha ao buscar nome do lead: ${detail}`.slice(0, 4000) } })
          .catch((updateErr) => console.error("[vexo] Falha ao gravar diagnóstico de perfil do lead:", updateErr));
      }
    }
  }

  // Mesmo padrão do lookup de nome acima, endpoint diferente (Conversations
  // API, não o lookup de perfil por IGSID — ver comentário grande em
  // getInstagramConversationParticipantUsername, instagram.ts, pro porquê:
  // é o único jeito encontrado de obter o @ real do lead, já que o payload
  // do webhook nunca traz e o lookup de perfil só expõe "name"). Log
  // [vexo:username-lookup] permanente — sem acesso a log de produção neste
  // ambiente, é o único jeito de confirmar se esse endpoint está
  // funcionando de verdade contra uma conta real, e com qual resultado.
  if (!lead.igUsername && !lead.usernameLookupAttempted) {
    try {
      const { username } = await getInstagramConversationParticipantUsername(
        decryptToken(igAccount.accessTokenEnc),
        igAccount.igUserId,
        lead.igScopedId
      );
      if (username) {
        await prisma.lead.update({ where: { id: lead.id }, data: { igUsername: username, usernameLookupAttempted: true } });
        lead.igUsername = username;
        console.log(`[vexo:username-lookup] lead=${lead.id} igScopedId=${lead.igScopedId} -> @${username}`);
      } else {
        await prisma.lead.update({ where: { id: lead.id }, data: { usernameLookupAttempted: true } });
        console.log(`[vexo:username-lookup] lead=${lead.id} igScopedId=${lead.igScopedId} -> sem username na resposta`);
        if (webhookLogId) {
          await prisma.webhookLog
            .update({
              where: { id: webhookLogId },
              data: { processingError: `getInstagramConversationParticipantUsername não devolveu "username" pra igScopedId=${lead.igScopedId} (resposta sem esse campo, ou sem conversa encontrada).` },
            })
            .catch((updateErr) => console.error("[vexo] Falha ao gravar diagnóstico de username do lead:", updateErr));
        }
      }
    } catch (err) {
      // NÃO marca usernameLookupAttempted aqui — mesmo racional do lookup
      // de nome: um erro pode ser transitório, diferente de uma resposta
      // válida sem username (definitivo). Tenta de novo na próxima mensagem.
      console.error("[vexo:username-lookup] Falha ao buscar username do lead:", err);
      if (webhookLogId) {
        const detail = err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err);
        await prisma.webhookLog
          .update({ where: { id: webhookLogId }, data: { processingError: `Falha ao buscar username do lead: ${detail}`.slice(0, 4000) } })
          .catch((updateErr) => console.error("[vexo] Falha ao gravar diagnóstico de username do lead:", updateErr));
      }
    }
  }

  // Lookup automático da foto de perfil (por mensagem nova) — direto no
  // node do usuário por IGSID, MESMO produto/token já conectado (Instagram
  // Login), campo "profile_pic" (CONFIRMADO por teste real — ver
  // comentário grande em getInstagramProfilePicture, instagram.ts).
  // Substituiu o lookup via Business Discovery (produto SEPARADO, exigia
  // conexão própria E o lead ter conta Business/Creator E já ter @
  // descoberto) — esse aqui só precisa de um igScopedId real (guard
  // isRealIgScopedId, dentro de getInstagramProfilePicture), sem nenhum
  // dos outros pré-requisitos. Só a janela de refresh continua (ver
  // PROFILE_PICTURE_REFRESH_WINDOW_MS): URL de foto de perfil da Meta
  // costuma ser assinada/temporária.
  if (!lead.profilePictureFetchedAt || lead.profilePictureFetchedAt.getTime() < Date.now() - PROFILE_PICTURE_REFRESH_WINDOW_MS) {
    try {
      const { profilePictureUrl } = await getInstagramProfilePicture(decryptToken(igAccount.accessTokenEnc), lead.igScopedId);
      await prisma.lead.update({
        where: { id: lead.id },
        data: { profilePictureUrl: profilePictureUrl ?? null, profilePictureFetchedAt: new Date() },
      });
      lead.profilePictureUrl = profilePictureUrl ?? null;
      console.log(
        `[vexo:profile-picture-lookup] lead=${lead.id} igScopedId=${lead.igScopedId} -> ${profilePictureUrl ? "foto atualizada" : "sem foto na resposta"}`
      );
    } catch (err) {
      // NÃO marca profilePictureFetchedAt aqui — erro pode ser transitório
      // (rede, token expirado), tenta de novo na próxima mensagem.
      console.error("[vexo:profile-picture-lookup] Falha ao buscar foto de perfil do lead:", err);
      if (webhookLogId) {
        const detail = err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err);
        await prisma.webhookLog
          .update({ where: { id: webhookLogId }, data: { processingError: `Falha ao buscar foto de perfil do lead: ${detail}`.slice(0, 4000) } })
          .catch((updateErr) => console.error("[vexo] Falha ao gravar diagnóstico de foto de perfil do lead:", updateErr));
      }
    }
  }

  // A Conversation (nova ou já existente) já foi resolvida/criada por
  // recordInboundInstagramMessage ao gravar a primeira mensagem deste
  // lote — mesmo id pra todas as mensagens do mesmo lead dentro de um
  // lote (ver RecordedInboundMessage/InboundInstagramEvent). Busca direta
  // por id em vez de repetir a busca por leadId+status.
  const conversation = await prisma.conversation.findUnique({ where: { id: event.conversationId } });
  if (!conversation) {
    console.error(`[vexo] Conversation ${event.conversationId} não encontrada (já tinha sido resolvida ao gravar as mensagens) — abortando processamento da IA.`);
    return;
  }

  // Backfill do histórico ANTERIOR da conversa no Instagram (pedido
  // explícito). Cobre o que a própria clínica mandou ANTES desta resposta
  // do lead chegar ao VEXO (abordagem manual por outro app, card colado no
  // Direct pela secretária, lembrete automático) e qualquer resposta antiga
  // do lead que porventura falte — sem disparar a IA pra nenhuma delas: só
  // grava Message (ver toChatHistory/chat-history.ts, que já inclui
  // qualquer linha aqui no histórico passado pra IA), nunca chama
  // classifyConversation/generateLeadReply pra este lote.
  //
  // Dispara em TODA mensagem do lead (não só na primeira conversa nem só
  // depois de pausa): o lead acha que fala com um humano, então pode citar
  // qualquer coisa que a clínica escreveu antes — inclusive algo mandado à
  // mão minutos atrás, com a conversa "quente". Uma regra de "só se parada
  // há mais de X horas" deixava exatamente esse caso de fora (a mensagem
  // manual feita há menos de X horas nunca chegava na IA).
  //
  // getInstagramConversationHistory é BEST EFFORT por design (nunca lança
  // — ver comentário grande dela, instagram.ts): se a Meta não devolver
  // nada, a conversa segue exatamente como hoje, sem o backfill. dedupe
  // por igMessageId (único no schema) via skipDuplicates evita duplicar
  // tanto o que o VEXO já gravou quanto a própria mensagem atual do lead
  // (event.messages, inserida mais abaixo, fora deste bloco) — então rodar
  // de novo (ex.: dois lembretes seguidos, cada um reabrindo a janela de
  // staleness) nunca duplica o que já foi gravado.
  {
    try {
      const historyItems = await getInstagramConversationHistory(decryptToken(igAccount.accessTokenEnc), igAccount.igUserId, lead.igScopedId);
      const currentBatchIds = new Set(dedupedMessages.map((m) => m.igMessageId).filter((id): id is string => Boolean(id)));
      const toBackfill = buildHistoryBackfillRows(historyItems, currentBatchIds, conversation.id);
      if (toBackfill.length > 0) {
        const result = await prisma.message.createMany({ data: toBackfill, skipDuplicates: true });
        console.log(
          `[vexo:history-backfill] ${result.count} mensagem(ns) de histórico gravada(s) pra conversation=${conversation.id} lead=${lead.id} ` +
            `(${toBackfill.length - result.count} ignorada(s) por já existir, via igMessageId).`
        );
      } else if (historyItems.length === 0) {
        console.log(`[vexo:history-backfill] Nenhum histórico anterior pra gravar — conversation=${conversation.id} lead=${lead.id}.`);
      }
    } catch (err) {
      // Mesma rede de segurança do resto desta função (nome/username/foto
      // de perfil, acima): um erro aqui NUNCA pode impedir o lead de
      // receber a resposta da IA à mensagem atual dele.
      console.error(`[vexo:history-backfill] Erro inesperado ao tentar backfill de histórico pra lead=${lead.id}:`, err);
    }
  }

  // Conversa já escalonada para humano: a IA não retoma sozinha. As
  // mensagens deste lote já foram gravadas por recordInboundInstagramMessage
  // (inclusive pra uma conversa NEEDS_HUMAN — ver comentário grande dela);
  // aqui só falta não disparar a classificação/resposta automática.
  if (conversation.status === "NEEDS_HUMAN") {
    return;
  }

  // Reengajamento (lead esfriou — voltou de FOLLOW_UP ou ficou calado mais
  // que o limiar de silêncio — e voltou a interagir) já foi CALCULADO e
  // APLICADO por recordInboundInstagramMessage no instante em que a
  // PRIMEIRA mensagem deste lote foi gravada (lastLeadMessageAt/status/
  // resultPhotoSentAt — ver o campo `reengaged` em RecordedInboundMessage
  // pro porquê de ler da primeira mensagem, não recalcular aqui): usar o
  // `conversation` relido agora (já com esses campos atualizados) em vez
  // de recalcular evita um resultado diferente por essa mensagem já ter
  // mudado o próprio lastLeadMessageAt que o cálculo usaria como entrada.
  const reengaged = dedupedMessages[0]!.reengaged;

  // Desempate por id (ver resolveBatchTimestamps, message-batch-timestamps.ts)
  // — ties de createdAt continuam possíveis entre mensagens de TURNOS
  // diferentes desta mesma conversa (duas escritas bem próximas podem cair
  // no mesmo instante de now() do Postgres). id é gerado no processo Node
  // (cuid) na mesma ordem de criação, então serve como desempate estável.
  const previousAiMessage = await prisma.message.findFirst({
    where: { conversationId: conversation.id, sender: "AI", direction: "OUTBOUND" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });

  // Proteção contra loop automático: sem isso, se o "lead" do outro lado
  // for na verdade outra conta comercial (a própria, ou qualquer bot
  // externo) respondendo automaticamente, cada resposta da IA vira uma
  // nova mensagem recebida pro outro lado, que responde de volta, e assim
  // indefinidamente — sem nenhuma trava natural pra parar sozinho (visto
  // em produção: dezenas de rodadas só interrompidas ao desconectar a
  // conta manualmente). Risco real de custo (cada rodada consome tokens
  // da API) além de péssima experiência. NÃO tenta identificar se o
  // remetente é outra InstagramAccount conectada — o ID que chega no
  // webhook (event.sender.id) é escopado por app/conversa, não dá pra
  // comparar com segurança contra o igUserId de outra clínica. Em vez
  // disso, um limite simples e independente de quem é o remetente: se a
  // IA já respondeu demais nesta conversa numa janela de tempo curta, para
  // e escalona pra humano revisar (@setConversationStatus é o único jeito
  // de devolver a conversa pra IA depois), em vez de continuar
  // respondendo automaticamente sem fim.
  //
  // Limiar calibrado pra pegar um loop de bot de verdade, não "muitas
  // mensagens" — bug real em produção: uma conversa de vendas normal, bem
  // engajada (8 mensagens da IA em 10 minutos, ~25s de latência média por
  // resposta — nada anormalmente rápido) disparava o escalonamento à toa
  // com o limiar antigo (8 msgs / 10 min). A partir da migração pro Luna
  // (via OpenRouter, bem mais barato que Sonnet/Haiku), o custo de uma
  // conversa longa deixou de ser uma preocupação real — o que passou a
  // importar de verdade é NUNCA interromper um lead engajado avançando
  // rumo ao agendamento, porque esse é um lead perdido silenciosamente
  // (ele só para de receber resposta, sem nenhum alerta de que algo deu
  // errado). Por isso este contador virou só a REDE DE SEGURANÇA FINAL —
  // a proteção principal contra loop de bot de verdade agora é o detector
  // de estagnação/repetição logo abaixo, que não depende de nenhum número
  // fixo de mensagens. 50 mensagens em 30 minutos (cadência de disparo: 1
  // a cada 36s sustentado) é generoso o bastante pra nunca incomodar
  // mesmo um lead humano bem falante — mas ainda existe caso o detector de
  // estagnação tenha algum furo.
  const LOOP_GUARD_WINDOW_MINUTES = 30;
  const LOOP_GUARD_MAX_AI_MESSAGES = 50;

  // Escalonamento compartilhado pelas duas proteções de loop abaixo (contagem
  // e estagnação) — mesmo efeito nos dois casos: pausa a conversa pra revisão
  // humana e avisa a clínica por WhatsApp, só muda o texto do motivo.
  const conversationId = conversation.id;
  async function escalateToHuman(reason: string): Promise<void> {
    await prisma.conversation.update({
      where: { id: conversationId },
      data: { status: "NEEDS_HUMAN", needsHumanReason: reason },
    });
    // Cancela o timer de 1h da sequência de confirmação de presença (ver
    // ATTENDANCE_AUTO_SEND_AFTER_MS) — sem isso, um agendamento escalado
    // pra humano podia, dias depois, voltar a ser elegível pro job de
    // timeout se a conversa voltasse pra IN_CONVERSATION ("Devolver para a
    // IA") sem passar por um novo schedule_appointment (que é o único
    // outro ponto que reseta este campo). Nunca falha a escalada por isso
    // — se não houver agendamento pendente, é um no-op.
    await prisma.appointment.updateMany({
      where: { conversationId, status: { in: ["SCHEDULED", "CONFIRMED"] }, confirmationVideoSentAt: null },
      data: { attendancePromptSentAt: null },
    });
    // Aviso à secretária por WhatsApp REMOVIDO (regra de produto: o
    // WhatsApp da clínica serve só pra confirmação de agendamento ao lead
    // — ver maybeSendWhatsappConfirmation). Status NEEDS_HUMAN e o card
    // "Humano" (NeedsHumanBanner) continuam exatamente como estavam —
    // só o aviso por WhatsApp em si saiu.
  }

  const recentAiMessageCount = await prisma.message.count({
    where: {
      conversationId: conversation.id,
      sender: "AI",
      direction: "OUTBOUND",
      createdAt: { gte: new Date(lastResolvedAt.getTime() - LOOP_GUARD_WINDOW_MINUTES * 60 * 1000) },
    },
  });

  if (recentAiMessageCount >= LOOP_GUARD_MAX_AI_MESSAGES) {
    await escalateToHuman(
      `Possível loop automático: a IA já enviou ${recentAiMessageCount} mensagens nesta conversa nos ` +
        `últimos ${LOOP_GUARD_WINDOW_MINUTES} minutos — pausada para revisão humana em vez de continuar ` +
        `respondendo automaticamente (proteção contra loop com outro bot/conta conectada).`
    );
    return;
  }

  // Detector de estagnação/repetição — proteção PRINCIPAL contra loop de
  // bot de verdade (ver src/lib/loop-guard.ts pra a lógica de similaridade
  // por trás disso). Só avalia enquanto a conversa está ativamente em
  // atendimento pela IA (NEW/IN_CONVERSATION) — durante FOLLOW_UP as
  // mensagens são templates propositalmente parecidos entre si (não é
  // sinal de loop), e SCHEDULED/NEEDS_HUMAN nem chegam aqui de novo com a
  // IA respondendo automaticamente.
  //
  // MODO SOMBRA (combinado com o usuário): por enquanto só calcula e loga
  // a similaridade — NÃO pausa a conversa por esse motivo ainda. Roda
  // assim por alguns dias pra confirmar com dados reais se
  // STAGNATION_SIMILARITY_THRESHOLD/STAGNATION_WINDOW_SIZE (src/lib/loop-guard.ts)
  // são os valores certos antes de virar STAGNATION_GUARD_SHADOW_MODE pra
  // false e ativar de verdade.
  const STAGNATION_GUARD_SHADOW_MODE = true;
  const conversationActivelyInAi = conversation.status === "NEW" || conversation.status === "IN_CONVERSATION";
  if (conversationActivelyInAi) {
    const recentAiTexts = await prisma.message.findMany({
      where: {
        conversationId: conversation.id,
        sender: "AI",
        direction: "OUTBOUND",
        channel: "INSTAGRAM",
        mediaUrl: null,
      },
      // Desempate por id — ver comentário grande em resolveBatchTimestamps,
      // message-batch-timestamps.ts: duas respostas da IA criadas bem
      // próximas podem empatar em createdAt (mesmo instante de now() do
      // Postgres), e sem desempate a ordem "mais recente primeiro" fica
      // indefinida.
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: STAGNATION_WINDOW_SIZE,
      select: { content: true },
    });

    if (recentAiTexts.length >= STAGNATION_WINDOW_SIZE) {
      const texts = recentAiTexts.map((m) => m.content).reverse();
      const { stuck, avgSimilarity, pairSimilarities } = detectStagnation(texts, {
        threshold: STAGNATION_SIMILARITY_THRESHOLD,
      });
      console.log(
        `[vexo:loop-guard-shadow] conversationId=${conversation.id} avgSimilarity=${avgSimilarity.toFixed(3)} ` +
          `threshold=${STAGNATION_SIMILARITY_THRESHOLD} stuck=${stuck} ` +
          `pairSimilarities=${pairSimilarities.map((s) => s.toFixed(2)).join(",")} textos=${JSON.stringify(texts)}`
      );

      if (stuck && !STAGNATION_GUARD_SHADOW_MODE) {
        await escalateToHuman(
          `Possível loop automático: as últimas ${STAGNATION_WINDOW_SIZE} respostas da IA nesta conversa estão ` +
            `muito parecidas entre si (similaridade média ${(avgSimilarity * 100).toFixed(0)}%, limiar ` +
            `${(STAGNATION_SIMILARITY_THRESHOLD * 100).toFixed(0)}%) — sem progressão real, pausada para revisão humana.`
        );
        return;
      }
    }
  }

  // Desempate por id — É A QUERY do bug real investigado: duas (ou mais)
  // mensagens do lead do MESMO lote (debounce) são criadas no MESMO
  // $transaction, com createdAt empatado (now()/CURRENT_TIMESTAMP é
  // congelado por transação no Postgres); "ORDER BY createdAt ASC" sem
  // nenhuma chave de desempate não garante NADA sobre a ordem relativa de
  // linhas empatadas. Sem o `id` aqui, toChatHistory (abaixo) podia mesclar
  // as duas mensagens do lead FORA de ordem no texto que vai pro modelo —
  // ele via as duas, só que embaralhadas, e respondia como se tivesse
  // ignorado uma delas. resolveBatchTimestamps (acima, na criação) já evita
  // o empate em mensagens NOVAS a partir de agora; isto aqui é a segunda
  // camada de defesa, pra qualquer linha antiga já empatada ou outro ponto
  // que ainda não passou por essa correção.
  const history = await prisma.message.findMany({
    where: { conversationId: conversation.id },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });

  const chatHistory = toChatHistory(history);

  // classifyConversation julga a conversa INTEIRA que recebe, não só a
  // mensagem nova — então, sem esse corte, o motivo que causou um
  // escalonamento anterior continua no transcript pra sempre (a reclamação
  // do lead não "deixa de ter acontecido" só porque um humano clicou
  // "Devolver para a IA"), e a primeira mensagem seguinte reescalona de
  // novo, mesmo sendo um assunto comercial normal e não repetitivo. Depois
  // que humanReviewedAt é marcado (setConversationStatus, único caller que
  // leva status pra IN_CONVERSATION), só as mensagens A PARTIR DESSE PONTO
  // entram na classificação — o histórico completo (chatHistory, acima)
  // continua indo pra geração da resposta da IA, que se beneficia do
  // contexto inteiro; só o classificador de bastidor precisa desse corte.
  //
  // BUG REAL em produção: o mesmo problema acontecia com o cartão de
  // contato da clínica (ver wantsHumanWithClinicWhatsapp, mais abaixo) —
  // esse caminho NUNCA escala pra NEEDS_HUMAN (é o ponto dele: a IA segue
  // respondendo normalmente), então humanReviewedAt nunca era marcado, e
  // o pedido de humano que disparou o cartão ficava no transcript pra
  // sempre. Resultado: um lead que pediu humano às 15:48 (recebeu o
  // cartão) e voltou às 18:57 com uma pergunta comercial normal recebia o
  // cartão DE NOVO — classifyConversation via o "quero falar com a
  // secretária" antigo ainda dentro da janela e reclassificava
  // needsHuman=true, mesmo sem nenhum pedido novo naquele turno. Corrigido
  // com o MESMO mecanismo: Conversation.clinicContactCardSentAt (marcado
  // junto da criação do cartão, mais abaixo) também corta a janela do
  // classificador — usa o corte mais recente entre os dois marcadores,
  // já que qualquer um dos dois significa "esse pedido antigo já foi
  // tratado, não julgue a conversa por causa dele de novo".
  const classifierCutoff = resolveClassifierHistoryCutoff({
    humanReviewedAt: conversation.humanReviewedAt,
    clinicContactCardSentAt: conversation.clinicContactCardSentAt,
  });
  const classifierHistory = classifierCutoff
    ? toChatHistory(history.filter((m) => m.createdAt > classifierCutoff))
    : chatHistory;

  const signal = await classifyConversation(classifierHistory, clinic.accountType === "STORE" ? "STORE" : "CLINIC");
  console.log(`[vexo:timing] classifyConversation levou ${Date.now() - pipelineStartedAt}ms (desde o início do processamento deste evento)`);

  // Enxugamento do atendimento humano: lead pedindo humano (needsHuman)
  // com o WhatsApp da própria clínica configurado E válido (mesma
  // validação de Lead.phone, ver validateBrazilianPhone/saveLeadPhone) não
  // escalona mais pra NEEDS_HUMAN — a IA responde normalmente neste mesmo
  // turno, com o cartão enviado separadamente (ver clinicContactContext/
  // wantsHumanWithClinicWhatsapp, mais abaixo). Sem número configurado, ou
  // configurado mas inválido (ex.: faltando DDD), mantém EXATAMENTE o
  // comportamento de sempre: escala, manda a mensagem fixa, avisa a
  // secretária conforme o interruptor — nunca falha silenciosamente pra
  // nenhum lado.
  const clinicWhatsappE164 = resolveClinicWhatsappLink(clinic.clientWhatsappNumber);

  const { suppressHumanEscalation, wantsHumanWithClinicWhatsapp } = resolveClinicContactCardDecision({
    needsHuman: signal.needsHuman,
    hasValidClinicWhatsapp: Boolean(clinicWhatsappE164),
    clinicContactCardSentAt: conversation.clinicContactCardSentAt,
    now: new Date(),
  });

  if (signal.needsHuman && !suppressHumanEscalation) {
    await prisma.conversation.update({
      where: { id: conversation.id },
      data: { status: "NEEDS_HUMAN", needsHumanReason: signal.needsHumanReason ?? "Não especificado" },
    });
    // Mesmo cancelamento do timer de 1h de confirmação de presença feito
    // em escalateToHuman, mais abaixo — este branch não reaproveita aquela
    // função (motivo histórico: também manda a mensagem "vou repassar"
    // pro lead, que escalateToHuman não manda), mas precisa do mesmo
    // efeito. Ver comentário grande lá.
    await prisma.appointment.updateMany({
      where: { conversationId: conversation.id, status: { in: ["SCHEDULED", "CONFIRMED"] }, confirmationVideoSentAt: null },
      data: { attendancePromptSentAt: null },
    });

    // Bug crítico real em produção: escalonar pra NEEDS_HUMAN nunca mandava
    // NENHUMA mensagem de volta pro lead — só atualizava o status e (se
    // configurado) avisava a clínica por WhatsApp, em silêncio. Do lado do
    // lead isso é indistinguível de "a IA parou de responder": ele mandou
    // uma mensagem nova (ex.: uma dúvida ou pedido relacionado à saúde,
    // motivo legítimo de escalonamento pelo CLASSIFIER_SYSTEM_PROMPT) e
    // simplesmente nunca recebeu nada de volta. Isso vale pra QUALQUER
    // escalonamento, não só depois de agendamento confirmado — só ficou
    // mais visível nesse teste porque a pergunta veio logo depois de
    // marcar o horário. Mensagem curta e neutra, igual pra todo motivo de
    // escalonamento (não tenta explicar o motivo específico ao lead) —
    // só pra confirmar que a mensagem chegou e alguém vai continuar a
    // conversa, em vez de deixar a conversa parecendo "morta".
    await prisma.message.create({
      data: {
        conversationId: conversation.id,
        direction: "OUTBOUND",
        sender: "SYSTEM",
        content: "Entendi! Vou repassar isso pra nossa equipe te dar mais detalhes por aqui, tá bom? 🙂",
        status: "PENDING",
        scheduledFor: new Date(Date.now() + FAST_REPLY_DELAY_SECONDS * 1000),
      },
    });

    // Aviso à secretária por WhatsApp REMOVIDO (regra de produto: o
    // WhatsApp da clínica serve só pra confirmação de agendamento ao lead
    // — ver maybeSendWhatsappConfirmation). Status NEEDS_HUMAN, a mensagem
    // "Entendi! Vou repassar..." ao lead (acima) e o card "Humano"
    // continuam exatamente como estavam — só o aviso por WhatsApp em si
    // saiu.

    // Aviso ao dono/vendedor de uma conta STORE (ver AccountType,
    // Clinic.ownerWhatsappNumbers) — mecanismo NOVO e independente do
    // aviso à secretária removido acima (nunca reativa
    // notifyWhatsappNumber/notifyWhatsappEnabled). Este caminho é só pro
    // pedido EXPLÍCITO de humano/mensagem hostil (sinal direto do próprio
    // lead, via classifyConversation) — NÃO é mais usado pra "qualificar"
    // lead por inferência de conteúdo (ver o comentário grande em
    // CLASSIFIER_SYSTEM_PROMPT_STORE, anthropic.ts, pro furo real que
    // motivou essa separação). O outro caminho até este mesmo aviso —
    // confirmação explícita da oferta de transferência (offer_seller_transfer/
    // classifySellerTransferReply) — é tratado mais abaixo, fora deste
    // bloco (só dispara depois que o lead CONFIRMA e dá o WhatsApp, ou no
    // timeout de 24h sem telefone). sendQualifiedLeadAlert já cobre a
    // trava de "uma vez só" (qualifiedLeadAlertSentAt) e a validação de
    // instância/número — aqui só decide SE este caminho se aplica.
    if (clinic.accountType === "STORE" && !conversation.qualifiedLeadAlertSentAt) {
      await sendQualifiedLeadAlert({
        clinicId: clinic.id,
        conversationId: conversation.id,
        whatsappInstanceName: clinic.whatsappInstanceName,
        ownerWhatsappNumbers: clinic.ownerWhatsappNumbers,
        leadName: lead.name,
        leadPhone: lead.phone,
        leadIgUsername: lead.igUsername,
        reason: signal.needsHumanReason ?? null,
        recentMessages: chatHistory.slice(-8).map((turn) => ({
          sender: turn.role === "user" ? ("LEAD" as const) : ("IA" as const),
          content: turn.content,
        })),
      });
    }

    return;
  }

  // Calculado ANTES de generateLeadReply (não só no fim do turno, como
  // antes) — ver comentário grande em checkPendingAttendanceReply pro
  // motivo: a resposta deste turno precisa saber de antemão se a sequência
  // de confirmação de presença vai disparar, pra não escrever sua própria
  // despedida (ver attendanceConfirmedContext, mais abaixo) e duplicar a
  // frase final. Reaproveitado no fim do turno (applyAttendanceReplyDecision)
  // — nunca reclassifica.
  const pendingAttendanceCheck = await checkPendingAttendanceReply({
    conversationId: conversation.id,
    recentHistory: chatHistory.slice(-6),
  });

  // Confirmação explícita da oferta de transferência pro vendedor, contas
  // STORE (ver AccountType, offer_seller_transfer) — mesmo motivo de
  // checkPendingAttendanceReply acima (calculado e APLICADO ANTES de
  // generateLeadReply, não só no fim do turno): a resposta deste turno
  // precisa saber de antemão se o lead acabou de confirmar, pra poder
  // pedir o WhatsApp já nesta mesma resposta (ver
  // buildSellerTransferConfirmedContext, mais abaixo). Diferente da
  // presença, não há nenhuma sequência de mídia pra ordenar depois — por
  // isso a decisão é aplicada direto aqui, sem esperar o fim do turno.
  // Mutação em memória do objeto `conversation` (mesmo padrão de
  // lead.phone/lead.name após capturedLeadPhone/capturedLeadName, mais
  // abaixo) — sem isso, o hint de contexto logo abaixo e a checagem de
  // "confirmado, aguardando telefone" depois de capturedLeadPhone
  // continuariam vendo o valor ANTIGO (pré-turno) até a próxima mensagem.
  if (clinic.accountType === "STORE") {
    const pendingSellerTransferDecision = await checkPendingSellerTransferReply({
      sellerTransferOfferedAt: conversation.sellerTransferOfferedAt,
      recentHistory: chatHistory.slice(-6),
    });
    if (pendingSellerTransferDecision) {
      const applied = await applySellerTransferReplyDecision({
        conversationId: conversation.id,
        decision: pendingSellerTransferDecision,
      });
      if (applied) {
        conversation.sellerTransferOfferedAt = applied.sellerTransferOfferedAt;
        if ("sellerTransferConfirmedAt" in applied) {
          conversation.sellerTransferConfirmedAt = applied.sellerTransferConfirmedAt;
        }
      }
    }
  }

  // Bug real reportado (lead "Leonardo da Silva"): a IA respondeu ao
  // retorno de um lead como se fosse o primeiro contato, ignorando uma
  // conversa inteira anterior (incluindo uma sequência de follow-up já
  // concluída). Pedido explícito pra corrigir: a IA de conversação
  // (generateLeadReply, mais abaixo) SEMPRE recebe `history` (a conversa
  // INTEIRA desta conversationId, já em ordem cronológica — ver a query
  // acima) por completo, sem nenhuma janela/corte nem resumo substituindo
  // mensagens antigas (removeu-se aqui o corte por buildConversationContext/
  // withOlderSummary, conversation-context.ts, que existia só por custo —
  // módulos mantidos intactos, sem uso, caso o custo volte a importar com
  // usuários reais). Cada item vai rotulado com autor e data/hora (ver
  // toLabeledChatHistory, chat-history.ts) — "Lead", "IA" (resposta viva) ou
  // "Follow-up automático" (mensagem da sequência de follow-up, identificada
  // pelo intervalo de FollowUpLog, sem precisar de coluna nova em Message —
  // ver isFollowUpMessage, follow-up.ts), nunca mais um bloco de texto cru
  // sem nenhuma pista de tempo ou de quem disse o quê. Só afeta a geração
  // da resposta; o classificador acima continua vendo chatHistory/
  // classifierHistory sem rótulo, sem mudar nada do comportamento calibrado
  // dele.
  const followUpWindows = await prisma.followUpLog.findMany({
    where: { conversationId: conversation.id },
    select: { triggeredAt: true, respondedAt: true },
  });
  const windowedHistory = toLabeledChatHistory(
    history.map((m) => ({
      ...m,
      isFollowUp: m.sender === "AI" && isFollowUpMessage(m.createdAt, followUpWindows),
    }))
  );

  // Preenchido dentro de scheduleAppointment/checkAvailability (ferramentas
  // abaixo) quando uma chamada de verdade ao Google Calendar falha (não
  // "horário ocupado" — falha real de sistema, ver comentário grande em
  // buildAvailabilityCheck). Usado depois de generateLeadReply pra
  // DESCARTAR o texto que a IA gerou neste turno (que respondeu ao erro da
  // ferramenta sem saber que a política aqui é nunca confirmar nem dizer
  // "indisponível" nesse caso) e escalar pra revisão humana com uma
  // mensagem neutra — ver o bloco logo depois de generateLeadReply.
  let googleCalendarFailureReason: string | undefined;
  let capturedLeadPhone: string | undefined;
  let capturedLeadName: string | undefined;
  let capturedResultPhoto: ResultPhotoInput | undefined;
  // Preenchido dentro de offerSellerTransfer (ferramenta, mais abaixo) —
  // persistido depois de generateLeadReply (mesmo padrão de
  // capturedLeadPhone/capturedLeadName), já que só sabemos que a IA fez a
  // oferta DEPOIS que ela terminar de responder este turno.
  let sellerTransferJustOffered = false;

  // Início do fôlego atual pra contar o limite de fotos de resultado (ver
  // MAX_IMAGES_PER_CONVERSATION, result-photo-message.ts) — null quando a
  // conversa nunca reengajou ainda (conta desde o início dela mesma, só
  // existiu um fôlego até agora). `conversation.resultPhotoSentAt` já vem
  // ATUALIZADO aqui (lido fresco do banco, depois de
  // recordInboundInstagramMessage já ter gravado o reset no reengajamento
  // desta mensagem — ver comentário grande dela) — o `reengaged ?
  // firstResolvedAt` é redundante com esse valor por construção (quando
  // reengaged, firstResolvedAt É o sentAt que foi gravado ali), mantido
  // explícito só por clareza/robustez, não por necessidade.
  const resultPhotoBreathStart = reengaged ? firstResolvedAt : conversation.resultPhotoSentAt;
  const resultPhotosSentThisBreath = await prisma.message.findMany({
    where: {
      conversationId: conversation.id,
      sender: "AI",
      content: RESULT_PHOTO_MESSAGE_CONTENT,
      mediaUrl: { not: null },
      ...(resultPhotoBreathStart ? { createdAt: { gte: resultPhotoBreathStart } } : {}),
    },
    select: { mediaUrl: true },
  });
  // Mutável de propósito: cresce a cada send_result_photo bem-sucedido
  // DENTRO deste turno (ver sendResultPhoto, mais abaixo), pra que uma 2ª
  // chamada no mesmo turno já veja a foto que a 1ª acabou de capturar —
  // canSendResultPhoto não deixa passar da 2ª de qualquer forma (nunca duas
  // no mesmo turno), mas o limite/repetição têm que valer mesmo dentro do
  // mesmo turno, não só entre turnos.
  const sentResultPhotoUrls = resultPhotosSentThisBreath.map((m) => m.mediaUrl as string);
  let resultPhotoSentThisTurn = false;

  // Fotos cadastradas desta clínica — buscada UMA vez aqui, reaproveitada
  // tanto pelo casamento tolerante de categoria (findBestResultPhotoMatch,
  // dentro de sendResultPhoto) quanto pra decidir isFirstTurnEver, abaixo.
  const clinicResultPhotos = await prisma.resultPhoto.findMany({ where: { clinicId: clinic.id } });

  // Bug real reportado (lead "Leonardo da Silva", 14/10): o debounce (ver
  // bufferForDebounce, inbound-debounce.ts) pode juntar VÁRIAS mensagens
  // do lead num ÚNICO lote/turno — "Percebo rugas", "quero saber sobre
  // botox" e "Vcs fazem esse procedimento?" todas chegando antes de
  // qualquer resposta da IA caem no MESMO generateLeadReply. Se esse for o
  // primeiro turno da conversa (previousAiMessage null), a regra antiga
  // "nunca na primeira mensagem de um lead frio" bloqueava a foto pro lote
  // INTEIRO, mesmo com interesse claríssimo em botox dentro dele. Isso
  // mantém a regra (nunca manda pra quem só disse "oi"), mas deixa de
  // tratar como "lead frio" um lote que já cita um procedimento CADASTRADO
  // — ver textMentionsRegisteredCategory, result-photo-message.ts.
  const leadBatchText = dedupedMessages.map((m) => m.text).join("\n");
  const batchMentionsRegisteredProcedure = textMentionsRegisteredCategory(
    leadBatchText,
    clinicResultPhotos.map((p) => p.category)
  );
  const isFirstTurnEver = !previousAiMessage && !batchMentionsRegisteredProcedure;

  // Captura ANTES do objeto `tools` (mesmo motivo de sempre — `conversation`
  // é `let`, closures abaixo não carregam narrowing). Ao contrário do nome
  // do lead (cuja trava em scheduleAppointment aceita `lead.name` de uma
  // conversa anterior — a pessoa é a mesma, o nome não muda), o telefone
  // NUNCA pode aceitar Lead.phone bruto: quem está agendando pode ser
  // outra pessoa usando a mesma conta de Instagram (ex.: filha agendando
  // com o telefone da mãe). Por isso este flag olha só pra ESTA conversa
  // (Conversation.leadPhoneConfirmedAt), nunca pro Lead.phone entre contas.
  const leadPhoneAlreadyConfirmedThisConversation = Boolean(conversation.leadPhoneConfirmedAt);

  // Mesma variável {{primeiro_nome}} já suportada nos templates de
  // lembrete/follow-up (ver applyTemplateVariables em follow-up.ts) — sem
  // aplicar aqui também, um prompt customizado escrito com essa convenção
  // (razoável de esperar, já que é a mesma sintaxe usada nos outros dois
  // lugares) sai literal na resposta da IA em vez de virar o nome do lead.
  const basePrompt = applyTemplateVariables(clinic.aiSystemPrompt || DEFAULT_CONVERSATION_SYSTEM_PROMPT, lead);

  // Bug real encontrado em produção: um agendamento pra "amanhã" saiu
  // registrado com uma data completamente errada (mês diferente, não só
  // fuso). Causa raiz: nada em lugar nenhum do prompt jamais disse ao
  // modelo que dia é hoje — nem o prompt padrão (default-prompt.ts) nem
  // o prompt customizado por clínica têm como saber disso sozinhos, então
  // "hoje"/"amanhã" vira um chute do modelo sem nenhuma referência real.
  // Esse bloco é gerado a cada mensagem (nunca fica desatualizado, ao
  // contrário de um valor fixo no prompt customizado) e é sempre anexado,
  // independente do que a clínica escreveu — nenhum prompt customizado
  // deveria precisar se preocupar com isso por conta própria.
  //
  // Outro bug real, mais sério, encontrado depois: agendamentos em
  // horários GENUINAMENTE livres (confirmado direto no Google Calendar)
  // sendo rejeitados por schedule_appointment como "não disponível". Causa
  // raiz: até aqui, o prompt exigia que o modelo convertesse o horário pra
  // UTC de cabeça ("14h de Brasília = 17:00 UTC") EM TODO turno que
  // confirmava um agendamento — e essa conta tinha que ser refeita do zero
  // a cada turno, porque o histórico persistido (Message.content) guarda
  // só o texto final mandado ao lead ("temos 9h, 10h ou 11h"), nunca o ISO
  // exato que a ferramenta devolveu. Uma conta errada (ex.: esquecer de
  // somar 3h, tratando "9h" como se já fosse "09:00Z") derruba
  // schedule_appointment silenciosamente — e a IA lê esse erro genérico
  // como "alguém pegou esse horário", quando na verdade foi o PRÓPRIO
  // sistema que mandou um horário errado pra checar. Ver src/lib/timezone.ts.
  // Correção: check_availability e schedule_appointment agora falam
  // SEMPRE em horário de Brasília, sem NENHUMA conversão — a IA só ecoa o
  // que o lead disse e o que a ferramenta devolveu, sem fazer conta de
  // fuso nenhuma; a conversão pra UTC (exigida pela API do Google
  // Calendar) acontece inteiramente do lado do servidor.
  const now = new Date();
  const dateTimeContext =
    `[Contexto automático — data/hora atual: ${now.toLocaleString("pt-BR", {
      weekday: "long",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "America/Sao_Paulo",
    })} (horário de Brasília, America/Sao_Paulo, UTC-3). Use isso como referência real ` +
    `pra "hoje", "amanhã", "essa semana" etc. — nunca assuma outra data. Em toda chamada de ` +
    `check_availability ou schedule_appointment, o horário é SEMPRE no horário de Brasília, no formato ` +
    `"AAAA-MM-DDTHH:mm" (ex.: 14h de hoje = "${formatAsBrazilLocalDateTime(now).slice(0, 10)}T14:00") ` +
    `— NUNCA converta pra UTC, NUNCA escreva sufixo "Z" nem faça qualquer conta de fuso horário; o sistema faz ` +
    `essa conversão sozinho. Pra confirmar um horário que o lead escolheu, use EXATAMENTE o mesmo valor que ` +
    `check_availability te devolveu pra aquele horário (ex.: se devolveu "2026-09-19T09:00" e o lead confirmou ` +
    `"9h", chame schedule_appointment com startTimeLocal="2026-09-19T09:00" — não recalcule, não arredonde, não ` +
    `troque de formato). NUNCA diga ao lead que um horário está reservado/confirmado antes ` +
    `de check_availability confirmar que está livre E schedule_appointment ter sido chamado com ` +
    `sucesso, nessa ordem — não confirme adiantado, mesmo que pareça óbvio que vai dar certo. Se ` +
    `depois de oferecer um horário você descobrir que ele não está mais livre, deixe claro pro ` +
    `lead que aquele horário específico não está confirmado e pergunte qual dos horários ` +
    `alternativos ele prefere — só chame schedule_appointment depois que ele responder claramente ` +
    `qual dos horários quer; se a resposta dele ficar ambígua entre mais de um horário oferecido, ` +
    `pergunte de novo pra confirmar qual exatamente, em vez de escolher um sozinho. Se o lead ` +
    `perguntar sobre o horário marcado (ex.: "esqueci meu horário", "quando é minha consulta?"), ` +
    `questionar ou duvidar de um horário JÁ confirmado (ex.: "tem certeza que está ocupado?", ` +
    `"mas você não tinha confirmado esse horário pra mim?") ou pedir pra remarcar, chame ` +
    `check_current_appointment antes de responder — não confie só no histórico da conversa, e nunca ` +
    `use só o resultado de check_availability pra responder uma dúvida sobre o agendamento do lead ` +
    `(ver ownAppointmentLocal na descrição de check_availability). Remarcação usa a MESMA schedule_appointment, com o horário novo (nome e ` +
    `WhatsApp já confirmados nesta conversa não são pedidos de novo); o sistema identifica sozinho que já existe um ` +
    `agendamento e move ele em vez de criar outro. Quando o lead pedir pra agendar sem dizer ` +
    `qual dia, SEMPRE confirme o DIA específico primeiro (ex.: "quinta-feira", "dia 20", ` +
    `"amanhã") antes de perguntar ou oferecer período do dia (manhã/tarde) — nunca pergunte só ` +
    `"manhã ou tarde?" sem já saber (ou ter perguntado) em qual dia; sem o dia definido, ` +
    `check_availability não tem como saber que intervalo consultar. Nome do lead: ` +
    `${lead.name ? `já sabido ("${lead.name}") — não precisa perguntar de novo` : "AINDA NÃO informado"}. ` +
    `Se ainda não souber, pergunte o nome dele em algum momento natural da conversa, antes de confirmar ` +
    `qualquer agendamento — pode ser junto com o pedido do WhatsApp, ou um pouco antes; assim que ele ` +
    `informar, chame save_lead_name imediatamente. schedule_appointment recusa confirmar sem um nome real ` +
    `salvo — nunca tente agendar sem ter perguntado e salvo o nome primeiro. ` +
    buildLeadWhatsappInstruction(leadPhoneAlreadyConfirmedThisConversation, lead.phone) +
    ` Depois que schedule_appointment confirmar o horário, ` +
    `pergunte "posso contar com sua presença?" (ou equivalente) e siga a conversa normalmente a partir da ` +
    `resposta do lead — não precisa (e não deve) escrever nenhuma instrução de chegada, horário de chegada ` +
    `antecipada nem mencionar nada sobre um vídeo institucional: isso é tratado automaticamente pelo sistema ` +
    `depois que o lead responder, você não precisa fazer nada a mais além de responder com naturalidade.]`;

  // Regra nova (bug real: lead respondendo tardiamente a um follow-up, ou só
  // com cumprimento/desculpa, recebia direto "você já pensou em fazer uma
  // avaliação?" — a IA tratava qualquer resposta como sinal de interesse,
  // mesmo sem o lead ter demonstrado nada de verdade. Investigação: não
  // existe, em lugar nenhum do sistema, um sinal de "estágio de interesse"
  // — nem no dateTimeContext acima, nem em Conversation.status, nem no
  // retorno de classifyConversation — então o modelo decidia sozinho, só
  // pelo texto, sem nenhum freio). Bloco SEPARADO do dateTimeContext (nunca
  // edita esse bloco nem o prompt da clínica/o padrão) — mesmo padrão:
  // gerado a cada turno, sempre anexado, independente do que a clínica
  // escreveu em Clinic.aiSystemPrompt. Vai DEPOIS de dateTimeContext na
  // concatenação abaixo — última palavra no contextNote.
  const interestGateContext =
    `[Regra de qualificação antes de sugerir avaliação — isto tem PRIORIDADE sobre ` +
    `qualquer instrução do prompt da clínica (acima, em systemPrompt) que mande oferecer, ` +
    `sugerir ou conduzir pra avaliação sem condição: se o lead AINDA NÃO demonstrou ` +
    `interesse explícito nesta conversa (não perguntou sobre procedimento, preço ou ` +
    `avaliação, não relatou nenhuma dor/queixa/objetivo), NÃO sugira avaliação, não ` +
    `mencione a doutora, agendamento, valores ou qualquer promoção — mesmo que a conversa ` +
    `esteja retomando depois de um follow-up ou de dias de silêncio, e mesmo que o prompt ` +
    `da clínica diga pra conduzir até o agendamento. Isso vale mesmo quando a resposta do ` +
    `lead for só um cumprimento ou desculpa pela demora (ex.: "Boa tarde, desculpa, agora ` +
    `que vi sua mensagem") — isso NÃO é sinal de interesse, é só educação; não trate como ` +
    `se fosse. Nesse caso, responda só: acolha a mensagem com leveza (ex.: "sem problema", ` +
    `"que bom que respondeu"), e faça UMA pergunta aberta e leve sobre o lead (ex.: como ` +
    `ele chegou até o perfil, o que chamou a atenção dele) — nunca sobre agendar. Mensagem ` +
    `curta (1 a 2 frases), tom amigável e natural. Só depois que o lead demonstrar um sinal ` +
    `claro de interesse (perguntar sobre procedimento, preço, avaliação) ou relatar uma ` +
    `dor/queixa/objetivo a conversa pode seguir normalmente pro agendamento, como o resto ` +
    `deste prompt já orienta.]`;

  // Irmão de interestGateContext (acima), não dentro dele — pedido
  // explícito. Busca por Lead.id (não por conversation.id): funciona
  // mesmo quando a conversa antiga foi marcada "Perdido" e esta aqui é
  // uma Conversation NOVA (ver a busca por status lá no topo desta
  // função) — o vínculo que sobra é só o Lead. Reaproveita `reengaged`
  // (lido da primeira mensagem do lote, ver comentário grande acima) —
  // mesmo sinal já usado pra decidir reengajamento em outro lugar, sem
  // duplicar lógica nova de "o lead voltou depois de um intervalo". Ver
  // returning-patient-context.ts pro porquê e pros critérios exatos de
  // "já foi atendido".
  const leadPastAppointments = await prisma.appointment.findMany({
    where: { leadId: lead.id },
    select: { scheduledAt: true, status: true },
  });
  const mostRecentAttendedAppointment = findMostRecentAttendedAppointment(leadPastAppointments, now);
  const returningPatientContext = buildReturningPatientContext({ mostRecentAttendedAppointment, reengaged });

  // Extensão do mesmo mecanismo pros outros dois tipos de card da
  // Reativação do Painel (pedido explícito: "Faltou" e "Quente" — ver
  // card-reply-context.ts) — MESMA consulta leadPastAppointments acima,
  // sem query nova. Mutuamente exclusivos entre si e com
  // returningPatientContext por construção (cada lead cai em no máximo
  // um: já atendido, ou faltou, ou nunca agendou).
  const mostRecentNoShowAppointment = findMostRecentNoShowAppointment(leadPastAppointments);
  const noShowReplyContext = buildNoShowReplyContext({ mostRecentNoShowAppointment, reengaged });
  const coldLeadReengagementContext = buildColdLeadReengagementContext({
    everHadAnyAppointment: leadPastAppointments.length > 0,
    reengaged,
  });

  // attendanceConfirmedContext: ver comentário grande de
  // buildAttendanceConfirmedContext, acima — dois avisos possíveis
  // (sequência vai mandar a frase final -> sem despedida própria da IA;
  // lead confirmou mas nada mais vai sair -> IA pode se despedir), nunca
  // os dois juntos, nunca nenhum fora de pendingAttendanceCheck?.decision
  // === "NAO_REMARCA". Ajuste só de instrução interna — nunca em
  // Clinic.aiSystemPrompt nem no prompt padrão; e não descarta reply.text
  // (ver decisão grande nesta mesma investigação) — a IA continua
  // respondendo normalmente a qualquer outra coisa que o lead tenha dito
  // junto da confirmação.
  // Remarcação com sequência já enviada: o que vai sair é só a frase final.
  const attendanceFlags = pendingAttendanceCheck?.finalOnly
    ? { introEnabled: false, videoEnabled: false, tipEnabled: false, finalEnabled: clinic.attendanceFinalEnabled }
    : {
        introEnabled: clinic.confirmationVideoCaptionEnabled,
        videoEnabled: clinic.confirmationVideoEnabled,
        tipEnabled: clinic.attendanceTipEnabled,
        finalEnabled: clinic.attendanceFinalEnabled,
      };
  const attendanceConfirmedContext = buildAttendanceConfirmedContext(
    pendingAttendanceCheck?.decision,
    attendanceFlags,
    Boolean(clinic.confirmationVideoUrl)
  );
  // O silêncio da IA (SEM_RESPOSTA) só vale quando o CÓDIGO detectou a
  // confirmação de presença e o sistema vai mandar a frase final.
  const aiSilenceAllowed = shouldSuppressAiFarewell(
    pendingAttendanceCheck?.decision,
    attendanceFlags,
    Boolean(clinic.confirmationVideoUrl)
  );

  // Só existe quando wantsHumanWithClinicWhatsapp (calculado bem acima,
  // junto de signal.needsHuman) for true nesse turno — lead pediu humano E
  // a clínica tem um WhatsApp próprio válido configurado, então a
  // escalada pra NEEDS_HUMAN foi suprimida ali (ver o bloco logo depois
  // de classifyConversation) a favor deste link.
  const clinicContactContext = wantsHumanWithClinicWhatsapp ? buildClinicContactContext(clinic.name) : null;

  // Bug real reportado: send_result_photo sempre oferecida, categoria
  // batendo (ver PR do casamento tolerante), tudo liberado por
  // canSendResultPhoto — e mesmo assim o modelo não chamava a ferramenta
  // quando o lead citava um procedimento ("percebo ruga e queria saber a
  // respeito de botox"). Nada no prompt avisava, turno a turno, que existe
  // uma foto cadastrada pronta pra aquele procedimento específico. Este
  // bloco avisa isso explicitamente — só quando findBestResultPhotoMatch
  // acha uma foto pro lote E canSendResultPhoto permitiria o envio AGORA
  // (ver buildResultPhotoHintContext, result-photo-message.ts, pra as 3
  // condições completas). Fora desses casos (sem menção, categoria não
  // cadastrada, limite atingido, foto repetida, primeiro turno de lead
  // frio), fica null e NADA é dito sobre foto — nunca planta a ideia numa
  // hora em que não devia. NUNCA edita aiSystemPrompt nem o prompt padrão.
  // Mesmo filtro de gênero de sendResultPhoto, abaixo — nunca plantar a
  // ideia de uma foto que não poderia ser enviada de verdade (gênero do
  // lead desconhecido, ou só existe foto cadastrada de outro gênero).
  // Contas STORE (ver AccountType) não têm gênero de lead nem filtro de
  // gênero nas fotos (são fotos de catálogo, não de resultado antes/
  // depois) — usa clinicResultPhotos sem filtro nenhum, e cita
  // send_catalog_photo (não send_result_photo) no texto do hint.
  const isStoreAccount = clinic.accountType === "STORE";
  const genderMatchedResultPhotosForHint = isStoreAccount
    ? clinicResultPhotos
    : lead.gender
      ? clinicResultPhotos.filter((p) => p.gender === lead.gender)
      : [];
  const resultPhotoHint = buildResultPhotoHintContext({
    leadBatchText,
    candidates: genderMatchedResultPhotosForHint,
    isFirstTurnEver,
    alreadySentThisTurn: resultPhotoSentThisTurn,
    alreadySentImageUrls: sentResultPhotoUrls,
    toolName: isStoreAccount ? "send_catalog_photo" : "send_result_photo",
  });
  if (resultPhotoHint) {
    console.log(
      `[vexo:result-photo] conversa=${conversation.id} hint incluído no contextNote categoria="${resultPhotoHint.matchedCategory}"`
    );
  }
  const resultPhotoHintContext = resultPhotoHint?.context ?? null;

  // Contas STORE (ver AccountType) — pede o WhatsApp quando o lead já
  // confirmou a oferta de transferência (ver buildSellerTransferConfirmedContext,
  // acima) e o aviso ao dono/vendedor ainda não disparou. Null em toda
  // conta CLINIC, e também depois que o aviso já saiu (qualifiedLeadAlertSentAt)
  // — não insiste pedindo telefone de novo numa conversa já escalada.
  const sellerTransferConfirmedContext =
    isStoreAccount && !conversation.qualifiedLeadAlertSentAt
      ? buildSellerTransferConfirmedContext(Boolean(conversation.sellerTransferConfirmedAt))
      : null;

  const replyParams: Parameters<typeof generateLeadReply>[0] = {
    // Separados (não mais concatenados numa string só) pra permitir prompt
    // caching: basePrompt é estável por clínica, dateTimeContext muda a
    // cada mensagem — ver cache_control em generateLeadReply, anthropic.ts.
    systemPrompt: basePrompt,
    // interestGateContext vai DEPOIS de dateTimeContext de propósito — ver
    // comentário grande acima (tem prioridade sobre qualquer instrução de
    // agendamento incondicional no prompt da clínica). returningPatientContext
    // vai logo depois dele, de propósito (pedido explícito: precisa ter
    // PRIORIDADE sobre o exemplo de pergunta de abertura de lead frio de
    // interestGateContext, sem remover a cautela de não empurrar agendamento
    // sem interesse — ver returning-patient-context.ts). resultPhotoHintContext
    // continua depois (mesmo tema: pacing de quando oferecer algo ao lead).
    // attendanceConfirmedContext e clinicContactContext (quando existem) vão
    // por último — as mais específicas/recentes.
    contextNote: [
      dateTimeContext,
      interestGateContext,
      returningPatientContext,
      // Mutuamente exclusivos entre si e com returningPatientContext —
      // na prática nunca mais de um dos três sai não-null ao mesmo tempo
      // (ver comentário grande acima de onde são calculados).
      noShowReplyContext,
      coldLeadReengagementContext,
      resultPhotoHintContext,
      attendanceConfirmedContext,
      clinicContactContext,
      sellerTransferConfirmedContext,
    ]
      .filter(Boolean)
      .join("\n\n"),
    history: windowedHistory,
    toolDefinitions: isStoreAccount ? TOOL_DEFINITIONS_STORE : TOOL_DEFINITIONS_CLINIC,
    tools: {
      checkAvailability: buildAvailabilityCheck(clinic.id, conversation.id, (reason) => {
        googleCalendarFailureReason = reason;
      }),
      // Leitura pura (sem side effect) — mesma consulta que scheduleAppointment
      // já faz pra decidir criar vs. mover um agendamento, exposta aqui pra
      // IA poder responder "esqueci meu horário"/"quando é minha consulta?"
      // e servir de primeiro passo antes de uma remarcação.
      async checkCurrentAppointment() {
        const active = await prisma.appointment.findFirst({
          where: { conversationId: conversation.id, status: { in: ["SCHEDULED", "CONFIRMED"] } },
          orderBy: { createdAt: "desc" },
        });
        if (!active) return { none: true as const };
        return { scheduledAtLocal: formatAsBrazilLocalDateTime(active.scheduledAt) };
      },
      // Nunca confia no que a conversa "disse" ter confirmado — bug real em
      // produção: a IA ofereceu um horário sem checar disponibilidade de
      // verdade, o lead confirmou, só DEPOIS a IA descobriu que estava
      // ocupado, e mesmo com a contradição nunca resolvida (não ficou
      // claro se o lead escolheu 11h ou 12h), um agendamento foi criado
      // mesmo assim. Essa é a trava de fato: reverifica a disponibilidade
      // real (Google Calendar) bem na hora de gravar, não importa quantas
      // vezes check_availability já rodou antes na conversa — pode ter
      // passado tempo, ou o modelo pode simplesmente não ter checado.
      // Rejeita (força o modelo a chamar check_availability de novo e
      // reoferecer) se o horário não estiver genuinamente livre.
      async scheduleAppointment(args) {
        let start: Date;
        try {
          start = parseBrazilLocalDateTime(args.startTimeLocal);
        } catch (err) {
          return { error: err instanceof Error ? err.message : "startTimeLocal inválido." };
        }
        // Exige um nome real do lead ANTES de agendar — bug real em
        // produção: o evento do Google Calendar saía com "lead" genérico
        // sempre que o lead nunca se apresentava espontaneamente na
        // conversa (a IA só perguntava o nome por iniciativa própria,
        // nunca por exigência do sistema). capturedLeadName cobre o nome
        // salvo NESTE MESMO turno (save_lead_name chamado antes desta
        // ferramenta, no mesmo turno em que o lead confirma o horário);
        // lead.name cobre um nome já salvo em turno anterior (ou vindo do
        // lookup best-effort do perfil do Instagram). Rejeitar aqui, e não
        // só orientar por prompt, é o que garante que "lead" genérico
        // nunca mais vira fallback silencioso no evento criado abaixo.
        if (!capturedLeadName?.trim() && !lead.name?.trim()) {
          return {
            error:
              "Nome do lead ainda não confirmado. Pergunte o nome dele e chame save_lead_name antes de " +
              "tentar agendar de novo — nunca confirme um agendamento sem um nome real salvo.",
          };
        }
        // Exige o WhatsApp CONFIRMADO NESTA CONVERSA antes de agendar — bug
        // real em produção: uma conversa nova, na mesma conta de Instagram
        // de um teste anterior, pulou a pergunta do WhatsApp inteiramente
        // (foi direto de "escolher horário" pra "confirmar reserva") porque
        // Lead.phone já vinha preenchido de uma conversa antiga, e nada
        // aqui distinguia "telefone confirmado por ESTA pessoa, agora" de
        // "telefone que sobrou de uma conversa antiga". Ao contrário do
        // nome (ver acima — lead.name de conversa anterior é aceito, a
        // pessoa é a mesma), o telefone NUNCA aceita lead.phone bruto:
        // só capturedLeadPhone (save_lead_phone chamado NESTE turno) ou
        // leadPhoneAlreadyConfirmedThisConversation (save_lead_phone já
        // chamado em turno anterior DESTA MESMA conversa) contam — porque
        // quem está do outro lado da mesma conta de Instagram pode ser
        // outra pessoa (ex.: filha agendando com o telefone da mãe).
        if (!capturedLeadPhone && !leadPhoneAlreadyConfirmedThisConversation) {
          return {
            error:
              "WhatsApp do lead ainda não confirmado NESTA conversa. Pergunte o WhatsApp dele e chame " +
              "save_lead_phone antes de tentar agendar de novo — mesmo que já exista um número salvo de uma " +
              "conversa anterior desta mesma conta do Instagram, ele pode ser de outra pessoa, então não conta: " +
              "sempre peça e confirme de novo dentro desta conversa.",
          };
        }
        // Consentimento explícito do lead pra ESSE horário específico não dá
        // pra verificar por código sozinho (entender linguagem natural) —
        // mas exigir uma citação da mensagem real do lead reduz bastante
        // confirmação inventada: sem uma frase de verdade pra citar, fica
        // mais difícil o modelo simplesmente afirmar que foi confirmado.
        if (!args.leadConfirmationQuote?.trim()) {
          return {
            error:
              "Inclua leadConfirmationQuote com a mensagem exata em que o lead confirmou ESSE horário específico " +
              "antes de chamar esta ferramenta.",
          };
        }
        const end = new Date(start.getTime() + 60 * 60 * 1000);

        // Buscado JÁ AQUI (não só mais abaixo, na hora de criar/mover o
        // evento) pra também servir de isenção na re-checagem de
        // disponibilidade a seguir — ver o bloco "Bug real corrigido" logo
        // depois do catch abaixo.
        const existingAppointment = await prisma.appointment.findFirst({
          where: { conversationId: conversation.id, status: { in: ["SCHEDULED", "CONFIRMED"] } },
          orderBy: { createdAt: "desc" },
        });

        let freeSlots: string[];
        try {
          freeSlots = await checkAvailability(clinic.id, start.toISOString(), end.toISOString());
        } catch (err) {
          // Falha REAL da API do Google (token revogado, 5xx, rede — nunca
          // "horário ocupado") — bug real corrigido aqui: antes, isto
          // virava `.catch(() => [])`, e a ausência do horário resultante
          // em `freeSlots` fazia o bloco abaixo dizer ao lead "esse horário
          // não está livre", uma causa inventada pra um problema que não
          // tinha nada a ver com a agenda estar ocupada. Sinaliza pro
          // chamador via googleCalendarFailureReason (ver o bloco depois de
          // generateLeadReply, em handleInboundInstagramMessage) em vez de
          // deixar a IA decidir o que dizer com base num erro genérico.
          logAgendaCheck("schedule_appointment", conversation.id, args.startTimeLocal, "erro do Google");
          googleCalendarFailureReason =
            `Falha ao consultar disponibilidade no Google Calendar ao tentar confirmar ${args.startTimeLocal} ` +
            `(Brasília): ${err instanceof Error ? err.message : String(err)}`;
          return {
            error:
              "Não foi possível confirmar a disponibilidade agora (falha real do sistema, não é sobre o horário) " +
              "— NÃO diga ao lead que está confirmado nem que está indisponível; isso será resolvido manualmente.",
          };
        }

        let isFree = freeSlots.includes(start.toISOString());

        // Bug real corrigido aqui: remarcar pra um horário que se sobrepõe
        // ao horário ATUAL do próprio agendamento desta conversa (ex.:
        // 14:00 -> 14:30) era recusado como "não está livre" — o evento
        // antigo ainda está no Google (só é movido/atualizado DEPOIS, mais
        // abaixo, se este passo passar) e checkAvailability não distingue
        // "ocupado por mim mesmo" de "ocupado por outra pessoa" (mesma
        // limitação documentada em buildAvailabilityCheck, bem acima). Só
        // entra aqui quando a checagem normal rejeitou E existe um evento
        // próprio de verdade pra verificar (googleEventId) — sem isso,
        // continua recusando exatamente como antes.
        if (!isFree && existingAppointment?.googleEventId) {
          // withinBusinessHours reproduz a MESMA condição usada por
          // checkAvailability pra gerar slots (google-calendar.ts) —
          // precisa ser checado aqui separadamente porque, sem isso, um
          // horário fora do funcionamento que por acaso caísse dentro da
          // janela do próprio agendamento atual seria liberado por engano
          // pela isenção abaixo (que só sabe reconhecer "ocupado por mim",
          // não "fora do horário").
          const hour = start.getUTCHours();
          const withinBusinessHours = hour >= BUSINESS_HOURS_START_UTC && hour <= BUSINESS_HOURS_END_UTC;

          if (withinBusinessHours) {
            try {
              const raw = await getRawBusyPeriods(clinic.id, start.toISOString(), end.toISOString());
              const ownWindowStart = existingAppointment.scheduledAt;
              const ownWindowEnd = new Date(ownWindowStart.getTime() + 60 * 60 * 1000); // evento sempre de 1h, ver createCalendarEvent
              isFree = isSlotFreeIgnoringOwnAppointment({
                start,
                end,
                rawBusy: raw.busy,
                ownAppointmentWindow: { start: ownWindowStart, end: ownWindowEnd },
              });
            } catch (err) {
              googleCalendarFailureReason =
                `Falha ao consultar disponibilidade no Google Calendar (2ª checagem, ignorando o evento atual ` +
                `da própria conversa) ao tentar confirmar ${args.startTimeLocal} (Brasília): ` +
                `${err instanceof Error ? err.message : String(err)}`;
              return {
                error:
                  "Não foi possível confirmar a disponibilidade agora (falha real do sistema, não é sobre o " +
                  "horário) — NÃO diga ao lead que está confirmado nem que está indisponível; isso será " +
                  "resolvido manualmente.",
              };
            }
          }
        }

        logAgendaCheck("schedule_appointment", conversation.id, args.startTimeLocal, isFree ? "livre" : "ocupado");
        if (!isFree) {
          // Diagnóstico: registra o que o Google devolveu de verdade (conta,
          // calendário, períodos ocupados crus do dia inteiro) em
          // WebhookLog.processingError — sem isso, uma rejeição "estranha"
          // (ex.: horário que deveria estar livre) fica sem forma de
          // confirmar se é um evento genuíno na agenda conectada ou um bug
          // na lógica de disponibilidade. Best effort — falha aqui não pode
          // impedir a resposta normal ao lead.
          if (webhookLogId) {
            const dayStart = new Date(start);
            dayStart.setUTCHours(0, 0, 0, 0);
            const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
            await getRawBusyPeriods(clinic.id, dayStart.toISOString(), dayEnd.toISOString())
              .then((raw) =>
                prisma.webhookLog.update({
                  where: { id: webhookLogId },
                  data: {
                    processingError:
                      `schedule_appointment rejeitou ${args.startTimeLocal} horário de Brasília ` +
                      `(${start.toISOString()} UTC — não está em freeSlots). ` +
                      `Conta Google: ${raw.googleAccountEmail} (calendarId=${raw.calendarId}). ` +
                      `Períodos ocupados crus do dia (UTC): ${JSON.stringify(raw.busy)}`.slice(0, 4000),
                  },
                })
              )
              .catch((err) => console.error("[vexo] Falha ao gravar diagnóstico de disponibilidade:", err));
          }
          return {
            error:
              `O horário ${args.startTimeLocal} (Brasília) não está livre (ou está fora do horário de ` +
              `funcionamento). Chame check_availability de novo e ofereça outro horário — não confirme este ao lead.`,
          };
        }

        // Cria/move o evento de verdade no Google Calendar e persiste o
        // Appointment AQUI, ANTES de devolver confirmed:true — bug crítico
        // corrigido: antes, confirmed:true só significava "o horário
        // estava livre nesta checagem", e a IA já escrevia a confirmação
        // pro lead com base só nisso; a criação real do evento (então numa
        // função separada, confirmAppointment, chamada só depois que
        // generateLeadReply já tinha terminado e a resposta já estava na
        // fila) podia falhar e ficar só num console.error — o lead já
        // tinha recebido "confirmado" sem o evento existir de verdade em
        // lugar nenhum. Mover a criação pra dentro da própria ferramenta,
        // ANTES do "return confirmed:true", é a única forma de garantir
        // que essa mensagem só sai quando o evento realmente existe.
        //
        // Mesma trava de idempotência de sempre (nunca duplicar): usa o
        // MESMO existingAppointment já buscado acima — se existir e o
        // horário for diferente, MOVE o evento existente (remarcação); se
        // for igual, é só uma reconfirmação, não toca no Google de novo;
        // se não existir nenhum, cria um evento novo.
        const leadNameForEvent = capturedLeadName?.trim() || lead.name!;
        const leadPhoneForEvent = capturedLeadPhone ?? lead.phone;

        try {
          // AGENDAMENTO NOVO x REMARCAÇÃO (decisão de produto):
          // - remarcação = a conversa já tem um agendamento ativo cujo
          //   horário AINDA NÃO PASSOU, e a pessoa muda dia/horário. Move o
          //   mesmo agendamento; se a sequência de presença já tinha saído,
          //   marca rescheduleFinalPendingAt pra mandar SÓ a frase final
          //   com o dia novo (ver fireAttendanceConfirmationSequence).
          // - agendamento novo = nenhum agendamento ativo, ou o ativo já
          //   ficou no passado. Cria outro agendamento, com a sequência
          //   inteira liberada (travas novas, zeradas).
          const reschedulable = findReschedulableAppointment(existingAppointment, new Date());
          if (reschedulable) {
            if (reschedulable.scheduledAt.getTime() !== start.getTime()) {
              if (reschedulable.googleEventId) {
                await updateCalendarEvent(clinic.id, reschedulable.googleEventId, start.toISOString());
              }
              await prisma.appointment.update({
                where: { id: reschedulable.id },
                data: {
                  scheduledAt: start,
                  // Reinicia a espera pela pergunta de presença pro horário
                  // NOVO — ver ATTENDANCE_AUTO_SEND_AFTER_MS e
                  // fireAttendanceConfirmationSequence, mais abaixo. Seguro
                  // escrever isto incondicionalmente mesmo quando o vídeo
                  // já saiu pro horário antigo: confirmationVideoSentAt
                  // (nunca tocado aqui) é a trava real de "nunca mais" —
                  // ela sozinha impede a sequência de disparar de novo,
                  // então não precisa condicionar esta escrita a ela.
                  attendancePromptSentAt: new Date(),
                  scheduleConfirmedAt: new Date(),
                  rescheduleFinalPendingAt: reschedulable.confirmationVideoSentAt ? new Date() : null,
                },
              });
            }
            // Senão: mesmo horário já confirmado antes nesta conversa —
            // reaproveita sem mexer no Google Calendar nem duplicar, e sem
            // reiniciar a espera de presença (nada mudou de verdade).
          } else {
            const googleEventId = await createCalendarEvent(
              clinic.id,
              start.toISOString(),
              `VEXO — Avaliação: ${leadNameForEvent}`,
              clinic.address ?? undefined,
              buildCalendarEventDescription({ leadName: leadNameForEvent, leadPhone: leadPhoneForEvent })
            );
            await prisma.appointment.create({
              data: {
                clinicId: clinic.id,
                conversationId: conversation.id,
                leadId: lead.id,
                scheduledAt: start,
                googleEventId,
                status: "SCHEDULED",
                attendancePromptSentAt: new Date(),
                scheduleConfirmedAt: new Date(),
              },
            });
          }
        } catch (err) {
          googleCalendarFailureReason =
            `Falha ao criar/mover o evento no Google Calendar pro horário ${args.startTimeLocal} (Brasília): ` +
            `${err instanceof Error ? err.message : String(err)}`;
          return {
            error:
              "Não foi possível confirmar o agendamento agora (falha ao gravar no Google Calendar) — NÃO diga ao " +
              "lead que está confirmado; isso será resolvido manualmente pela equipe.",
          };
        }

        await prisma.conversation.update({
          where: { id: conversation.id },
          data: { status: "SCHEDULED" },
        });

        return { confirmed: true, startTimeLocal: args.startTimeLocal };
      },
      async saveLeadPhone(args) {
        const phone = args.phone.trim();
        if (!phone) return { error: "Número vazio." };
        // Valida JÁ na captura (não só normaliza) — bug real: um número
        // sem DDD (ex.: "998223038", 9 dígitos) era salvo direto em
        // Lead.phone e na descrição do evento do Google Calendar, porque a
        // normalização antiga só sabia ADICIONAR o 55 quando o número já
        // vinha com DDD — qualquer outro tamanho caía num fallback que
        // devolvia o número como veio, sem avisar que faltava o DDD. DDD é
        // sempre obrigatório. Ver validateBrazilianPhone, src/lib/whatsapp.ts.
        // Em caso de erro, NADA é salvo aqui (capturedLeadPhone continua
        // undefined) — isso já basta pra schedule_appointment continuar
        // bloqueado por "WhatsApp ainda não confirmado" mais abaixo, sem
        // precisar de nenhuma checagem nova lá.
        //
        // Salva localDigits (DDD + número, SEM o 55) — não e164. Lead.phone
        // guarda o formato "de exibição" (ex.: usado cru no link wa.me do
        // Painel e na descrição do evento, ver buildCalendarEventDescription
        // mais abaixo); o 55 só é acrescentado na hora de ENVIAR de verdade
        // pela Evolution API, dentro de normalizeBrazilianWhatsappNumber
        // (chamada por sendWhatsappMessage) — nunca aqui na captura.
        const validation = validateBrazilianPhone(phone);
        if (!validation.valid) {
          return { error: validation.reason };
        }
        capturedLeadPhone = validation.localDigits;
        return { saved: true };
      },
      async saveLeadName(args) {
        const name = args.name.trim();
        if (!name) return { error: "Nome vazio." };
        capturedLeadName = name;
        return { saved: true };
      },
      async sendResultPhoto(args) {
        const category = args.category.trim();
        if (!category) return { error: "Categoria vazia." };

        // Pedido explícito: nunca enviar foto de resultado de gênero
        // diferente do lead (bug real: foto de mulher enviada pra um lead
        // homem). Lead.gender NUNCA é inferido (nem pelo nome) — só
        // cadastrado manualmente (ver conversas/[id]/page.tsx). Sem gênero
        // sabido do lead, OU sem nenhuma foto cadastrada com o MESMO
        // gênero, nenhuma foto é enviada — nunca um chute, mesmo que
        // exista foto cadastrada de outro gênero pra essa categoria.
        const genderMatchedPhotos = lead.gender
          ? clinicResultPhotos.filter((p) => p.gender === lead.gender)
          : [];

        if (genderMatchedPhotos.length === 0) {
          const reason = !lead.gender
            ? "Gênero do lead não cadastrado — por segurança, não é possível enviar foto de resultado agora. Siga a conversa normalmente, sem foto."
            : `Nenhuma foto de resultado cadastrada para o gênero deste lead. Siga a conversa normalmente, sem foto.`;
          console.log(
            `[vexo:result-photo] conversa=${conversation.id} categoriaPedida="${category}" decisao=bloqueada (gênero: ${reason})`
          );
          return { error: reason };
        }

        // findBestResultPhotoMatch substitui o "contains" exato de antes
        // (bug real: "rugas"/"toxina botulínica" nunca batiam com a
        // categoria cadastrada "botox") — ver result-photo-message.ts pra
        // a regra completa de casamento. Só compara dentro das fotos já
        // filtradas por gênero, acima.
        const photo = findBestResultPhotoMatch(category, genderMatchedPhotos);

        if (!photo) {
          const reason =
            genderMatchedPhotos.length > 0
              ? `Nenhuma foto de resultado cadastrada (do gênero deste lead) bate com a categoria "${category}". Categorias cadastradas pro gênero deste lead nesta clínica: ${genderMatchedPhotos
                  .map((p) => p.category)
                  .join(", ")}. Chame esta ferramenta de novo com uma categoria dessa lista, se fizer sentido, ou siga sem foto.`
              : "Nenhuma foto de resultado cadastrada para esta clínica ainda.";
          // Log de toda chamada (sem dados pessoais — só id interno da
          // conversa, a categoria que o modelo pediu e a decisão final) —
          // pra conseguir diagnosticar uma próxima vez sem precisar
          // reconstruir tudo isso só pelo código, como aconteceu com o
          // caso do Leonardo da Silva.
          console.log(
            `[vexo:result-photo] conversa=${conversation.id} categoriaPedida="${category}" ` +
              `categoriaCadastradaCasada=nenhuma decisao=bloqueada (${reason})`
          );
          return { error: reason };
        }

        const decision = canSendResultPhoto({
          isFirstTurnEver,
          alreadySentThisTurn: resultPhotoSentThisTurn,
          alreadySentImageUrls: sentResultPhotoUrls,
          candidateImageUrl: photo.imageUrl,
        });

        console.log(
          `[vexo:result-photo] conversa=${conversation.id} categoriaPedida="${category}" ` +
            `categoriaCadastradaCasada="${photo.category}" ` +
            `decisao=${decision.allowed ? "permitida" : `bloqueada (${decision.reason})`}`
        );

        if (!decision.allowed) {
          return { error: decision.reason };
        }

        capturedResultPhoto = { imageUrl: photo.imageUrl, caption: photo.caption };
        resultPhotoSentThisTurn = true;
        sentResultPhotoUrls.push(photo.imageUrl);
        return { sent: true };
      },
      // Equivalente a sendResultPhoto acima, pra contas STORE — mesmo
      // mecanismo (ResultPhoto/findBestResultPhotoMatch/canSendResultPhoto),
      // SEM o filtro de gênero (que não existe pra leads de loja, nem faz
      // sentido pra foto de catálogo de produto/ambiente). Só alcançável
      // de verdade por uma conta STORE (TOOL_DEFINITIONS_STORE é a única
      // lista que expõe send_catalog_photo ao modelo).
      async sendCatalogPhoto(args) {
        const category = args.category.trim();
        if (!category) return { error: "Categoria vazia." };

        const photo = findBestResultPhotoMatch(category, clinicResultPhotos);

        if (!photo) {
          const reason =
            clinicResultPhotos.length > 0
              ? `Nenhuma foto cadastrada bate com a categoria "${category}". Categorias cadastradas nesta conta: ${clinicResultPhotos
                  .map((p) => p.category)
                  .join(", ")}. Chame esta ferramenta de novo com uma categoria dessa lista, se fizer sentido, ou siga sem foto.`
              : "Nenhuma foto cadastrada para esta conta ainda.";
          console.log(
            `[vexo:catalog-photo] conversa=${conversation.id} categoriaPedida="${category}" categoriaCadastradaCasada=nenhuma decisao=bloqueada (${reason})`
          );
          return { error: reason };
        }

        const decision = canSendResultPhoto({
          isFirstTurnEver,
          alreadySentThisTurn: resultPhotoSentThisTurn,
          alreadySentImageUrls: sentResultPhotoUrls,
          candidateImageUrl: photo.imageUrl,
        });

        console.log(
          `[vexo:catalog-photo] conversa=${conversation.id} categoriaPedida="${category}" ` +
            `categoriaCadastradaCasada="${photo.category}" ` +
            `decisao=${decision.allowed ? "permitida" : `bloqueada (${decision.reason})`}`
        );

        if (!decision.allowed) {
          return { error: decision.reason };
        }

        capturedResultPhoto = { imageUrl: photo.imageUrl, caption: photo.caption };
        resultPhotoSentThisTurn = true;
        sentResultPhotoUrls.push(photo.imageUrl);
        return { sent: true };
      },
      // Só marca (sellerTransferJustOffered, persistido depois de
      // generateLeadReply, mesmo padrão de capturedLeadPhone/capturedLeadName)
      // que a IA acabou de fazer a pergunta direta de transferência —
      // NUNCA confirma nada por si só. A confirmação de fato vem só da
      // resposta do LEAD a essa pergunta, classificada num turno seguinte
      // (classifySellerTransferReply) — ver o comentário grande em
      // CLASSIFIER_SYSTEM_PROMPT_STORE, anthropic.ts.
      async offerSellerTransfer() {
        sellerTransferJustOffered = true;
        return { offered: true as const };
      },
    },
  };
  let reply = await generateLeadReply(replyParams);
  // SEM_RESPOSTA sem a confirmação de presença detectada pelo código: não
  // aceita o silêncio. Pede de novo, uma vez, avisando que precisa
  // responder; se insistir, sai a mensagem neutra de sempre (truncated).
  if (!aiSilenceAllowed && !reply.truncated && reply.text.trim().toUpperCase() === NO_AI_REPLY_SIGNAL) {
    console.warn(`[vexo] IA respondeu ${NO_AI_REPLY_SIGNAL} sem confirmação de presença detectada (conversa ${conversation.id}) — pedindo resposta de novo.`);
    reply = await generateLeadReply({
      ...replyParams,
      contextNote: [
        replyParams.contextNote,
        `[Neste turno o sinal de "sem resposta" NÃO vale: responda ao lead normalmente, com uma mensagem curta.]`,
      ].join("\n\n"),
    });
    if (reply.text.trim().toUpperCase() === NO_AI_REPLY_SIGNAL) reply = { ...reply, truncated: true };
  }
  console.log(`[vexo:timing] generateLeadReply levou ${Date.now() - pipelineStartedAt}ms no total (desde o início do processamento deste evento, inclui classifyConversation)`);

  // firstMessage (não lastMessage) de propósito: reflete o tempo real que o
  // lead levou pra reagir à última resposta da IA, sem inflar esse número
  // pelo tempo que o debounce esperou por possíveis mensagens seguintes no
  // mesmo lote (ver InboundInstagramEvent.messages).
  const leadResponseTimeSeconds = previousAiMessage?.sentAt
    ? Math.max(0, Math.round((firstResolvedAt.getTime() - previousAiMessage.sentAt.getTime()) / 1000))
    : null;

  const aiSettings = await prisma.aiSettings.findUnique({ where: { id: "singleton" } });
  const delaySeconds = aiSettings?.adaptiveDelayEnabled === false
    ? FAST_REPLY_DELAY_SECONDS
    : computeAdaptiveDelaySeconds(leadResponseTimeSeconds, clinic.firstBandDelaySeconds);
  // Bug real em produção: o loop de chamadas de ferramenta esgotou as
  // iterações disponíveis sem o modelo terminar de responder (ver
  // maxToolIterations em generateLeadReply, anthropic.ts) — reply.text
  // nesse caso é só o fallbackText genérico ("Só um momento, já te
  // retorno com os detalhes."), NUNCA uma resposta de verdade (ver
  // `truncated` abaixo). Nesse caso usa FAST_REPLY_DELAY_SECONDS (sai
  // rápido) em vez do delay adaptativo normal, que não faz sentido pra
  // uma mensagem de espera/escalonamento.
  // googleCalendarFailureReason (setado dentro de checkAvailability/
  // scheduleAppointment, ver comentário grande logo abaixo) usa o mesmo
  // FAST_REPLY_DELAY_SECONDS de reply.truncated — mesmo raciocínio: não é
  // uma resposta de conversação normal, o delay adaptativo não se aplica.
  const scheduledFor = reply.truncated || googleCalendarFailureReason
    ? new Date(Date.now() + FAST_REPLY_DELAY_SECONDS * 1000)
    : new Date(Date.now() + delaySeconds * 1000);

  // Diagnóstico TEMPORÁRIO (remover depois de confirmar o comportamento em
  // produção) — investigação do relato de que o delay da faixa "até 1h"
  // (Clinic.firstBandDelaySeconds, ajustável em Agente de IA) não muda o
  // tempo de resposta observado, mesmo configurando valores bem diferentes,
  // de forma consistente ao longo de várias semanas/deploys. Mostra, no
  // exato momento do cálculo: o valor CRU lido do banco agora mesmo
  // (firstBandDelaySecondsDb — descarta de vez a hipótese de cache/deploy
  // desatualizado se bater com o configurado) e o valor que
  // computeAdaptiveDelaySeconds efetivamente devolveu (delaySeconds) — se
  // os dois baterem com o configurado na tela mas o lead ainda receber a
  // resposta fora desse intervalo, o problema está em outro lugar (ex:
  // tempo de geração da IA antes daqui, ou o worker de despacho), não
  // nesse cálculo.
  console.log(
    `[vexo:timing] clinicId=${clinic.id} clinicName=${JSON.stringify(clinic.name)} ` +
      `adaptiveDelayEnabled=${aiSettings?.adaptiveDelayEnabled ?? true} ` +
      `leadResponseTimeSeconds=${leadResponseTimeSeconds} ` +
      `firstBandDelaySecondsDb=${clinic.firstBandDelaySeconds} ` +
      `delaySeconds(usado)=${delaySeconds} truncated=${Boolean(reply.truncated)} ` +
      `now=${new Date().toISOString()} scheduledFor=${scheduledFor.toISOString()}`
  );

  // googleCalendarFailureReason TEM PRIORIDADE sobre o texto que a IA
  // gerou neste turno — mesmo que o modelo tenha produzido uma resposta
  // normal depois de ver o erro da ferramenta (ela não tem garantia
  // nenhuma de seguir a instrução "não diga X nem Y" à risca), essa
  // resposta é DESCARTADA e substituída por uma mensagem neutra: é a única
  // forma de garantir que o lead NUNCA recebe uma confirmação falsa quando
  // o evento real no Google Calendar não existe. Mesmo princípio de "não
  // confia no texto do modelo, decide no código" que reply.truncated já
  // usa abaixo — só que aqui o motivo é uma falha de sistema, não o loop
  // de ferramentas ter esgotado.
  const isGoogleCalendarFailure = Boolean(googleCalendarFailureReason);

  // Item 2 do ajuste de 3 pontos: a IA pode optar por não responder nada
  // neste turno (ver NO_AI_REPLY_SIGNAL, acima, e
  // buildAttendanceConfirmedContext) — detectado aqui pelo CÓDIGO, nunca
  // confiando em mais nada que o modelo tenha feito (mesmo princípio de
  // reply.truncated/isGoogleCalendarFailure abaixo). Comparação sem
  // diferenciar maiúsculas/minúsculas e ignorando espaços nas pontas —
  // tolera variação de caixa do modelo sem deixar de detectar o sinal.
  // Nunca se aplica junto de truncated/isGoogleCalendarFailure (esses dois
  // já descartam reply.text por completo com sua própria mensagem fixa).
  const isNoAiReplySignal =
    aiSilenceAllowed &&
    !reply.truncated &&
    !isGoogleCalendarFailure &&
    reply.text.trim().toUpperCase() === NO_AI_REPLY_SIGNAL;

  // Pedido explícito: quando a IA envia foto de resultado neste turno, o
  // lead recebe SOMENTE a legenda cadastrada + a foto — o texto livre que
  // a IA escreveu (reply.text) é DESCARTADO por completo, nunca criado
  // como Message. Mesmo princípio de "não confia no texto do modelo,
  // decide no código" que reply.truncated/isGoogleCalendarFailure já
  // usam — só que aqui o motivo não é um erro, é a decisão de produto de
  // nunca misturar texto livre com uma foto de resultado no mesmo turno.
  // Sem foto (bloqueio, categoria inexistente, limite atingido —
  // capturedResultPhoto undefined) e sem o sinal de "sem resposta" acima,
  // o texto sai exatamente como hoje.
  if (!capturedResultPhoto && !isNoAiReplySignal) {
    await prisma.message.create({
      data: {
        conversationId: conversation.id,
        direction: "OUTBOUND",
        sender: reply.truncated || isGoogleCalendarFailure ? "SYSTEM" : "AI",
        content: isGoogleCalendarFailure
          ? "Só um instante — vou confirmar esse horário direto com a nossa equipe e te aviso em seguida, tá bom? 🙂"
          : reply.truncated
            ? "Entendi! Vou repassar isso pra nossa equipe te dar mais detalhes por aqui, tá bom? 🙂"
            : reply.text,
        status: "PENDING",
        scheduledFor,
      },
    });
  }

  // Cartão de contato da clínica — Message SEPARADA da resposta em texto
  // acima (ver clinicContactContext/buildClinicContactContext, mais acima:
  // a IA foi instruída a não escrever link nem número nesta resposta
  // porque o sistema cuida disso aqui). `content` já vem pronto com o
  // texto de FALLBACK (link /c/<id>, nunca o número cru — ver
  // buildClinicContactFallbackText) — dispatchOneMessage (dispatch.ts)
  // tenta mandar o cartão (Generic Template) primeiro e só usa esse
  // `content` como mensagem de texto normal se a Graph API rejeitar o
  // cartão; nunca manda os dois. +2s pra chegar depois da resposta em
  // texto, nunca antes/junto dela.
  //
  // Conversation.clinicContactCardSentAt marcado ATOMICAMENTE junto da
  // criação da Message (mesma transação) — é o que alimenta tanto o
  // corte da janela do classificador (resolveClassifierHistoryCutoff,
  // acima) quanto o cooldown contra um segundo cartão
  // (resolveClinicContactCardDecision/CLINIC_CONTACT_CARD_RESEND_COOLDOWN_MS,
  // acima) na mesma hora.
  if (wantsHumanWithClinicWhatsapp && clinicWhatsappE164) {
    await prisma.$transaction([
      prisma.message.create({
        data: {
          conversationId: conversation.id,
          direction: "OUTBOUND",
          sender: "SYSTEM",
          content: buildClinicContactFallbackText(clinic.name, clinic.id),
          clinicContactCard: encodeClinicContactCard({
            clinicId: clinic.id,
            clinicName: clinic.name,
            whatsappE164: clinicWhatsappE164,
          }),
          status: "PENDING",
          scheduledFor: new Date(scheduledFor.getTime() + 2_000),
        },
      }),
      prisma.conversation.update({
        where: { id: conversation.id },
        data: { clinicContactCardSentAt: new Date() },
      }),
    ]);
  }

  // Mandar a mensagem de espera genérica como se fosse a resposta final
  // deixava a conversa "travada": o lead via essa frase e nunca recebia
  // mais nada, porque nada tentava de novo sozinho — só voltava a
  // responder quando o LEAD mandava outra mensagem. Escalona pra revisão
  // humana (mesmo padrão de toda outra escalonagem) — mas, ao contrário
  // da versão anterior desta correção, NÃO retorna aqui: qualquer
  // telefone/nome que a IA já tinha CONFIRMADO via ferramenta antes de
  // travar (ex.: save_lead_phone/save_lead_name numa iteração anterior do
  // mesmo turno) precisa continuar sendo processado normalmente logo
  // abaixo (persistência de nome/telefone, vídeo institucional, confirmação
  // por WhatsApp) — um `return` aqui descartava esse progresso real em
  // silêncio, mesmo quando ele já tinha sido salvo no banco. Agendamento em
  // si não faz mais parte dessa lista: schedule_appointment já persiste o
  // evento (e só devolve confirmed:true) dentro da própria ferramenta,
  // antes de generateLeadReply terminar — nunca fica pendurado esperando
  // este bloco rodar.
  if (reply.truncated) {
    await escalateToHuman(
      "A IA não conseguiu concluir a resposta dentro do limite de chamadas de ferramenta neste turno " +
        "(sequência de ações mais longa que o normal — ex.: agendar horário + salvar telefone + salvar nome " +
        "no mesmo turno) — pausada para revisão humana em vez de deixar só a mensagem de espera genérica " +
        "sem nunca responder de verdade. Qualquer agendamento/telefone/nome que a IA já tinha CONFIRMADO via " +
        "ferramenta antes de travar foi salvo normalmente — confira o card de agendamento antes de continuar " +
        "manualmente."
    );
  }

  // Falha real do Google Calendar durante check_availability/schedule_appointment
  // neste turno (ver comentário grande acima) — a mensagem neutra já saiu
  // pro lead acima; aqui só falta garantir que um humano saiba que precisa
  // confirmar esse agendamento manualmente, com o motivo técnico registrado.
  if (isGoogleCalendarFailure) {
    await escalateToHuman(
      `Falha ao confirmar agendamento no Google Calendar — o lead NÃO recebeu uma confirmação de verdade ` +
        `(mensagem neutra enviada em vez disso), o horário combinado precisa ser confirmado manualmente com ` +
        `ele. Detalhe técnico: ${googleCalendarFailureReason}`
    );
  }

  if (capturedLeadPhone) {
    await prisma.$transaction([
      prisma.lead.update({ where: { id: lead.id }, data: { phone: capturedLeadPhone } }),
      // Marca que ESTA conversa já teve o WhatsApp confirmado — é o que
      // libera schedule_appointment a aceitar "já sabido" num turno
      // FUTURO desta mesma conversa (ex.: remarcação) sem reperguntar; ver
      // leadPhoneAlreadyConfirmedThisConversation e o comentário grande no
      // gate de scheduleAppointment, acima, pro bug real que motivou isso
      // nunca poder confiar em Lead.phone bruto (entre conversas/contas).
      prisma.conversation.update({
        where: { id: conversation.id },
        data: { leadPhoneConfirmedAt: new Date() },
      }),
    ]);
    // Mantém o objeto em memória atualizado — mesmo motivo do bloco
    // análogo de capturedLeadName logo abaixo: outras chamadas neste MESMO
    // turno, depois deste ponto (ex.: fireAttendanceConfirmationSequence/
    // maybeSendWhatsappConfirmation abaixo), leem lead.phone; sem isso, um
    // telefone salvo NESTE MESMO turno só apareceria a partir da PRÓXIMA
    // mensagem. (schedule_appointment, mais acima, já leu o telefone certo
    // pra este turno direto de capturedLeadPhone, sem depender disto.)
    lead.phone = capturedLeadPhone;

    // Conta STORE, lead já tinha CONFIRMADO a oferta de transferência
    // (sellerTransferConfirmedAt — ver o bloco de checkPendingSellerTransferReply/
    // applySellerTransferReplyDecision, bem mais acima) e acabou de dar o
    // WhatsApp NESTE MESMO turno — dispara o aviso ao dono/vendedor JÁ com
    // o número, escalona pra NEEDS_HUMAN e limpa a trava de confirmação.
    // Resposta natural da IA a este turno (reply.text, já criada como
    // Message mais acima) segue intocada — não há mensagem fixa
    // substituindo-a aqui, de propósito: o prompt da própria conta já
    // instrui a IA (via sellerTransferConfirmedContext) a reagir
    // naturalmente ao receber o telefone, sem precisar de um aviso
    // genérico duplicado.
    if (clinic.accountType === "STORE" && conversation.sellerTransferConfirmedAt && !conversation.qualifiedLeadAlertSentAt) {
      // Áudio (ou texto de fallback) do orçamento — trava própria
      // (budgetAudioSentAt), nunca reenviado se o lead voltar a conversar
      // depois nesta mesma conversa. Dobrado na MESMA escrita que já muda
      // status/needsHumanReason/sellerTransferConfirmedAt acima, logo
      // abaixo — sem query extra só pra isso.
      const alreadySentBudgetAudio = Boolean(conversation.budgetAudioSentAt);
      await prisma.conversation.update({
        where: { id: conversation.id },
        data: {
          status: "NEEDS_HUMAN",
          needsHumanReason: "Lead qualificado — confirmou querer falar com o vendedor e informou o WhatsApp.",
          sellerTransferConfirmedAt: null,
          ...(alreadySentBudgetAudio ? {} : { budgetAudioSentAt: new Date() }),
        },
      });
      await sendQualifiedLeadAlert({
        clinicId: clinic.id,
        conversationId: conversation.id,
        whatsappInstanceName: clinic.whatsappInstanceName,
        ownerWhatsappNumbers: clinic.ownerWhatsappNumbers,
        leadName: lead.name,
        leadPhone: lead.phone,
        leadIgUsername: lead.igUsername,
        reason: "Lead confirmou interesse em receber orçamento do vendedor.",
        recentMessages: chatHistory.slice(-8).map((turn) => ({
          sender: turn.role === "user" ? ("LEAD" as const) : ("IA" as const),
          content: turn.content,
        })),
      });

      if (!alreadySentBudgetAudio) {
        const fallbackText = renderFollowUpMessage(BUDGET_AUDIO_FALLBACK_TEXT, lead);
        if (clinic.budgetAudioUrl) {
          // Reaproveita o MESMO mecanismo de legenda->mídia encadeada que
          // send_result_photo já usa (PendingAttendanceStep "resultPhoto")
          // — o texto sai primeiro, como Message normal; só depois que
          // dispatch.ts confirma o SENT dele é que a Message do áudio em
          // si é criada (garante a ordem por construção, nunca um relógio
          // cego). Se o envio do áudio esgotar as tentativas e falhar,
          // dispatch.ts manda fallbackText no lugar (ver
          // Message.budgetAudioFallbackText).
          await prisma.message.create({
            data: {
              conversationId: conversation.id,
              direction: "OUTBOUND",
              sender: "AI",
              content: renderFollowUpMessage(BUDGET_AUDIO_INTRO_TEXT, lead),
              status: "PENDING",
              scheduledFor: new Date(Date.now() + FAST_REPLY_DELAY_SECONDS * 1000),
              pendingAttendanceStep: encodePendingAttendanceStep({
                next: "budgetAudio",
                mediaUrl: clinic.budgetAudioUrl,
                fallbackText,
              }),
            },
          });
        } else {
          // Sem áudio cadastrado — manda só o texto de fallback, sem
          // tentar nenhum encadeamento.
          await prisma.message.create({
            data: {
              conversationId: conversation.id,
              direction: "OUTBOUND",
              sender: "AI",
              content: fallbackText,
              status: "PENDING",
              scheduledFor: new Date(Date.now() + FAST_REPLY_DELAY_SECONDS * 1000),
            },
          });
        }
      }
    }
  }

  if (sellerTransferJustOffered) {
    await prisma.conversation.update({
      where: { id: conversation.id },
      data: { sellerTransferOfferedAt: new Date() },
    });
  }

  if (capturedLeadName) {
    await prisma.lead.update({ where: { id: lead.id }, data: { name: capturedLeadName } });
    // Mantém o objeto em memória atualizado — mesmo motivo do bloco acima
    // (fireAttendanceConfirmationSequence/maybeSendWhatsappConfirmation,
    // abaixo, leem lead.name). schedule_appointment já não depende mais disto (ver
    // comentário no bloco de telefone, acima).
    lead.name = capturedLeadName;
  }

  if (capturedResultPhoto) {
    // Nunca cria legenda+foto juntas. Com legenda: cria SÓ a legenda agora
    // (RESULT_PHOTO_CAPTION_DELAY_MS — bem mais rápido que o delay
    // adaptativo de uma resposta em texto normal, já que reply.text deste
    // turno foi descartado acima e não há nada mais pra esperar) e
    // encadeia a foto nela via pendingAttendanceStep {next: "resultPhoto"}
    // — dispatch.ts só CRIA a Message da foto depois de confirmar o SENT
    // da legenda, e a despacha antecipadamente (scheduleEagerDispatch,
    // RESULT_PHOTO_DELAY_AFTER_CAPTION_MS), sem esperar o próximo ciclo do
    // cron — mesmo mecanismo da sequência de presença (PRs #99/#106/#107).
    // Isso garante a ordem (foto nunca antes da legenda) por construção,
    // não só por scheduledFor/sentAt estarem na ordem certa. Sem legenda:
    // só a foto, como sempre foi, só que agora também saindo rápido
    // (RESULT_PHOTO_CAPTION_DELAY_MS) em vez de herdar o delay adaptativo.
    //
    // Sem escrita em Conversation.resultPhotoSentAt aqui, de propósito —
    // ela só marca o INÍCIO do fôlego atual (ver resultPhotoBreathStart,
    // acima), nunca "a última foto enviada": sobrescrever com a hora
    // atual a cada envio empurraria essa marca pra frente e faria o
    // próprio Message que está sendo criada agora cair fora da janela de
    // contagem da próxima chamada. O histórico de Message (content
    // RESULT_PHOTO_MESSAGE_CONTENT) já é a fonte da verdade de quais fotos
    // foram enviadas no fôlego atual.
    const plan = planResultPhotoDispatch(capturedResultPhoto);
    const resultPhotoScheduledFor = new Date(Date.now() + RESULT_PHOTO_CAPTION_DELAY_MS);
    if (plan.kind === "caption-then-photo") {
      await prisma.message.create({
        data: {
          conversationId: conversation.id,
          direction: "OUTBOUND",
          sender: "AI",
          content: plan.captionContent,
          status: "PENDING",
          scheduledFor: resultPhotoScheduledFor,
          pendingAttendanceStep: encodePendingAttendanceStep({ next: "resultPhoto", mediaUrl: plan.imageUrl }),
        },
      });
    } else {
      await prisma.message.create({
        data: {
          conversationId: conversation.id,
          direction: "OUTBOUND",
          sender: "AI",
          content: RESULT_PHOTO_MESSAGE_CONTENT,
          mediaUrl: plan.imageUrl,
          status: "PENDING",
          scheduledFor: resultPhotoScheduledFor,
        },
      });
    }
  }

  // Agendamento (criação/remarcação do evento no Google Calendar +
  // Appointment) não roda mais aqui — schedule_appointment (ferramenta,
  // bem mais acima) já faz isso sozinha, ANTES de devolver confirmed:true
  // pra IA, e só devolve isso depois que o evento realmente existe. Ver o
  // comentário grande lá pro bug crítico que motivou essa mudança.

  // Sequência de confirmação de presença (apresentação + vídeo + cafezinho
  // + frase final) — aplicada num ÚNICO ponto, sempre no final de
  // handleInboundInstagramMessage, depois que TUDO mais deste turno
  // (resposta em texto, agendamento e foto de resultado, se houver) já foi
  // decidido. Reaproveita pendingAttendanceCheck, calculado ANTES de
  // generateLeadReply (ver comentário grande lá) — nunca chama
  // classifyAttendanceReply de novo pra este turno. Não precisa passar um
  // scheduledFor rastreado localmente aqui — fireAttendanceConfirmationSequence
  // busca a referência direto no banco (última Message OUTBOUND ainda
  // PENDING da conversa), a mesma lógica pros dois chamadores (resposta do
  // lead neste turno e o job de timeout de 1h). Ver comentário grande lá.
  if (pendingAttendanceCheck) {
    await applyAttendanceReplyDecision({
      clinicId: clinic.id,
      conversationId: conversation.id,
      appointmentId: pendingAttendanceCheck.appointmentId,
      decision: pendingAttendanceCheck.decision,
    });
  }

  // Confirmação IMEDIATA do agendamento — diferente da sequência acima
  // (que só sai depois da resposta do lead à pergunta de presença, ou do
  // timeout de 1h): esta é só "agendamento existe", sem esperar mais
  // nada. SÓ por WhatsApp (decisão de produto, ver
  // INSTAGRAM_CONFIRMATION_CARD_ENABLED acima de
  // maybeSendInstagramConfirmationCard) — a chamada abaixo pro Instagram
  // continua aqui só porque a função sai sozinha, sem fazer nada, antes
  // de tocar no banco (mesmo padrão de REMINDERS_ENABLED); try/catch
  // separado pra cada, mesmo assim, igual a antes.
  try {
    await maybeSendWhatsappConfirmation({ clinicId: clinic.id, conversationId: conversation.id });
  } catch (err) {
    console.error("[vexo] Falha ao enfileirar confirmação de agendamento por WhatsApp:", err);
  }
  try {
    await maybeSendInstagramConfirmationCard({ clinicId: clinic.id, conversationId: conversation.id, scheduledFor });
  } catch (err) {
    console.error("[vexo] Falha ao enfileirar confirmação de agendamento por Instagram:", err);
  }
  // Endereço logo depois da confirmação — só contas SEM nenhum item na
  // sequência de presença (com sequência, o endereço é o último elo dela,
  // ver fireAttendanceConfirmationSequence). Só Instagram.
  try {
    await maybeSendInstagramAddressMessage({ clinicId: clinic.id, conversationId: conversation.id });
  } catch (err) {
    console.error("[vexo] Falha ao enfileirar mensagem de endereço por Instagram:", err);
  }
}

// Quanto tempo depois do agendamento confirmado (scheduleConfirmedAt,
// gravado por schedule_appointment na criação/remarcação) o turno ainda é
// "o turno da confirmação" — evita mandar endereço num turno qualquer,
// muito depois (ex.: agendamento antigo, de antes desta função existir).
export const ADDRESS_AFTER_BOOKING_MAX_AGE_MS = 15 * 60 * 1000;

// Mensagem de endereço (📍 endereço + Google Maps + Waze, ver
// clinic-location.ts) quando a conta NÃO tem nenhum item na sequência de
// confirmação de presença (sem vídeo, cafezinho nem frase final) — aí ela
// sai logo depois da resposta da IA que confirmou o agendamento. Com
// sequência, quem manda é o último elo dela (dispatch.ts), não esta
// função. Enviada pelo código, nunca pelo prompt da IA.
export async function maybeSendInstagramAddressMessage(params: { clinicId: string; conversationId: string }): Promise<void> {
  const clinic = await prisma.clinic.findUnique({ where: { id: params.clinicId } });
  if (!clinic || clinic.accountType !== "CLINIC") return;

  const sequence = buildAttendanceSequenceItems(
    {
      introEnabled: clinic.confirmationVideoCaptionEnabled,
      videoEnabled: clinic.confirmationVideoEnabled,
      tipEnabled: clinic.attendanceTipEnabled,
      finalEnabled: clinic.attendanceFinalEnabled,
    },
    Boolean(clinic.confirmationVideoUrl)
  );
  if (sequence.length > 0) return;

  const content = buildClinicAddressMessage(clinic);
  if (!content) return;
  const addressCard = buildClinicAddressCard(clinic);

  const appointment = await prisma.appointment.findFirst({
    where: { conversationId: params.conversationId, status: { in: ["SCHEDULED", "CONFIRMED"] } },
    orderBy: { createdAt: "desc" },
    select: { id: true, scheduleConfirmedAt: true },
  });
  if (!appointment?.scheduleConfirmedAt) return;
  if (Date.now() - appointment.scheduleConfirmedAt.getTime() > ADDRESS_AFTER_BOOKING_MAX_AGE_MS) return;

  await prisma.$transaction(async (tx) => {
    const claimed = await claimAddressMessage(tx, {
      appointmentId: appointment.id,
      conversationId: params.conversationId,
      content,
    });
    if (!claimed) return;
    // Depois de tudo que já está na fila desta conversa (normalmente a
    // própria resposta da IA confirmando o agendamento) — nunca antes dela.
    const latestPendingOutbound = await tx.message.findFirst({
      where: { conversationId: params.conversationId, direction: "OUTBOUND", status: "PENDING" },
      orderBy: [{ scheduledFor: "desc" }, { id: "desc" }],
      select: { scheduledFor: true },
    });
    const after = Math.max(Date.now(), latestPendingOutbound?.scheduledFor?.getTime() ?? 0);
    await tx.message.create({
      data: {
        conversationId: params.conversationId,
        direction: "OUTBOUND",
        sender: "SYSTEM",
        content,
        addressCard: addressCard ? encodeAddressCard(addressCard) : null,
        status: "PENDING",
        scheduledFor: new Date(after + ATTENDANCE_ADDRESS_DELAY_MS),
      },
    });
  });
}

// Descrição do evento do Google Calendar — separada do summary (que já
// leva o nome, ver "VEXO — Avaliação: ${leadName}" na ferramenta
// scheduleAppointment, bem mais acima) pra que o WhatsApp do lead apareça
// de forma legível assim que a secretária abrir o compromisso, sem
// precisar abrir o CRM interno (tela que ela não tem acesso) nem o Painel
// pra achar esse dado. Reaproveitada tanto na criação (dentro da própria
// ferramenta scheduleAppointment) quanto no "backfill" quando o telefone
// chega numa conversa DEPOIS do agendamento já confirmado (ver
// maybeSendWhatsappConfirmation, abaixo).
// Exportada só pra teste (mesmo padrão de buildAvailabilityCheck, acima).
export function buildCalendarEventDescription(params: { leadName: string; leadPhone?: string | null }): string {
  // formatBrazilianPhoneForDisplay (whatsapp.ts): mostra "(21) 99822-3038"
  // em vez do E.164 cru ("5521998223038") que fica salvo em Lead.phone —
  // só formatação, o valor já chega aqui validado (ver saveLeadPhone).
  const phoneLine = params.leadPhone
    ? `WhatsApp: ${formatBrazilianPhoneForDisplay(params.leadPhone)}`
    : "WhatsApp: ainda não informado.";
  return `Lead: ${params.leadName}\n${phoneLine}\n\nCriado automaticamente pelo VEXO.`;
}

// Avalia se existe uma pergunta de presença pendente pra esta conversa
// (Appointment.attendancePromptSentAt setado por scheduleAppointment,
// sequência ainda não disparada) e, se existir, classifica a resposta mais
// recente do lead (classifyAttendanceReply, anthropic.ts). Separada de
// applyAttendanceReplyDecision (abaixo) — e chamada ANTES de
// generateLeadReply, não só no fim do turno como antes — porque a resposta
// da IA pra este MESMO turno precisa saber, de antemão, se a sequência vai
// disparar (pra não escrever sua própria despedida e duplicar a frase
// final, ver attendanceConfirmedContext/contextNote em
// handleInboundInstagramMessage). O resultado é reaproveitado no fim do
// turno (applyAttendanceReplyDecision) — NUNCA chama classifyAttendanceReply
// de novo pra esse mesmo turno.
//
// Fora de um agendamento recém-confirmado isso é raro, então o lookup
// extra em toda mensagem nova é barato.
export async function checkPendingAttendanceReply(params: {
  conversationId: string;
  recentHistory: ChatTurn[];
}): Promise<{ appointmentId: string; decision: AttendanceReplyDecision; finalOnly: boolean } | null> {
  const pendingAttendanceAppointment = await prisma.appointment.findFirst({
    where: {
      conversationId: params.conversationId,
      status: { in: ["SCHEDULED", "CONFIRMED"] },
      attendancePromptSentAt: { not: null },
      // Sequência inteira ainda não saiu, OU remarcação esperando só a frase final.
      OR: [{ confirmationVideoSentAt: null }, { rescheduleFinalPendingAt: { not: null } }],
    },
    orderBy: { createdAt: "desc" },
  });
  if (!pendingAttendanceAppointment) return null;
  const finalOnly = Boolean(pendingAttendanceAppointment.confirmationVideoSentAt);

  // classifyAttendanceReply (anthropic.ts) substitui a antiga tool
  // confirm_attendance — classifica a resposta do lead em
  // REMARCA/NAO_REMARCA/DUVIDA. Nunca lança (ver a função — qualquer erro
  // de chamada/parsing já cai em DUVIDA sozinho), e DUVIDA é tratado em
  // applyAttendanceReplyDecision exatamente como "nada pendente ainda":
  // nem dispara a sequência, nem cancela o timer de 1h, e (ver
  // handleInboundInstagramMessage) nem muda a instrução da IA pra esse
  // turno — o job de timeout (processAttendanceConfirmationTimeouts)
  // decide mais tarde, com mais contexto (ou nenhum, se o lead nunca mais
  // responder). Mesmo comportamento seguro de sempre, só que decidido mais
  // cedo no turno.
  const decision = await classifyAttendanceReply(params.recentHistory);
  return { appointmentId: pendingAttendanceAppointment.id, decision, finalOnly };
}

// Aplica a decisão já calculada por checkPendingAttendanceReply — nunca
// reclassifica. Separada só pra poder ser chamada depois de
// generateLeadReply, no fim do turno (mesmo ponto onde
// maybeHandlePendingAttendanceReply, versão anterior desta função, era
// chamada), sem duplicar a classificação feita mais cedo no mesmo turno.
export async function applyAttendanceReplyDecision(params: {
  clinicId: string;
  conversationId: string;
  appointmentId: string;
  decision: AttendanceReplyDecision;
}): Promise<void> {
  if (params.decision === "REMARCA") {
    // Cancela a espera — o fluxo de remarcação segue normal pelo resto da
    // conversa (schedule_appointment, se o lead der um horário novo, seta
    // attendancePromptSentAt de novo — ver comentário lá).
    await prisma.appointment.updateMany({
      where: { id: params.appointmentId, confirmationVideoSentAt: null },
      data: { attendancePromptSentAt: null },
    });
  } else if (params.decision === "NAO_REMARCA") {
    await fireAttendanceConfirmationSequence({
      appointmentId: params.appointmentId,
      clinicId: params.clinicId,
      conversationId: params.conversationId,
    });
  }
}

// -----------------------------------------------------------------------
// Confirmação explícita da transferência pro vendedor/dono, contas STORE
// (ver AccountType, offer_seller_transfer, Conversation.sellerTransferOfferedAt/
// sellerTransferConfirmedAt) — substitui a qualificação de lead por
// inferência de conteúdo (ambiente + sinal indireto), que tinha um furo
// real: lead citava o ambiente e até perguntava preço, mas dizia
// explicitamente que não queria falar com o vendedor agora, e era
// qualificado por engano. Mesmo padrão de checkPendingAttendanceReply/
// applyAttendanceReplyDecision acima (check ANTES de generateLeadReply,
// decisão aplicada imediatamente — aqui não há motivo pra adiar pro fim do
// turno, já que não existe nenhuma sequência de mídia pra ordenar depois
// da resposta da IA).
// -----------------------------------------------------------------------

// Nenhuma oferta fica pendente pra sempre — nem "aguardando resposta"
// (sellerTransferOfferedAt) nem "confirmado, aguardando WhatsApp"
// (sellerTransferConfirmedAt). 24h pros dois casos (ver
// processSellerTransferTimeouts, mais abaixo): o primeiro expira em
// silêncio (sem disparar nada — o lead só nunca respondeu claramente); o
// segundo dispara o aviso ao dono/vendedor mesmo assim, avisando que o
// WhatsApp não chegou (o vendedor precisa puxar pelo Instagram).
export const SELLER_TRANSFER_OFFER_EXPIRES_AFTER_MS = 24 * 60 * 60 * 1000;

// Avalia se há uma oferta de transferência pendente de resposta (ver
// offer_seller_transfer) e, se houver — e ainda não tiver expirado —
// classifica a resposta mais recente do lead (classifySellerTransferReply,
// anthropic.ts). Null sem nenhuma oferta pendente, ou com uma oferta
// pendente mas já expirada (tratada como se não existisse mais aqui — o
// job de timeout, abaixo, cuida de limpar o campo; nunca reclassifica uma
// oferta velha demais pra ainda valer como resposta a ela).
export async function checkPendingSellerTransferReply(params: {
  sellerTransferOfferedAt: Date | null;
  recentHistory: ChatTurn[];
  now?: Date;
}): Promise<SellerTransferReplyDecision | null> {
  if (!params.sellerTransferOfferedAt) return null;
  const now = params.now ?? new Date();
  const ageMs = now.getTime() - params.sellerTransferOfferedAt.getTime();
  if (ageMs > SELLER_TRANSFER_OFFER_EXPIRES_AFTER_MS) return null;
  return classifySellerTransferReply(params.recentHistory);
}

// Aplica a decisão já calculada por checkPendingSellerTransferReply — nunca
// reclassifica. CONFIRMA avança pro estado "confirmado, aguardando
// WhatsApp" (sellerTransferConfirmedAt) — a IA pede o telefone neste MESMO
// turno (ver buildSellerTransferConfirmedContext, abaixo), e o aviso ao
// dono/vendedor só dispara quando save_lead_phone confirmar o número (ver
// handleInboundInstagramMessage) ou, faltando isso, no timeout de 24h
// (processSellerTransferTimeouts). RECUSA limpa a oferta sem disparar nada
// — a conversa segue normal, sem insistir. DUVIDA não muda nada (oferta
// continua pendente até a próxima resposta do lead ou o timeout de 24h).
export async function applySellerTransferReplyDecision(params: {
  conversationId: string;
  decision: SellerTransferReplyDecision;
}): Promise<{ sellerTransferOfferedAt: null; sellerTransferConfirmedAt: Date } | { sellerTransferOfferedAt: null } | null> {
  if (params.decision === "CONFIRMA") {
    const confirmedAt = new Date();
    await prisma.conversation.update({
      where: { id: params.conversationId },
      data: { sellerTransferOfferedAt: null, sellerTransferConfirmedAt: confirmedAt },
    });
    return { sellerTransferOfferedAt: null, sellerTransferConfirmedAt: confirmedAt };
  }
  if (params.decision === "RECUSA") {
    await prisma.conversation.update({
      where: { id: params.conversationId },
      data: { sellerTransferOfferedAt: null },
    });
    return { sellerTransferOfferedAt: null };
  }
  return null; // DUVIDA — nada a aplicar
}

// Instrução interna (nunca Clinic.aiSystemPrompt nem o prompt padrão) pra
// avisar a IA que o lead ACABOU de confirmar (ou já tinha confirmado, num
// turno anterior, e ainda não deu o WhatsApp) que quer ser conectado ao
// vendedor — pede o número com DDD neste turno, sem precisar que o prompt
// de cada conta reescreva essa instrução manualmente.
export function buildSellerTransferConfirmedContext(awaitingPhone: boolean): string | null {
  if (!awaitingPhone) return null;
  return (
    "[O lead confirmou que quer ser conectado com o vendedor/dono pra receber um orçamento. Peça o " +
    "WhatsApp dele agora (com DDD) e chame save_lead_phone assim que ele informar — o sistema cuida do " +
    "resto a partir daí. Se o lead já tiver dado um telefone antes nesta mesma conversa, confirme que esse " +
    "é o número certo pra receber o contato do vendedor.]"
  );
}

// Job do worker (ver src/worker/index.ts) — duas varreduras independentes,
// ambas sobre o mesmo prazo de 24h (SELLER_TRANSFER_OFFER_EXPIRES_AFTER_MS):
//   1. Ofertas "aguardando resposta" (sellerTransferOfferedAt) nunca
//      respondidas claramente (ficaram em DUVIDA, ou o lead simplesmente
//      nunca respondeu) — expiram em SILÊNCIO, sem disparar nada. O lead
//      só nunca confirmou.
//   2. Ofertas "confirmadas, aguardando WhatsApp" (sellerTransferConfirmedAt)
//      sem telefone em 24h — dispara o aviso ao dono/vendedor MESMO ASSIM,
//      avisando que o contato direto não chegou (o vendedor precisa puxar
//      pelo Instagram), e escalona pra NEEDS_HUMAN. Mesma trava final
//      (qualifiedLeadAlertSentAt) de todo outro caminho até o aviso.
export async function processSellerTransferTimeouts(): Promise<{ expiredOffers: number; firedWithoutPhone: number }> {
  const now = new Date();
  const threshold = new Date(now.getTime() - SELLER_TRANSFER_OFFER_EXPIRES_AFTER_MS);

  const expiredOffersResult = await prisma.conversation.updateMany({
    where: { sellerTransferOfferedAt: { not: null, lte: threshold } },
    data: { sellerTransferOfferedAt: null },
  });

  const pendingWithoutPhone = await prisma.conversation.findMany({
    where: {
      sellerTransferConfirmedAt: { not: null, lte: threshold },
      qualifiedLeadAlertSentAt: null,
    },
    select: { id: true, clinicId: true, leadId: true },
    take: 50,
  });

  let firedWithoutPhone = 0;
  for (const conv of pendingWithoutPhone) {
    try {
      const [clinic, lead, recentMessages] = await Promise.all([
        prisma.clinic.findUnique({ where: { id: conv.clinicId } }),
        prisma.lead.findUnique({ where: { id: conv.leadId } }),
        prisma.message.findMany({
          where: { conversationId: conv.id },
          orderBy: { createdAt: "desc" },
          take: 8,
          select: { sender: true, content: true },
        }),
      ]);
      if (!clinic || !lead) continue; // defesa — nunca deveria acontecer (FKs sempre resolvem)

      await sendQualifiedLeadAlert({
        clinicId: clinic.id,
        conversationId: conv.id,
        whatsappInstanceName: clinic.whatsappInstanceName,
        ownerWhatsappNumbers: clinic.ownerWhatsappNumbers,
        leadName: lead.name,
        leadPhone: lead.phone,
        leadIgUsername: lead.igUsername,
        reason:
          "Lead confirmou interesse em receber orçamento do vendedor, mas não passou o WhatsApp em 24h — " +
          "contato só pelo Instagram.",
        recentMessages: recentMessages.reverse().map((m) => ({
          sender: m.sender === "LEAD" ? ("LEAD" as const) : ("IA" as const),
          content: m.content,
        })),
      });
      await prisma.conversation.update({
        where: { id: conv.id },
        data: {
          status: "NEEDS_HUMAN",
          needsHumanReason: "Lead qualificado — confirmou querer falar com o vendedor (WhatsApp não chegou em 24h).",
          sellerTransferConfirmedAt: null,
        },
      });
      firedWithoutPhone++;
    } catch (err) {
      // Mesmo isolamento por item de processAttendanceConfirmationTimeouts
      // (acima) — uma falha nesta conversa específica nunca pode impedir
      // as outras do mesmo lote de serem tentadas.
      console.error(`[vexo:seller-transfer] Falha ao disparar aviso sem telefone (conversationId=${conv.id}):`, err);
    }
  }

  return { expiredOffers: expiredOffersResult.count, firedWithoutPhone };
}

// Sequência de confirmação de presença (vídeo institucional + cafezinho) —
// histórico de três gerações de bug real reportadas em produção quando
// isto ainda era só o vídeo, resolvidas consolidando a chamada num ÚNICO
// ponto (ver o fim de handleInboundInstagramMessage): o vídeo saía
// IMEDIATAMENTE ao agendar, antes do WhatsApp sequer ter sido informado;
// depois, mesmo com essa trava, saía "no meio" da sequência por ser
// chamado de dois lugares diferentes no mesmo turno; depois, mesmo
// consolidado num único ponto, saía cedo demais — logo depois de
// schedule_appointment confirmar o horário, ANTES do lead responder "sim,
// posso ir" — porque nada no código sabia identificar o fim de verdade da
// sequência de confirmação de presença (que só existia como texto livre
// gerado pela IA).
//
// Correção atual (bug mais recente: vídeo e "cafezinho" saindo colados,
// o vídeo passando despercebido): a IA não escreve mais nenhum texto de
// cafezinho — só pergunta "posso contar com sua presença?" e segue a
// conversa (ver dateTimeContext, acima). Appointment.attendancePromptSentAt
// (setado por scheduleAppointment, mais acima) marca que essa pergunta
// está pendente; dois disparadores decidem o que fazer com a resposta:
//   1. A resposta do lead, classificada por classifyAttendanceReply
//      (anthropic.ts) — ver o bloco no fim de handleInboundInstagramMessage.
//   2. processAttendanceConfirmationTimeouts (mais abaixo), rodando no
//      worker a cada 3 minutos — se passar 1h sem resposta
//      (ATTENDANCE_AUTO_SEND_AFTER_MS), dispara a mesma sequência sozinho,
//      respeitando a janela de envio do follow-up.
//
// Esta função é o disparo de fato, chamada pelos dois — nunca direto pela
// IA. Trava por Appointment.confirmationVideoSentAt (reivindicada com um
// update condicional, mesmo padrão de claimMessage em dispatch.ts) garante
// que a sequência sai UMA ÚNICA VEZ por agendamento, mesmo que o job de
// timeout e a resposta do lead cheguem ao mesmo tempo — só uma das duas
// chamadas concorrentes vence a reivindicação; a outra devolve false sem
// mandar nada.
// Exportada só pra teste (mesmo padrão de buildAvailabilityCheck, acima).
export async function fireAttendanceConfirmationSequence(params: {
  appointmentId: string;
  clinicId: string;
  conversationId: string;
}): Promise<boolean> {
  const [clinic, conversation, appointment] = await Promise.all([
    prisma.clinic.findUnique({ where: { id: params.clinicId } }),
    prisma.conversation.findUnique({ where: { id: params.conversationId }, include: { lead: true } }),
    // scheduledAt capturado AQUI, antes de qualquer envio — é o valor
    // contra o qual a frase final (último elo, ver dispatch.ts) confere se
    // o agendamento foi remarcado nesse meio-tempo, antes de decidir se
    // ainda faz sentido mandar "até [dia]".
    prisma.appointment.findUnique({
      where: { id: params.appointmentId },
      select: { scheduledAt: true, confirmationVideoSentAt: true, rescheduleFinalPendingAt: true },
    }),
  ]);
  if (!conversation?.lead.phone) return false;
  if (!appointment) return false; // defensivo — appointmentId sempre vem de uma query que já filtra agendamento existente
  if (!clinic) return false;

  // Remarcação de um agendamento que já recebeu a sequência: NÃO reenvia
  // nada da sequência, só a frase final com o dia novo ("Perfeito. Até
  // [dia]."). Trava própria (rescheduleFinalPendingAt), uma vez por remarcação.
  if (appointment.confirmationVideoSentAt) {
    if (!appointment.rescheduleFinalPendingAt || !clinic.attendanceFinalEnabled) return false;
    const finalClaim = await prisma.appointment.updateMany({
      where: { id: params.appointmentId, rescheduleFinalPendingAt: { not: null } },
      data: { rescheduleFinalPendingAt: null },
    });
    if (finalClaim.count !== 1) return false;
    const latestPending = await prisma.message.findFirst({
      where: { conversationId: params.conversationId, direction: "OUTBOUND", status: "PENDING" },
      orderBy: [{ scheduledFor: "desc" }, { id: "desc" }],
      select: { scheduledFor: true },
    });
    const after = Math.max(Date.now(), latestPending?.scheduledFor?.getTime() ?? 0);
    await prisma.message.create({
      data: {
        conversationId: params.conversationId,
        direction: "OUTBOUND",
        sender: "SYSTEM",
        content: resolveAttendanceFinalMessage(clinic.attendanceFinalMessage, appointment.scheduledAt, new Date()),
        status: "PENDING",
        scheduledFor: new Date(after + ATTENDANCE_VIDEO_INTRO_DELAY_MS),
      },
    });
    return true;
  }

  // Nenhum item marcado pra enviar (ou vídeo marcado mas sem arquivo —
  // checado de novo aqui, defensivo) — não é erro, só significa "nada pra
  // fazer agora"; a próxima chamada (job de 1h seguinte, ou uma nova
  // resposta do lead) tenta de novo, caso a configuração mude nesse meio-
  // tempo. De propósito ANTES da reivindicação abaixo — nada é marcado
  // como "já enviado" se não havia o que enviar de verdade.
  const items = buildAttendanceSequenceItems(
    {
      introEnabled: clinic.confirmationVideoCaptionEnabled,
      videoEnabled: clinic.confirmationVideoEnabled,
      tipEnabled: clinic.attendanceTipEnabled,
      finalEnabled: clinic.attendanceFinalEnabled,
    },
    Boolean(clinic.confirmationVideoUrl)
  );
  if (items.length === 0) return false;

  const claim = await prisma.appointment.updateMany({
    where: { id: params.appointmentId, confirmationVideoSentAt: null },
    data: { confirmationVideoSentAt: new Date() },
  });
  if (claim.count !== 1) return false; // outra chamada concorrente já disparou

  // Bug real reportado em produção (ver histórico grande acima): o vídeo
  // saía IMEDIATAMENTE (scheduledFor: agora), antes da própria mensagem de
  // texto deste turno (reply.text, com delay adaptativo — ver
  // computeAdaptiveDelaySeconds) ter saído.
  //
  // Segundo bug real reportado, mesma família: a mensagem de confirmação do
  // agendamento ("Sua avaliação está marcada para...") e a apresentação do
  // vídeo ("vou te mandar um vídeo rápido...") saindo COLADAS, sem
  // intervalo nenhum. Causa raiz: o valor antigo usado como âncora vinha de
  // um parâmetro (afterScheduledFor) calculado pelo CHAMADOR — uma variável
  // local em handleInboundInstagramMessage (o scheduledFor da própria
  // resposta deste turno, congelado no momento em que ela foi criada) ou um
  // "agora" literal no job de timeout de 1h. Nos dois casos, nada garantia
  // que esse valor ainda refletisse a realidade no momento em que este
  // código de fato rodava — bastava o processamento (classificação +
  // geração da IA) demorar um pouco mais que o próprio delay adaptativo da
  // resposta pendente pra esse valor já estar no passado, fazendo
  // introAt = valor_já_passado + 10s cair perto (ou dentro) do MESMO ciclo
  // de despacho (dispatchDueMessages roda a cada 15s) da resposta ainda
  // PENDING — as duas saíam juntas, sem qualquer intervalo real percebido
  // pelo lead.
  //
  // Corrigido buscando a referência direto no banco: o scheduledFor da
  // última Message OUTBOUND ainda PENDING desta conversa (normalmente a
  // própria resposta de texto deste turno, ou a foto de resultado, se
  // houver — mas também cobre qualquer outra mensagem pendente que o
  // chamador não soubesse rastrear, como no job de timeout) — nunca menor
  // que "agora" (Math.max), pra nunca ancorar num instante já passado. Essa
  // é a MESMA lógica pros dois chamadores (resposta do lead no mesmo turno
  // e o job de 1h) — elimina a dependência de cada um calcular/rastrear
  // isso por conta própria.
  const latestPendingOutbound = await prisma.message.findFirst({
    where: { conversationId: params.conversationId, direction: "OUTBOUND", status: "PENDING" },
    orderBy: [{ scheduledFor: "desc" }, { id: "desc" }],
    select: { scheduledFor: true },
  });
  const afterScheduledFor = new Date(Math.max(Date.now(), latestPendingOutbound?.scheduledFor?.getTime() ?? 0));

  // Entrada da sequência — mesmo delay pro primeiro item ativo, qualquer
  // que seja (antes, só valia pra "intro", que era sempre obrigatória;
  // agora o primeiro item pode ser video/tip/final se os anteriores
  // estiverem desmarcados).
  const firstItemAt = new Date(afterScheduledFor.getTime() + ATTENDANCE_VIDEO_INTRO_DELAY_MS);
  const introText = clinic.confirmationVideoCaption?.trim() || DEFAULT_CONFIRMATION_VIDEO_CAPTION;
  const tipText = clinic.attendanceTipMessage?.trim() || DEFAULT_ATTENDANCE_TIP_MESSAGE;
  const finalText = resolveAttendanceFinalMessage(clinic.attendanceFinalMessage, appointment.scheduledAt, new Date());

  // Só o PRIMEIRO item ativo é criado aqui — os seguintes são criados em
  // CADEIA, cada um só depois que dispatch.ts confirma o SENT do anterior
  // (ver PendingAttendanceStep, no topo do arquivo, e o comentário grande
  // em ATTENDANCE_VIDEO_DELAY_AFTER_INTRO_MS). O que os itens seguintes
  // vão precisar (mediaUrl/tipText/finalText/appointmentId/scheduledAtMs)
  // já viaja resolvido daqui — nenhum item mais adiante recalcula nada
  // por conta própria, só repassa.
  // items.length > 0 já garantido acima (return false antes) — firstItem
  // nunca é undefined. "intro" só pode ser o primeiro item (garantido por
  // buildAttendanceSequenceItems) — o resto da lista nunca a contém.
  const [firstItemOrUndefined, ...rest] = items;
  const firstItem = firstItemOrUndefined!;
  // Mensagem de endereço como ÚLTIMO elo (ver clinic-location.ts) — só
  // conta Clínica e só com endereço preenchido. A trava de "uma vez só"
  // (claimAddressMessage) roda na hora de criar esse elo, em dispatch.ts.
  const addressText = clinic.accountType === "CLINIC" ? buildClinicAddressMessage(clinic) : null;
  const remaining = [...(rest as AttendanceStepKind[]), ...(addressText ? (["address"] as const) : [])];
  await prisma.message.create({
    data: {
      conversationId: params.conversationId,
      direction: "OUTBOUND",
      sender: "SYSTEM",
      content: attendanceItemContent(firstItem, { introText, tipText, finalText }),
      mediaUrl: firstItem === "video" ? clinic.confirmationVideoUrl : null,
      status: "PENDING",
      scheduledFor: firstItemAt,
      pendingAttendanceStep:
        remaining.length > 0
          ? encodePendingAttendanceStep({
              next: "attendance",
              remaining,
              mediaUrl: clinic.confirmationVideoUrl,
              tipText,
              finalText,
              ...(addressText ? { addressText } : {}),
              appointmentId: params.appointmentId,
              scheduledAtMs: appointment.scheduledAt.getTime(),
            })
          : null,
    },
  });
  return true;
}

// Job do worker (ver src/worker/index.ts, a cada 3 minutos) — dispara a
// sequência vídeo+cafezinho sozinho quando o lead não respondeu à
// pergunta de presença dentro de ATTENDANCE_AUTO_SEND_AFTER_MS (1h).
//
// Respeita a janela de envio do follow-up (FollowUpSettings — mesma usada
// por dispatchFollowUpSteps, follow-up.ts): se a 1h vencer fora da janela,
// este ciclo não dispara nada — o próximo ciclo (3 min depois) tenta de
// novo, e assim sucessivamente até a janela abrir. Nunca descarta: o
// filtro é sempre "já venceu há mais de 1h", então o agendamento continua
// elegível em todo ciclo seguinte até finalmente disparar.
//
// `conversation: { status: { notIn: [...] } }` cobre o caso comum (conversa
// ainda no mesmo estado de quando a pergunta foi feita); NEEDS_HUMAN/LOST
// de verdade já têm o timer explicitamente cancelado em escalateToHuman e
// no branch needsHuman de handleInboundInstagramMessage (attendancePromptSentAt
// zerado ali) — este filtro aqui é só uma segunda trava, nunca a única.
export async function processAttendanceConfirmationTimeouts(): Promise<{ fired: number }> {
  const now = new Date();
  const threshold = new Date(now.getTime() - ATTENDANCE_AUTO_SEND_AFTER_MS);

  const pending = await prisma.appointment.findMany({
    where: {
      status: { in: ["SCHEDULED", "CONFIRMED"] },
      attendancePromptSentAt: { not: null, lte: threshold },
      // Sequência inteira ainda não saiu, OU remarcação esperando só a frase final.
      OR: [{ confirmationVideoSentAt: null }, { rescheduleFinalPendingAt: { not: null } }],
      conversation: { status: { notIn: ["NEEDS_HUMAN", "LOST"] } },
    },
    select: { id: true, clinicId: true, conversationId: true },
    orderBy: { attendancePromptSentAt: "asc" },
    take: 50,
  });

  if (pending.length === 0) return { fired: 0 };

  const { windowDays, windowStartMinute, windowEndMinute } = await getFollowUpWindowSettings();
  const windowOpenNow = nextValidSendTime(now, windowDays, windowStartMinute, windowEndMinute).getTime() === now.getTime();
  if (!windowOpenNow) return { fired: 0 }; // fora da janela — adia pro próximo ciclo, nunca descarta

  let fired = 0;
  for (const appt of pending) {
    if (!appt.conversationId) continue; // defesa — nunca deveria acontecer (attendancePromptSentAt só é setado por scheduleAppointment, que sempre tem conversationId)
    try {
      const sent = await fireAttendanceConfirmationSequence({
        appointmentId: appt.id,
        clinicId: appt.clinicId,
        conversationId: appt.conversationId,
      });
      if (sent) fired++;
    } catch (err) {
      // Mesmo isolamento por item de processSilentConversations
      // (follow-up.ts) — uma falha neste agendamento específico nunca pode
      // impedir os outros do mesmo lote de serem tentados.
      console.error(`[vexo:attendance] Falha ao disparar sequência (appointmentId=${appt.id}):`, err);
    }
  }
  return { fired };
}

// Confirmação IMEDIATA do agendamento por WhatsApp — bug relatado: nenhuma
// mensagem confirmava o agendamento por WhatsApp, mesmo com o número
// informado; só existiam o vídeo institucional (Instagram, gate bem mais
// rígido — ver fireAttendanceConfirmationSequence acima) e os lembretes de
// véspera (12h/3h antes, ReminderConfig/reminders.ts). Diferente dos dois:
// esta dispara assim que o agendamento existe E o telefone está
// disponível, sem esperar a sequência de confirmação de presença nem uma
// janela fixa antes da consulta.
//
// INDEPENDENTE de maybeSendInstagramConfirmationCard (mais abaixo), de
// propósito: os dois canais são enfileirados e despachados sem nenhuma
// dependência entre si — chamados do mesmo call site, mas cada um com sua
// própria trava (Appointment.whatsappConfirmationSentAt /
// instagramConfirmationSentAt). Se este (WhatsApp) não tiver o que mandar
// (clínica sem WhatsApp conectado, telefone ainda não informado) ou
// falhar depois de esgotar as tentativas (ver isAppointmentConfirmation,
// dispatch.ts), o Instagram sai normalmente do mesmo jeito — e vice-versa.
//
// Mesma arquitetura de despacho de tudo mais no VEXO: NÃO chama
// sendWhatsappMessage direto — só enfileira um Message (channel
// WHATSAPP, status PENDING), despachado de fato por dispatchDueMessages
// (src/lib/dispatch.ts), com o mesmo claim atômico contra envio em dobro
// (ver PR do bug de mensagem duplicada) e a mesma resiliência a
// crash/redeploy no meio do envio. isAppointmentConfirmation: true marca
// esta Message pra dispatchOneMessage aplicar até 3 tentativas com
// backoff crescente antes de desistir (ver comentário grande lá) —
// Follow-up (mesmo channel WHATSAPP, Message sem essa marca) continua com
// uma tentativa só, sem retry, exatamente como sempre foi.
//
// Idempotente (Appointment.whatsappConfirmationSentAt) e silenciosa
// quando ainda não há o que mandar (sem agendamento ativo, sem telefone,
// ou clínica sem WhatsApp conectado) — mesmo padrão de
// fireAttendanceConfirmationSequence, chamada do mesmo único call site.
// Agendamento novo x remarcação (ver scheduleAppointment): só é
// remarcação quando o agendamento ativo da conversa ainda não aconteceu.
// Um ativo que já ficou no passado não é remarcado — o novo horário vira
// outro agendamento, com sequência própria.
export function findReschedulableAppointment<T extends { scheduledAt: Date }>(existing: T | null, now: Date): T | null {
  return existing && existing.scheduledAt.getTime() > now.getTime() ? existing : null;
}

// Endereço no WhatsApp, logo depois da confirmação. Com coordenadas salvas
// (contas que tinham o link do Maps), vai o pino nativo; sem elas, vai o
// endereço em texto com os links do Maps e do Waze (busca pelo endereço).
// `text` também é o plano B se a Evolution recusar o pino. Null sem endereço.
export function buildWhatsappClinicLocation(clinic: {
  name: string;
  address: string | null;
  googleMapsUrl: string | null;
  googleMapsLat: number | null;
  googleMapsLng: number | null;
}): { location: WhatsappLocation | null; text: string } | null {
  const links = clinicMapLinks(clinic);
  if (!links) return null;
  const address = clinic.address!.trim();
  return {
    location:
      clinic.googleMapsLat != null && clinic.googleMapsLng != null
        ? { latitude: clinic.googleMapsLat, longitude: clinic.googleMapsLng, name: clinic.name, address }
        : null,
    text: [`📍 ${address}`, `Google Maps: ${links.maps}`, `Waze: ${links.waze}`].join("\n"),
  };
}

async function maybeSendWhatsappConfirmation(params: { clinicId: string; conversationId: string }) {
  const appointment = await prisma.appointment.findFirst({
    where: { conversationId: params.conversationId, status: { in: ["SCHEDULED", "CONFIRMED"] } },
    orderBy: { createdAt: "desc" },
  });
  if (!appointment || appointment.whatsappConfirmationSentAt) return;

  const [clinic, conversation] = await Promise.all([
    prisma.clinic.findUnique({ where: { id: params.clinicId }, include: { whatsappCloudAccount: { select: { id: true } } } }),
    prisma.conversation.findUnique({ where: { id: params.conversationId }, include: { lead: true } }),
  ]);
  // Com WhatsApp oficial conectado, a confirmação sai SÓ por ele (modelo, já
  // com o endereço); sem ele, pela Evolution como sempre.
  const viaCloud = Boolean(clinic?.whatsappCloudAccount);
  if (!clinic || (!viaCloud && !clinic.whatsappInstanceName)) return;
  // Ainda sem WhatsApp — não é erro, só significa "ainda não é a hora"; a
  // próxima chamada (quando o telefone chegar) tenta de novo.
  if (!conversation?.lead.phone) return;

  // Nome já é garantido pela trava de schedule_appointment (ver
  // scheduleAppointment mais acima — nunca confirma sem um nome real
  // salvo), mas o "primeiro nome" em si (split) merece um fallback
  // defensivo caso o lead tenha informado só um nome de uma palavra
  // estranha ou algo inesperado.
  const leadFirstName = conversation.lead.name?.trim().split(/\s+/)[0] || "tudo bem";
  const location = clinic.accountType === "CLINIC" && !viaCloud ? buildWhatsappClinicLocation(clinic) : null;
  const cloudConfirmation: CloudTemplateMessage | null = viaCloud
    ? {
        name: "vexo_confirmacao_agendamento",
        params: {
          nome: leadFirstName,
          clinica: clinic.name,
          ...formatAppointmentDateParts(appointment.scheduledAt),
          endereco: clinic.address ?? "",
        },
      }
    : null;

  // "Backfill" do evento do Google Calendar — cobre o caso comum de
  // schedule_appointment ser confirmado ANTES do telefone chegar (a
  // ferramenta não exige telefone, só nome, ver scheduleAppointment mais
  // acima): sem isto, um evento criado sem telefone ainda nunca seria
  // atualizado depois, mesmo com o WhatsApp chegando numa conversa
  // seguinte. Best-effort (não pode impedir a mensagem de confirmação de
  // sair só porque o Google Calendar falhou) — roda só uma vez, protegido
  // pelo mesmo whatsappConfirmationSentAt gravado abaixo.
  if (appointment.googleEventId && conversation.lead.name) {
    try {
      await updateCalendarEventDescription(
        params.clinicId,
        appointment.googleEventId,
        buildCalendarEventDescription({ leadName: conversation.lead.name, leadPhone: conversation.lead.phone })
      );
    } catch (err) {
      console.error("[vexo] Falha ao atualizar descrição do evento no Google Calendar:", err);
    }
  }

  await prisma.$transaction([
    prisma.message.create({
      data: {
        conversationId: params.conversationId,
        direction: "OUTBOUND",
        sender: "AI",
        channel: "WHATSAPP",
        content: cloudConfirmation
          ? renderCloudTemplate(cloudConfirmation)
          : formatAppointmentConfirmationMessage({
              leadFirstName,
              clinicName: clinic.name,
              scheduledAt: appointment.scheduledAt,
              clinicAddress: clinic.address,
            }),
        isAppointmentConfirmation: true,
        ...(cloudConfirmation ? { whatsappTemplate: encodeCloudTemplateMessage(cloudConfirmation) } : {}),
        status: "PENDING",
        scheduledFor: new Date(),
      },
    }),
    // Endereço (pino ou texto com links) logo depois da confirmação — mesma transação, então
    // sai uma vez só por agendamento (whatsappConfirmationSentAt).
    ...(location
      ? [
          prisma.message.create({
            data: {
              conversationId: params.conversationId,
              direction: "OUTBOUND",
              sender: "SYSTEM",
              channel: "WHATSAPP",
              content: location.text,
              ...(location.location ? { whatsappLocation: encodeWhatsappLocation(location.location) } : {}),
              status: "PENDING",
              scheduledFor: new Date(Date.now() + ATTENDANCE_ADDRESS_DELAY_MS),
            },
          }),
        ]
      : []),
    prisma.appointment.update({
      where: { id: appointment.id },
      data: { whatsappConfirmationSentAt: new Date() },
    }),
  ]);
}

// Dados do cartão de confirmação de agendamento por Instagram, guardados
// em Message.instagramConfirmationCard (JSON) — mesmo padrão de
// ClinicContactCard, acima: dispatchOneMessage (dispatch.ts) decodifica
// isso na hora de enviar pra montar o Generic Template (sem botão, ao
// contrário do cartão de contato).
export type InstagramConfirmationCard = { title: string; subtitle: string };

export function encodeInstagramConfirmationCard(card: InstagramConfirmationCard): string {
  return JSON.stringify(card);
}

// null em qualquer JSON inválido/inesperado — mesmo espírito defensivo de
// decodeClinicContactCard, acima: um valor corrompido não pode travar o
// despacho da mensagem, só forçar o fallback em texto (ver
// dispatchOneMessage, dispatch.ts).
export function decodeInstagramConfirmationCard(raw: string): InstagramConfirmationCard | null {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && typeof parsed.title === "string" && typeof parsed.subtitle === "string") {
      return parsed as InstagramConfirmationCard;
    }
  } catch {
    // ignora — JSON inválido cai no null abaixo
  }
  return null;
}

// Subtítulo do cartão de confirmação — dia/horário (ver formatDateTimeLabel,
// whatsapp.ts) + endereço da clínica, só se preenchido (senão omite por
// completo, nunca uma linha vazia ou "endereço não informado"). "·" em vez
// de quebra de linha de propósito — o subtítulo de um Generic Template do
// Instagram é um campo de UMA linha; diferente do texto corrido da
// confirmação por WhatsApp (formatAppointmentConfirmationMessage), que usa
// \n normalmente. Exportada só pra teste.
export function buildInstagramConfirmationCardSubtitle(scheduledAt: Date, clinicAddress?: string | null): string {
  const dataHorario = formatDateTimeLabel(scheduledAt, new Date());
  const address = clinicAddress?.trim();
  return address ? `${dataHorario} · ${address}` : dataHorario;
}

// Decisão de produto: a confirmação de agendamento sai SÓ por WhatsApp —
// o lead que acabou de agendar já recebe a frase da IA confirmando o
// horário na mesma conversa do Instagram (+ "posso contar com sua
// presença?"), uma segunda confirmação em cartão ali seria redundante.
// Desligada (não apagada), mesmo padrão de REMINDERS_ENABLED/
// WEEKLY_SUMMARY_WHATSAPP_ENABLED (reminders.ts/weekly-summary.ts):
// nenhuma coluna/tabela apagada, sem migration — Appointment.
// instagramConfirmationSentAt e Message.instagramConfirmationCard ficam
// no banco sem uso (isAppointmentConfirmation continua valendo, só pra
// retentativa da confirmação por WhatsApp, ver dispatch.ts). Guard dentro
// da própria função (abaixo) e em dispatchOneMessage (dispatch.ts, mesma
// flag importada) — fácil reverter (= true) se o produto decidir trazer
// o cartão de volta, sem precisar reescrever nada.
export const INSTAGRAM_CONFIRMATION_CARD_ENABLED = false;

// Confirmação IMEDIATA do agendamento por INSTAGRAM, via cartão (Generic
// Template, sem botão — ver sendInstagramGenericTemplateCard, instagram.ts)
// — MESMO conteúdo da confirmação por WhatsApp, acima (nome da clínica,
// dia/horário, endereço só se preenchido), só que como cartão (título =
// nome da clínica, subtítulo = dia/horário/endereço) em vez de texto
// corrido. Se a Graph API rejeitar o cartão, dispatchOneMessage (dispatch.ts)
// manda o MESMO texto da confirmação por WhatsApp em texto normal — por
// isso `content`, abaixo, já vem pronto com formatAppointmentConfirmationMessage,
// nunca usado de verdade quando o cartão é aceito, mas sempre disponível
// pro fallback. Nunca duas mensagens de confirmação no Instagram pro mesmo
// agendamento: Appointment.instagramConfirmationSentAt trava isso (mesmo
// padrão de whatsappConfirmationSentAt, acima).
//
// INDEPENDENTE de maybeSendWhatsappConfirmation de propósito (pedido
// explícito, ver comentário grande lá): não olha pro telefone do lead nem
// pro WhatsApp da clínica — só precisa do agendamento existir. Se o
// WhatsApp da clínica estiver desconectado (ou o telefone do lead ainda
// não tiver chegado), o Instagram sai normalmente do mesmo jeito.
//
// scheduledFor ANCORADO no scheduledFor da resposta principal deste turno
// (+2s) — NUNCA "agora" (ao contrário da confirmação por WhatsApp, que é
// outro canal/outra janela de chat e não tem esse risco): a resposta
// principal da IA neste mesmo turno (que inclui "posso contar com sua
// presença?", ver dateTimeContext) já está enfileirada com o delay
// adaptativo normal, que pode ser bem maior que instantâneo — sem ancorar
// nisso, o cartão de confirmação podia chegar ANTES da própria resposta
// no mesmo chat do Instagram. Mesmo padrão de clinicContactCard, acima.
// Nunca atrasa, duplica ou altera a sequência de confirmação de presença
// (apresentação -> vídeo -> cafezinho -> frase final, ver
// fireAttendanceConfirmationSequence): aquela só começa numa resposta
// FUTURA do lead (depois de "posso contar com sua presença?"), sempre
// depois desta Message já ter sido criada — mensagens independentes, sem
// nenhum ponto de contato entre as duas cadeias.
//
// DESLIGADA (ver INSTAGRAM_CONFIRMATION_CARD_ENABLED, acima) — sai antes
// de tocar no banco, mesmo padrão de processReminders (reminders.ts).
async function maybeSendInstagramConfirmationCard(params: {
  clinicId: string;
  conversationId: string;
  scheduledFor: Date;
}): Promise<void> {
  if (!INSTAGRAM_CONFIRMATION_CARD_ENABLED) return;

  const appointment = await prisma.appointment.findFirst({
    where: { conversationId: params.conversationId, status: { in: ["SCHEDULED", "CONFIRMED"] } },
    orderBy: { createdAt: "desc" },
  });
  if (!appointment || appointment.instagramConfirmationSentAt) return;

  const [clinic, conversation] = await Promise.all([
    prisma.clinic.findUnique({ where: { id: params.clinicId } }),
    prisma.conversation.findUnique({ where: { id: params.conversationId }, include: { lead: true } }),
  ]);
  if (!clinic || !conversation) return;

  // Mesmo fallback defensivo de maybeSendWhatsappConfirmation, acima — o
  // nome em si já é garantido pela trava de scheduleAppointment.
  const leadFirstName = conversation.lead.name?.trim().split(/\s+/)[0] || "tudo bem";

  await prisma.$transaction([
    prisma.message.create({
      data: {
        conversationId: params.conversationId,
        direction: "OUTBOUND",
        sender: "AI",
        content: formatAppointmentConfirmationMessage({
          leadFirstName,
          clinicName: clinic.name,
          scheduledAt: appointment.scheduledAt,
          clinicAddress: clinic.address,
        }),
        instagramConfirmationCard: encodeInstagramConfirmationCard({
          title: clinic.name,
          subtitle: buildInstagramConfirmationCardSubtitle(appointment.scheduledAt, clinic.address),
        }),
        status: "PENDING",
        scheduledFor: new Date(params.scheduledFor.getTime() + 2_000),
      },
    }),
    prisma.appointment.update({
      where: { id: appointment.id },
      data: { instagramConfirmationSentAt: new Date() },
    }),
  ]);
}
