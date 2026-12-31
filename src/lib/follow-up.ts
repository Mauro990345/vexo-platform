import { prisma } from "@/lib/prisma";
import type { ConversationStatus } from "@prisma/client";
import { classifyConversation } from "@/lib/anthropic";
import { toChatHistory } from "@/lib/chat-history";
import { nextValidSendTime } from "@/lib/follow-up-window";
import { getLLMProvider } from "@/lib/llm/provider";
import { renderMessageTemplate } from "@/lib/message-template";
import { normalizeBrazilianWhatsappNumber } from "@/lib/whatsapp";
import { NO_SHOW_SEQUENCE, encodeCloudTemplateMessage, renderCloudTemplate } from "@/lib/whatsapp-cloud-templates";

// Duas sequências de follow-up independentes (ver FollowUpTrigger no schema):
//
//  - SILENCE: automático — o lead para de responder. Detectado sozinho pela
//    última mensagem da conversa, sem ação manual de ninguém. Só vale ANTES
//    do agendamento: a query abaixo olha só conversas com status
//    IN_CONVERSATION, então some da lista assim que o lead agenda (status
//    vira SCHEDULED) — dali em diante é só o fluxo de lembrete/no-show.
//    A decisão final usa Haiku para não reabrir follow-up em conversas que
//    já chegaram a uma conclusão natural (ex: recusa explícita).
//
//  - NO_SHOW: manual — só a secretária sabe se o paciente compareceu, o
//    sistema não tem como saber sozinho. Disparado pela chave "Compareceu /
//    Não compareceu" na tela do agendamento (ver src/lib/appointments.ts) —
//    não há nenhuma detecção automática por tempo decorrido.
//
// As mensagens enviadas seguem a sequência configurável em FollowUpStep
// (editável em /crm/follow-up, uma lista por trigger), e só saem dentro da
// janela de envio configurável (ver follow-up-window.ts) — fora da janela,
// o horário de envio é adiado pra próxima ocorrência válida em vez de
// disparar na hora.
//
// Cada log de follow-up avança pela sequência do seu próprio trigger a cada
// execução do worker, e para de avançar assim que o lead responde: ver
// cancelPendingFollowUp, chamada tanto por conversation-pipeline.ts (lead
// respondeu) quanto por appointments.ts (secretária desmarcou "não
// compareceu").

const DEFAULT_SILENCE_HOURS = 24;
// Faltas marcadas antes desta data não entram na sequência por modelo: não
// disparar mensagem pra paciente por uma marcação antiga.
const NO_SHOW_SEQUENCE_SINCE = new Date("2026-12-31T22:06:52Z");
const DEFAULT_WINDOW_DAYS = [1, 2, 3, 4, 5];
const DEFAULT_WINDOW_START_MINUTE = 8 * 60;
const DEFAULT_WINDOW_END_MINUTE = 18 * 60;

async function getSettings() {
  const settings = await prisma.followUpSettings.findUnique({ where: { id: "singleton" } });
  return {
    silenceHours: settings?.silenceHours ?? DEFAULT_SILENCE_HOURS,
    windowDays: settings?.windowDays?.length ? settings.windowDays : DEFAULT_WINDOW_DAYS,
    windowStartMinute: settings?.windowStartMinute ?? DEFAULT_WINDOW_START_MINUTE,
    windowEndMinute: settings?.windowEndMinute ?? DEFAULT_WINDOW_END_MINUTE,
  };
}

// Exportado pra conversation-pipeline.ts reconhecer reengajamento (lead
// voltando depois de sumir por muito tempo) com o MESMO limiar usado aqui
// pra disparar follow-up automático — evita um segundo número mágico
// desencontrado do primeiro.
export async function getSilenceHours(): Promise<number> {
  return (await getSettings()).silenceHours;
}

// Exportado pra processAttendanceConfirmationTimeouts (conversation-pipeline.ts)
// reaproveitar a MESMA janela de envio do follow-up (configurável em
// /crm/clinicas/[id]/agente-ia) pro timeout de 1h da sequência de
// confirmação de presença, em vez de inventar uma janela separada.
export async function getFollowUpWindowSettings(): Promise<{
  windowDays: number[];
  windowStartMinute: number;
  windowEndMinute: number;
}> {
  const { windowDays, windowStartMinute, windowEndMinute } = await getSettings();
  return { windowDays, windowStartMinute, windowEndMinute };
}

// Move a conversa pra FOLLOW_UP e abre um log — chamada tanto pela detecção
// automática de silêncio quanto pela marcação manual de "não compareceu"
// (src/lib/appointments.ts). `previousStatus` é opcional e só usado pelo
// caminho de não-comparecimento: guarda em que coluna do Pipeline a
// conversa estava antes de mover, pra dar pra desfazer depois voltando pra
// lá em vez de assumir uma coluna fixa — ver setAppointmentAttendance.
//
// O prazo da sequência conta a partir do momento em que este log é criado
// (triggeredAt usa o default now() do schema) — inclusive pro NO_SHOW, ou
// seja, a partir do CLIQUE da secretária em "Não compareceu", não do
// horário agendado da consulta. Isso é proposital: o lead pode ter avisado
// por fora (telefone) que vai atrasar ou remarcar, e a secretária só marca
// "não compareceu" depois de confirmar que é o caso — contar a partir do
// horário agendado faria a primeira mensagem de reengajamento disparar
// imediatamente ao clicar (prazo já vencido), confundindo um lead que já
// tinha avisado que estava a caminho.
export async function triggerFollowUp(
  conversationId: string,
  trigger: "SILENCE" | "NO_SHOW",
  previousStatus?: ConversationStatus
) {
  await prisma.$transaction([
    prisma.conversation.update({
      where: { id: conversationId },
      data: { status: "FOLLOW_UP", ...(previousStatus ? { previousStatus } : {}) },
    }),
    prisma.followUpLog.create({ data: { conversationId, trigger } }),
  ]);
}

// Interrompe qualquer follow-up em andamento numa conversa: fecha os logs
// abertos (o dispatcher para de avançá-los) e cancela mensagens já
// enfileiradas (status PENDING) que ainda não saíram de fato — sem isso,
// uma mensagem que já tinha sido posta na fila pelo worker ainda seria
// enviada mesmo depois do lead responder ou da secretária desmarcar.
export async function cancelPendingFollowUp(
  conversationId: string,
  at: Date = new Date(),
  newConversationStatus?: ConversationStatus
) {
  await prisma.$transaction([
    prisma.followUpLog.updateMany({
      where: { conversationId, respondedAt: null },
      data: { respondedAt: at },
    }),
    prisma.message.deleteMany({
      where: { conversationId, status: "PENDING", sender: "AI" },
    }),
    ...(newConversationStatus
      ? [prisma.conversation.update({ where: { id: conversationId }, data: { status: newConversationStatus } })]
      : []),
  ]);
}

// Teto por ciclo — mesmo racional de dispatchDueMessages (dispatch.ts,
// take: 50): sem isso, esta função processava TODAS as conversas
// silenciosas de uma vez, uma por uma, cada uma com uma chamada de IA
// (classifyConversation) real. Ver diagnóstico de capacidade (avaliação
// de escala pra 100 clínicas) — esse era o candidato mais forte a
// estourar o intervalo de 30min entre ciclos conforme o volume de
// conversas silenciosas crescesse, sem nenhum limite pra segurar isso.
// Prioriza as conversas silenciosas HÁ MAIS TEMPO (lastLeadMessageAt
// ascendente) — se o lote não cobrir tudo num ciclo só, as mais atrasadas
// são tentadas primeiro, e o resto entra no próximo ciclo (30min depois),
// nunca ficando pra trás indefinidamente enquanto o volume não passar
// consistentemente da capacidade deste teto.
const SILENT_CONVERSATION_BATCH_SIZE = 50;

// Exportada só pra teste (mesmo padrão de dispatchFollowUpSteps, mais
// abaixo) — chamada de verdade continua sendo via processFollowUps.
export async function processSilentConversations(): Promise<number> {
  const { silenceHours } = await getSettings();
  const silenceThreshold = new Date(Date.now() - silenceHours * 60 * 60 * 1000);

  // status: IN_CONVERSATION exclui de propósito quem já agendou (SCHEDULED)
  // — o gatilho de silêncio só vale antes do agendamento acontecer.
  const staleConversations = await prisma.conversation.findMany({
    where: { status: "IN_CONVERSATION", lastLeadMessageAt: { lt: silenceThreshold } },
    // Desempate por id — mesmo motivo do `history` em conversation-pipeline.ts:
    // mensagens do mesmo lote do lead (ou do mesmo $transaction de resposta
    // da IA) têm createdAt empatado, e sem desempate toChatHistory (abaixo)
    // pode mesclá-las fora de ordem antes de classifyConversation julgar a
    // conversa.
    include: { messages: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
    orderBy: { lastLeadMessageAt: "asc" },
    take: SILENT_CONVERSATION_BATCH_SIZE,
  });

  let triggered = 0;
  for (const conv of staleConversations) {
    // Bug real em produção: FollowUpLog SEMPRE vazia, mesmo com conversas
    // claramente elegíveis (silenceHours ultrapassado há horas) e a
    // janela de envio liberada — o sistema nunca sequer TENTAVA disparar.
    // Causa raiz: nada neste `for` estava protegido por try/catch. Se
    // classifyConversation lançasse uma exceção pra UMA conversa (ex:
    // provider.complete() falhando — candidato concreto: OPENROUTER_API_KEY
    // não configurada no serviço WORKER especificamente, depois da troca
    // de LLM_PROVIDER pra "openrouter" — ver PR anterior sobre Luna no
    // classificador), o `for` inteiro abortava ali: nem as conversas
    // SEGUINTES desta mesma leva eram tentadas, nem dispatchFollowUpSteps()
    // (chamado depois, em processFollowUps, só DEPOIS deste loop terminar)
    // chegava a rodar naquele ciclo — derrubando também NO_SHOW e
    // qualquer log SILENCE já aberto anteriormente, que nem dependem de
    // classifyConversation. Isso explica "sempre vazia": se a causa for
    // determinística (uma variável de ambiente faltando, não uma falha
    // intermitente), TODO ciclo (a cada 30min) falha da mesma forma, pra
    // sempre, sem nenhum follow-up jamais sendo tentado. Isola por
    // conversa agora: uma falha aqui nunca mais pode impedir as outras
    // nem o passo de despacho.
    try {
      // Checagem original: algum log ainda ABERTO (de qualquer trigger) pra
      // essa conversa — guarda contra corrida com o próprio status (na
      // prática não deveria coexistir com IN_CONVERSATION, já que
      // triggerFollowUp move pra FOLLOW_UP, mas mantém a rede de segurança
      // como estava).
      const alreadyPending = await prisma.followUpLog.findFirst({
        where: { conversationId: conv.id, respondedAt: null },
      });
      if (alreadyPending) continue;

      // Regra nova: a sequência SILENCE roda UMA ÚNICA VEZ por conversa —
      // não só "uma vez por vez que está aberta". Sem isto, um lead que
      // respondeu (fechando o log via cancelPendingFollowUp, ver
      // reopeningFromFollowUp em conversation-pipeline.ts) e depois
      // silenciou de novo passava pela checagem acima (não há mais log
      // aberto) e disparava a sequência inteira outra vez, do passo 0,
      // repetindo as mesmas mensagens. Agora qualquer log SILENCE já
      // existente pra essa conversa — aberto ou já respondido, completo ou
      // com só o passo 1 enviado antes do lead responder — bloqueia um novo
      // disparo pra sempre. Não afeta NO_SHOW (checagem separada, continua
      // podendo repetir por agendamento — não é o caso deste trigger).
      const alreadyRanSilenceSequence = await prisma.followUpLog.findFirst({
        where: { conversationId: conv.id, trigger: "SILENCE" },
      });
      if (alreadyRanSilenceSequence) continue;

      const signal = await classifyConversation(toChatHistory(conv.messages));
      const activeProvider = getLLMProvider();
      const modelLabel = `${process.env.LLM_PROVIDER ?? "anthropic"}:${activeProvider.modelForTier("backstage")}`;
      // Diagnóstico PERMANENTE (não temporário — este é o único ponto de
      // decisão de todo o gatilho SILENCE, e até agora não deixava nenhum
      // rastro CONSULTÁVEL em lugar nenhum quando decidia NÃO disparar —
      // só um console.log, invisível sem acesso a log do Railway. Bug
      // real reportado: uma conversa claramente elegível, travada há
      // muito mais que um ciclo, sem NENHUM registro do motivo em
      // FollowUpLog nem em Conversation (needsHumanReason, previousStatus
      // — nenhum dos dois é sobre isso). Persiste direto na conversa
      // agora (lastSilenceCheckAt/Suggested/Reason/Model), visível em
      // /crm/dispatch-status sem precisar de log nenhum — cobre aceito e
      // recusado, sempre, não só quando dá erro.
      await prisma.conversation.update({
        where: { id: conv.id },
        data: {
          lastSilenceCheckAt: new Date(),
          lastSilenceCheckSuggested: signal.suggestedFollowUp,
          lastSilenceCheckReason: signal.suggestedFollowUpReason || null,
          lastSilenceCheckModel: modelLabel,
        },
      });
      console.log(
        `[vexo:followup] conversationId=${conv.id} silenceHours=${silenceHours} model=${modelLabel} ` +
          `suggestedFollowUp=${signal.suggestedFollowUp} suggestedFollowUpReason=${JSON.stringify(signal.suggestedFollowUpReason)} ` +
          `summary=${JSON.stringify(signal.summary)}`
      );
      if (!signal.suggestedFollowUp) continue;

      await triggerFollowUp(conv.id, "SILENCE");
      triggered++;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[vexo:followup] ERRO ao processar conversationId=${conv.id} — pulando pra próxima:`, err);
      // Mesmo diagnóstico persistido acima, agora pro caso de ERRO — sem
      // isso, uma falha específica desta conversa (não um problema
      // sistêmico do ciclo inteiro, já coberto por
      // FollowUpSettings.lastSilenceCheckError) ficava só no console,
      // igual ao caso que motivou esta correção inteira.
      await prisma.conversation
        .update({
          where: { id: conv.id },
          data: {
            lastSilenceCheckAt: new Date(),
            lastSilenceCheckSuggested: null,
            lastSilenceCheckReason: `[ERRO] ${message}`,
            lastSilenceCheckModel: null,
          },
        })
        .catch((updateErr) =>
          console.error(`[vexo:followup] Falha ao gravar diagnóstico de erro pra conversationId=${conv.id}:`, updateErr)
        );
    }
  }
  return triggered;
}

// Identifica se uma Message (sender AI) foi enviada DENTRO de uma sequência
// de follow-up automático, sem precisar de nenhuma coluna nova em Message
// (nenhuma migration) — correlaciona pelo próprio intervalo [triggeredAt,
// respondedAt] de cada FollowUpLog da conversa (ver triggerFollowUp/
// cancelPendingFollowUp acima): toda Message criada por dispatchFollowUpSteps
// cai dentro de um desses intervalos; respondedAt null significa sequência
// ainda aberta (vale até agora). Usado só pra ROTULAR o histórico mandado
// à IA de conversação (ver toLabeledChatHistory em chat-history.ts, e o uso
// em conversation-pipeline.ts) — nunca muda nenhuma regra de follow-up em
// si, só ajuda o modelo a distinguir "respondi isso de verdade" de "isso
// foi um template automático da sequência".
export function isFollowUpMessage(
  createdAt: Date,
  followUpWindows: { triggeredAt: Date; respondedAt: Date | null }[]
): boolean {
  return followUpWindows.some((w) => createdAt >= w.triggeredAt && (w.respondedAt === null || createdAt <= w.respondedAt));
}

function addHours(date: Date, hours: number): Date {
  return new Date(date.getTime() + hours * 60 * 60 * 1000);
}

// Suporte à variável {{primeiro_nome}} no texto dos passos de follow-up
// (editável em /crm/follow-up) — a clínica escreve o texto uma vez e cada
// lead recebe com o próprio nome no lugar. Prioriza Lead.name (preenchido
// na abordagem manual); cai pro igUsername quando não tem; string vazia se
// nenhum dos dois existir (a mensagem sai sem o nome nesse caso, em vez de
// deixar a variável sem substituir).
//
// Bug real corrigido: ao cair pro igUsername, o nome saía com o @ inteiro
// sempre que ele tinha ponto (ex.: "mauro.iphone" — sem espaço nenhum, o
// split por `\s+` de antes não tinha efeito nenhum nesse caso). Instagram
// usa ponto como separador comum em username (ex. sobrenome.apelido,
// nome.profissao) — a parte depois do ponto raramente é o nome de
// verdade. Regra: @ com ponto usa só a parte ANTES do primeiro ponto
// (ex.: "mauro.iphone" -> "mauro"); @ sem ponto usa ele inteiro (ex.:
// "luiscarlos" -> "luiscarlos"). Só vale pro fallback de username — nome
// real (Lead.name) continua usando o primeiro nome por espaço, como já
// era.
//
// Exportadas (não só usadas aqui): conversation-pipeline.ts também aplica
// em clinic.aiSystemPrompt antes de mandar pro modelo — sem isso, um
// prompt customizado escrito com essa mesma variável (convenção já usada
// nos templates de lembrete/follow-up) sai literal na resposta da IA
// ("Por nada, {{primeiro_nome}}...") em vez de virar o nome do lead.
export function leadFirstName(lead: { name: string | null; igUsername: string | null }): string {
  const name = lead.name?.trim();
  if (name) return name.split(/\s+/)[0] ?? "";

  const username = lead.igUsername?.trim();
  if (!username) return "";
  return username.split(".")[0] ?? "";
}

export function applyTemplateVariables(text: string, lead: { name: string | null; igUsername: string | null }): string {
  return text.replaceAll("{{primeiro_nome}}", leadFirstName(lead));
}

// Usada pelos PASSOS de follow-up (dispatchFollowUpSteps, abaixo) — NÃO
// pelo prompt da IA (que continua em applyTemplateVariables, acima,
// intocado). Mesma fonte de nome de sempre (leadFirstName — segue caindo
// pro @ do Instagram quando não há Lead.name, comportamento conhecido e
// não alterado aqui), só a LIMPEZA muda: antes, nome vazio (leadFirstName
// devolve "") virava string vazia literal no lugar da variável, deixando
// pontuação quebrada (ex.: "Oi {{primeiro_nome}}, tudo bem?" ->
// "Oi , tudo bem?"). Agora usa renderMessageTemplate (message-template.ts,
// mesma função usada por lembretes/reativação): "" vira null (desconhecido)
// e a variável é REMOVIDA com limpeza de pontuação — nunca deixa resíduo.
// Qualquer OUTRA variável que a clínica digitar por engano no texto do
// passo (ex.: {{data_horario}}, que follow-up não suporta) também é
// removida pela mesma limpeza, nunca sai literal.
export function renderFollowUpMessage(text: string, lead: { name: string | null; igUsername: string | null }): string {
  return renderMessageTemplate(text, { primeiro_nome: leadFirstName(lead) || null });
}

type NoShowLog = {
  id: string;
  conversationId: string;
  triggeredAt: Date;
  lastStepIndex: number | null;
  lastStepSentAt: Date | null;
  conversation: {
    lastLeadMessageAt: Date | null;
    previousStatus: ConversationStatus | null;
    clinic: { whatsappCloudAccount: { id: string } | null };
    lead: { name: string | null; igUsername: string | null; phone: string | null };
    appointments: { id: string }[];
  };
};

// Resposta pelo WhatsApp oficial: o webhook só grava em WhatsappCloudMessage
// (não mexe na Conversation). DDD + 8 últimos dígitos, porque a Meta às vezes
// manda o número sem o nono dígito.
async function repliedOnCloudWhatsapp(accountId: string, phone: string, since: Date): Promise<boolean> {
  const digits = normalizeBrazilianWhatsappNumber(phone);
  const reply = await prisma.whatsappCloudMessage.findFirst({
    where: {
      accountId,
      direction: "INBOUND",
      createdAt: { gt: since },
      contactNumber: { startsWith: digits.slice(0, 4), endsWith: digits.slice(-8) },
    },
    select: { id: true },
  });
  return Boolean(reply);
}

// Passo da sequência "Não compareceu": sempre modelo do WhatsApp oficial.
async function dispatchNoShowStep(
  log: NoShowLog,
  now: Date,
  settings: { windowDays: number[]; windowStartMinute: number; windowEndMinute: number }
): Promise<boolean> {
  if (log.triggeredAt < NO_SHOW_SEQUENCE_SINCE) return false;
  const nextIndex = (log.lastStepIndex ?? -1) + 1;
  const step = NO_SHOW_SEQUENCE[nextIndex];
  if (!step) return false;

  const { conversation, conversationId } = log;
  const account = conversation.clinic.whatsappCloudAccount;
  const phone = conversation.lead.phone;

  // Parada conferida a cada ciclo (não só no vencimento do passo).
  const rescheduled = conversation.appointments.length > 0;
  const replied =
    Boolean(conversation.lastLeadMessageAt && conversation.lastLeadMessageAt > log.triggeredAt) ||
    Boolean(account && phone && (await repliedOnCloudWhatsapp(account.id, phone, log.triggeredAt)));
  if (rescheduled || replied) {
    // Volta pra coluna anterior, não IN_CONVERSATION: senão o "Parou de
    // responder" cobraria pelo Instagram quem respondeu pelo WhatsApp.
    await cancelPendingFollowUp(conversationId, now, rescheduled ? "SCHEDULED" : (conversation.previousStatus ?? "SCHEDULED"));
    return false;
  }

  if (now < addHours(log.lastStepSentAt ?? log.triggeredAt, step.offsetHours)) return false;
  // Fora da janela de envio o passo ESPERA (não é descartado, como no "Parou de responder").
  if (nextValidSendTime(now, settings.windowDays, settings.windowStartMinute, settings.windowEndMinute).getTime() !== now.getTime()) {
    return false;
  }

  const progress = prisma.followUpLog.update({ where: { id: log.id }, data: { lastStepIndex: nextIndex, lastStepSentAt: now } });
  if (!account || !phone) {
    console.log(`[vexo:followup] passo sem envio (sem WhatsApp oficial ou telefone): followUpLogId=${log.id} stepIndex=${nextIndex}`);
    await progress;
    return false;
  }

  const template = { name: step.name, params: { nome: leadFirstName(conversation.lead) || "tudo bem" } };
  await prisma.$transaction([
    prisma.message.create({
      data: {
        conversationId,
        direction: "OUTBOUND",
        sender: "AI",
        content: renderCloudTemplate(template),
        status: "PENDING",
        scheduledFor: now,
        channel: "WHATSAPP",
        whatsappTemplate: encodeCloudTemplateMessage(template),
      },
    }),
    progress,
  ]);
  return true;
}

// Exportada só pra teste (mesmo padrão já usado por buildAvailabilityCheck/
// isSlotFreeIgnoringOwnAppointment em conversation-pipeline.ts) — chamada
// de verdade continua sendo via processFollowUps, mais abaixo.
export async function dispatchFollowUpSteps(): Promise<number> {
  const [silenceSteps, settings] = await Promise.all([
    prisma.followUpStep.findMany({ where: { trigger: "SILENCE" }, orderBy: { order: "asc" } }),
    getSettings(),
  ]);

  const openLogs = await prisma.followUpLog.findMany({
    where: { respondedAt: null, conversation: { status: "FOLLOW_UP" } },
    include: {
      conversation: {
        select: {
          lastLeadMessageAt: true,
          previousStatus: true,
          clinic: { select: { whatsappCloudAccount: { select: { id: true } } } },
          lead: { select: { name: true, igUsername: true, phone: true } },
          appointments: {
            where: { status: { in: ["SCHEDULED", "CONFIRMED"] } },
            select: { id: true },
            take: 1,
          },
        },
      },
    },
  });

  let dispatched = 0;
  const now = new Date();

  for (const log of openLogs) {
    if (log.trigger === "NO_SHOW") {
      if (await dispatchNoShowStep(log, now, settings)) dispatched++;
      continue;
    }

    // Sem passo configurado: não envia nada — sem mensagem padrão/fallback.
    // Só sai o que a clínica configurou explicitamente em /crm/follow-up.
    const steps = silenceSteps;

    const nextIndex = (log.lastStepIndex ?? -1) + 1;
    const nextStep = steps[nextIndex];
    if (!nextStep) continue; // sequência já concluída para este log

    const dueAt = log.lastStepSentAt
      ? addHours(log.lastStepSentAt, nextStep.offsetHours)
      : addHours(log.triggeredAt, nextStep.offsetHours);
    if (now < dueAt) continue;

    // Confere de novo, bem no momento de enviar, se o lead já respondeu ou
    // já tem agendamento marcado desde o último passo — normalmente isso já
    // teria cancelado o follow-up antes (ver cancelPendingFollowUp, chamada
    // assim que a resposta/o agendamento chega), mas essa segunda checagem
    // não confia cegamente nisso: cobre corrida entre o worker e o evento
    // que cancela, e qualquer forma futura de confirmar agendamento que não
    // passe por um dos pontos que já cancelam.
    const sinceRef = log.lastStepSentAt ?? log.triggeredAt;
    const leadReplied = Boolean(log.conversation.lastLeadMessageAt && log.conversation.lastLeadMessageAt > sinceRef);
    const rescheduled = log.conversation.appointments.length > 0;

    if (leadReplied || rescheduled) {
      await cancelPendingFollowUp(log.conversationId, now, rescheduled ? "SCHEDULED" : "IN_CONVERSATION");
      continue;
    }

    // O passo já venceu (dueAt <= now) — mas só é enviado se a janela
    // estiver ABERTA agora. Comportamento pedido: se vence com a janela
    // fechada, o passo é DESCARTADO (pulado), nunca enviado quando a
    // janela abrir depois — nextValidSendTime devolve o próprio `now`
    // quando já está dentro da janela; qualquer valor diferente significa
    // que está fora agora.
    const nextWindowOpen = nextValidSendTime(now, settings.windowDays, settings.windowStartMinute, settings.windowEndMinute);
    if (nextWindowOpen.getTime() !== now.getTime()) {
      // Mesmo padrão já usado pelo passo WHATSAPP sem telefone (mais
      // abaixo): avança lastStepIndex/lastStepSentAt normalmente, sem
      // enviar nada — a sequência continua pro próximo passo, contado a
      // partir de AGORA (não muda o espaçamento configurado entre
      // passos). Sem campo novo no banco pra marcar isso — só um log, já
      // que não existe rastro nenhum hoje pro caso análogo do WHATSAPP.
      console.log(
        `[vexo:followup] passo descartado (janela de envio fechada): followUpLogId=${log.id} ` +
          `stepIndex=${nextIndex} now=${now.toISOString()}`
      );
      await prisma.followUpLog.update({
        where: { id: log.id },
        data: { lastStepIndex: nextIndex, lastStepSentAt: now },
      });
      continue;
    }

    const stepContent = nextStep.content ? renderFollowUpMessage(nextStep.content, log.conversation.lead) : "";

    const messagesToCreate = [];

    if (stepContent) {
      messagesToCreate.push({
        conversationId: log.conversationId,
        direction: "OUTBOUND" as const,
        sender: "AI" as const,
        content: stepContent,
        status: "PENDING" as const,
        scheduledFor: now,
      });
    }
    if (nextStep.attachmentUrl) {
      messagesToCreate.push({
        conversationId: log.conversationId,
        direction: "OUTBOUND" as const,
        sender: "AI" as const,
        content: stepContent ? "[anexo]" : "",
        mediaUrl: nextStep.attachmentUrl,
        status: "PENDING" as const,
        // Se já existe uma mensagem de texto no mesmo passo, o anexo chega
        // logo em seguida, como duas mensagens separadas (limite da API do
        // Instagram: não dá pra combinar texto + anexo numa única mensagem).
        scheduledFor: stepContent ? new Date(now.getTime() + 5_000) : now,
      });
    }

    await prisma.$transaction([
      ...messagesToCreate.map((data) => prisma.message.create({ data })),
      prisma.followUpLog.update({
        where: { id: log.id },
        // lastStepSentAt marca o momento em que o passo foi PROCESSADO (pra
        // contar o espaçamento até o próximo a partir daqui), não o horário
        // de envio real — assim o espaçamento entre passos não fica maior só
        // porque um deles teve que esperar a janela abrir.
        data: { lastStepIndex: nextIndex, lastStepSentAt: now },
      }),
    ]);
    dispatched++;
  }

  return dispatched;
}

export async function processFollowUps(): Promise<{ triggered: number; stepsDispatched: number }> {
  // Mesma proteção do try/catch por conversa dentro de processSilentConversations
  // (ver comentário grande lá pro bug real que motivou isso), só que num
  // nível acima: mesmo uma falha ANTES do loop (ex: getSettings() ou a
  // consulta de staleConversations em si) não pode impedir
  // dispatchFollowUpSteps() de rodar — ele processa NO_SHOW e qualquer log
  // SILENCE já aberto em ciclos anteriores, nenhum dos dois depende de
  // classifyConversation, então não faz sentido ficarem reféns de uma
  // falha que é específica da detecção de silêncio.
  let triggered = 0;
  let silenceCheckError: string | null = null;
  try {
    triggered = await processSilentConversations();
  } catch (err) {
    silenceCheckError = err instanceof Error ? err.message : String(err);
    console.error("[vexo:followup] ERRO em processSilentConversations (ciclo inteiro) — dispatchFollowUpSteps roda mesmo assim:", err);
  }

  // Grava o resultado deste ciclo em FollowUpSettings — sucesso limpa
  // lastSilenceCheckError (null), falha grava a mensagem — pra ficar
  // visível em /crm/dispatch-status sem precisar de acesso a log do
  // Railway (o worker é um processo separado, sem UI própria). Ver
  // comentário grande no try/catch acima e em processSilentConversations
  // pro bug real que motivou isso: até aqui, uma falha determinística
  // (ex: variável de ambiente faltando) fazia TODO ciclo falhar do mesmo
  // jeito, pra sempre, sem nenhum jeito de confirmar isso de fora.
  await prisma.followUpSettings
    .upsert({
      where: { id: "singleton" },
      update: { lastSilenceCheckAt: new Date(), lastSilenceCheckError: silenceCheckError },
      create: { id: "singleton", lastSilenceCheckAt: new Date(), lastSilenceCheckError: silenceCheckError },
    })
    .catch((err) => console.error("[vexo:followup] Falha ao gravar diagnóstico de execução:", err));

  const stepsDispatched = await dispatchFollowUpSteps();
  return { triggered, stepsDispatched };
}
