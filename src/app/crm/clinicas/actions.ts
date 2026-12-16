"use server";

import crypto from "crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireInternalSession } from "@/lib/session";
import { setAppointmentAttendance, setAppointmentReturnPeriod, type SetAppointmentReturnPeriodResult } from "@/lib/appointments";
import {
  disconnectWhatsapp,
  renameWhatsappInstance,
  resetWhatsappInstanceName,
  refreshWhatsappStatus,
  resetWhatsappPairing,
  type WhatsappConnectionState,
} from "@/lib/whatsapp-connection";
import { disconnectGoogleCalendar } from "@/lib/google-calendar";
import { disconnectInstagram } from "@/lib/instagram";
import {
  connectWhatsappCloudAccount,
  connectWhatsappCloudAccountManually,
  disconnectWhatsappCloudAccount,
  sendWhatsappCloudTestMessage,
  WhatsappCloudApiError,
  type EmbeddedSignupResult,
} from "@/lib/whatsapp-cloud";
import { saveUploadedAttachment, deleteUploadedAttachment, saveUploadedAudioAttachment } from "@/lib/uploads";
import { validateBrazilianPhone } from "@/lib/whatsapp";
import { isGoogleMapsUrl, resolveGoogleMapsCoordinates } from "@/lib/clinic-location";
import {
  isValidReturnPeriodDays,
  toggleReactivationCardSent,
  sendReactivationWhatsAppMessage,
  type SendReactivationWhatsAppResult,
} from "@/lib/reactivation";
import { toggleNoShowCardSent, sendNoShowCardWhatsAppMessage } from "@/lib/no-show-cards";
import { toggleHotLeadCardSent, type ToggleHotLeadCardSentResult } from "@/lib/hot-lead-cards";
import { toggleNeverScheduledCardSent } from "@/lib/never-scheduled-cards";

const CONNECTION_LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 dias

function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

// Snapshot opcional (item 1 do pedido, "copiar configurações de outra
// clínica pra acelerar o setup") — campo "Copiar configurações de:" na
// tela Nova clínica (clinicas/nova/page.tsx), padrão "Nenhuma".
//
// O QUE É COPIADO (configurações EDITÁVEIS, nunca dado específico — pedido
// explícito, itens 2/3):
//   - aiSystemPrompt (Clinic): prompt da IA.
//   - firstBandDelaySeconds (Clinic): delay "até 1h" do Agente de IA —
//     também é "configuração do agente" (pedido explícito "e demais
//     configurações do agente"), não dado específico.
//   - ReminderConfig: hoursBefore (horários) + firstMessageTemplate/
//     secondMessageTemplate (textos dos 2 lembretes).
//   - ReactivationConfig: availablePeriods/defaultPeriods (prazos de
//     retorno) + dailyWhatsappLimit (limite diário Reativação+Faltou).
//     NUNCA message1-5 nem sequenceCounter — ver "o que NÃO é copiado"
//     abaixo.
//   - HotLeadConfig: dailyLimit (limite diário do Quente — "tentativas do
//     card Quente" do pedido é a cadência fixa 2/4/15 dias, código, não
//     dado por clínica; o que existe de configurável por clínica aqui é
//     só o limite diário). NUNCA stepXMessageY nem stepXSequenceCounter.
//
// O QUE NÃO É COPIADO (pedido explícito, item 3, + achados meus — ver
// resposta dada ao pedido original pra essa lista completa explicada):
//   - Dado específico da clínica: name/slug, address, clientWhatsappNumber,
//     active (sempre nasce true, o default do schema), confirmationVideoUrl/
//     confirmationVideoCaption, attendanceTipMessage/attendanceFinalMessage
//     (mesmo texto/sequência do vídeo de confirmação — mesma categoria,
//     mesmo tratamento), Briefing/BriefingLink.
//   - Conexões/credenciais: InstagramAccount, GoogleCalendarAccount,
//     whatsappInstanceName (cada clínica recebe o PRÓPRIO, derivado do seu
//     slug, nunca o da origem — instância da Evolution é por clínica, não
//     reaproveitável), ConnectionLink/ConnectionBundle, ClientPanelLink,
//     User (login do painel do cliente).
//   - Dado específico/histórico: Lead, Conversation, Appointment, Message,
//     FollowUpLog, ApproachLog, ResultPhoto (fotos reais de procedimentos
//     da clínica de origem), WeeklySummary, ReactivationShowcaseBackup (só
//     existe pra Clínica Demo).
//   - Contadores de rotação (ReactivationConfig.sequenceCounter,
//     HotLeadConfig.stepXSequenceCounter): estado de progresso de rodízio,
//     não configuração — a clínica nova começa do zero.
//   - message1-5/stepXMessageY (ReactivationConfig/HotLeadConfig): inertes
//     desde que os textos de Reativação/Quente viraram GLOBAIS (ver
//     ReactivationMessagesConfig/HotLeadMessagesConfig) — não haveria o
//     que copiar aí mesmo.
//   - Já são globais, não precisam de cópia nenhuma: os 4 textos dos cards
//     do Painel (Faltou/Não agendou/Reativação/Quente) e as 2 sequências
//     de Follow-up (Parou de responder/Não compareceu) — valem pra todas
//     as clínicas, inclusive a nova, sem nenhuma ação aqui.
export async function createClinic(formData: FormData) {
  await requireInternalSession();

  const name = String(formData.get("name") ?? "").trim();
  if (!name) throw new Error("Nome da clínica é obrigatório.");
  const address = String(formData.get("address") ?? "").trim() || null;
  const copyFromClinicId = String(formData.get("copyFromClinicId") ?? "").trim() || null;
  // "Clínica" (padrão) ou "Loja" (prospecção, sem agendamento) — ver
  // AccountType no schema. Qualquer valor diferente de "STORE" cai em
  // CLINIC (o <select> da tela só manda um dos dois, mas o resto do
  // código nunca confia 100% no formulário só porque a tela desabilita
  // uma opção).
  const accountType = String(formData.get("accountType") ?? "").trim() === "STORE" ? "STORE" : "CLINIC";

  const slug = slugify(name) + "-" + Math.random().toString(36).slice(2, 6);

  // null quando "Nenhuma" (padrão) ou se o id escolhido não existir mais
  // (corrida rara — a lista vem da mesma consulta que populou o <select>)
  // — nesse caso cai de volta pro comportamento de sempre, sem erro.
  const source = copyFromClinicId
    ? await prisma.clinic.findUnique({
        where: { id: copyFromClinicId },
        select: {
          aiSystemPrompt: true,
          firstBandDelaySeconds: true,
          reminderConfig: { select: { hoursBefore: true, firstMessageTemplate: true, secondMessageTemplate: true } },
          reactivationConfig: { select: { availablePeriods: true, defaultPeriods: true, dailyWhatsappLimit: true } },
          hotLeadConfig: { select: { dailyLimit: true } },
        },
      })
    : null;

  const clinic = await prisma.clinic.create({
    data: {
      name,
      slug,
      address,
      accountType,
      // Nome padrão da instância na Evolution API — SEMPRE derivado do
      // slug desta clínica nova, nunca copiado da origem (uma instância
      // WhatsApp é por clínica, não reaproveitável — ver "conexões" acima).
      // Pode ser trocado antes do primeiro pareamento em
      // /crm/clinicas/[id]/whatsapp (ex. pra reaproveitar uma instância já
      // validada).
      whatsappInstanceName: slug,
      pilotStartedAt: new Date(),
      pilotEndsAt: new Date(Date.now() + 21 * 24 * 60 * 60 * 1000),
      ...(source?.aiSystemPrompt != null ? { aiSystemPrompt: source.aiSystemPrompt } : {}),
      ...(source ? { firstBandDelaySeconds: source.firstBandDelaySeconds } : {}),
      // hoursBefore sempre criado (comportamento de sempre, com ou sem
      // snapshot) — só os valores mudam quando há origem com reminderConfig
      // próprio; sem origem (ou origem sem reminderConfig ainda salvo), cai
      // no default de sempre [24, 3].
      reminderConfig: {
        create: source?.reminderConfig
          ? { ...source.reminderConfig }
          : { hoursBefore: [24, 3] },
      },
      ...(source?.reactivationConfig ? { reactivationConfig: { create: { ...source.reactivationConfig } } } : {}),
      ...(source?.hotLeadConfig ? { hotLeadConfig: { create: { ...source.hotLeadConfig } } } : {}),
    },
  });

  revalidatePath("/crm");
  redirect(`/crm/clinicas/${clinic.id}`);
}

// Exclusão definitiva — usada na lista de "Contas" (ClinicSearchList).
// Desconecta as integrações externas antes (best-effort: uma falha ao
// revogar um token não deve impedir a exclusão, já que o objetivo é a
// clínica sumir da plataforma de qualquer forma). O resto — leads,
// conversas, mensagens, agendamentos, usuários, logs de follow-up etc. —
// some sozinho via onDelete: Cascade em todas as relações de Clinic no
// schema, não precisa apagar manualmente tabela por tabela.
export async function deleteClinic(clinicId: string) {
  await requireInternalSession();

  try {
    await disconnectInstagram(clinicId);
  } catch (err) {
    console.error("[vexo] Falha ao desconectar Instagram antes de excluir clínica:", err);
  }
  try {
    await disconnectGoogleCalendar(clinicId);
  } catch (err) {
    console.error("[vexo] Falha ao desconectar Google Calendar antes de excluir clínica:", err);
  }
  try {
    await disconnectWhatsapp(clinicId);
  } catch (err) {
    console.error("[vexo] Falha ao desconectar WhatsApp antes de excluir clínica:", err);
  }

  await prisma.clinic.delete({ where: { id: clinicId } });

  revalidatePath("/crm");
}

// Config da IA/agente — separada de updateClinicSettings (abaixo) pra viver
// na própria página "Agente de IA" sem arriscar sobrescrever os campos que
// ficaram em "Automações" quando os dois formulários salvam em momentos
// diferentes.
export async function updateAiAgentSettings(clinicId: string, formData: FormData) {
  await requireInternalSession();

  const aiSystemPrompt = String(formData.get("aiSystemPrompt") ?? "").trim() || null;
  const confirmationVideoCaption = String(formData.get("confirmationVideoCaption") ?? "").trim() || null;
  const attendanceTipMessage = String(formData.get("attendanceTipMessage") ?? "").trim() || null;
  const attendanceFinalMessage = String(formData.get("attendanceFinalMessage") ?? "").trim() || null;

  // Mesmo padrão de upload do anexo de follow-up (ver
  // src/app/crm/(global)/follow-up/actions.ts): campo de arquivo em vez de
  // URL colada — troca o vídeo mantendo a URL atual se nada for enviado, e
  // limpa o arquivo antigo do disco quando substituído ou removido.
  const currentConfirmationVideoUrl = String(formData.get("currentConfirmationVideoUrl") ?? "").trim() || null;
  const removeConfirmationVideo = formData.get("removeConfirmationVideo") === "on";
  const confirmationVideoFile = formData.get("confirmationVideoFile");
  const file = confirmationVideoFile instanceof File && confirmationVideoFile.size > 0 ? confirmationVideoFile : null;

  let confirmationVideoUrl = currentConfirmationVideoUrl;
  if (file) {
    confirmationVideoUrl = await saveUploadedAttachment(file, "confirmation-video");
    await deleteUploadedAttachment(currentConfirmationVideoUrl);
  } else if (removeConfirmationVideo) {
    await deleteUploadedAttachment(currentConfirmationVideoUrl);
    confirmationVideoUrl = null;
  }

  // Caixinha "Enviar" individual por item da sequência de confirmação de
  // presença (ver DESIGN.md, buildAttendanceSequenceItems em
  // conversation-pipeline.ts) — validado aqui de novo (a tela já desabilita
  // a caixinha nesses 2 casos, mas nunca é a única linha de defesa):
  // o vídeo só pode ficar marcado se existir um arquivo de verdade DEPOIS
  // desta mesma gravação (confirmationVideoUrl recém-calculado acima, não
  // o valor antigo); a frase de apresentação só pode ficar marcada se o
  // vídeo também estiver. Arquivo removido nesta mesma submissão força as
  // duas pra false, sem apagar nenhum texto configurado.
  const confirmationVideoEnabled = formData.get("confirmationVideoEnabled") === "on" && Boolean(confirmationVideoUrl);
  const confirmationVideoCaptionEnabled = formData.get("confirmationVideoCaptionEnabled") === "on" && confirmationVideoEnabled;
  const attendanceTipEnabled = formData.get("attendanceTipEnabled") === "on";
  const attendanceFinalEnabled = formData.get("attendanceFinalEnabled") === "on";

  // Áudio do orçamento — só aparece na tela (e só faz sentido) pra contas
  // STORE (ver AccountType, BUDGET_AUDIO_INTRO_TEXT, conversation-pipeline.ts),
  // mas lido/escrito aqui sem checar o tipo da conta — mesmo padrão do
  // resto dos campos deste action (ex.: confirmationVideoUrl é lido mesmo
  // numa conta onde não se aplica). Mesmo mecanismo de troca/remoção do
  // vídeo acima, só a validação muda (saveUploadedAudioAttachment valida
  // por extensão — AAC/M4A/WAV — não por MIME, ver uploads.ts).
  const currentBudgetAudioUrl = String(formData.get("currentBudgetAudioUrl") ?? "").trim() || null;
  const removeBudgetAudio = formData.get("removeBudgetAudio") === "on";
  const budgetAudioFile = formData.get("budgetAudioFile");
  const audioFile = budgetAudioFile instanceof File && budgetAudioFile.size > 0 ? budgetAudioFile : null;

  let budgetAudioUrl = currentBudgetAudioUrl;
  if (audioFile) {
    budgetAudioUrl = await saveUploadedAudioAttachment(audioFile, "budget-audio");
    await deleteUploadedAttachment(currentBudgetAudioUrl);
  } else if (removeBudgetAudio) {
    await deleteUploadedAttachment(currentBudgetAudioUrl);
    budgetAudioUrl = null;
  }

  await prisma.clinic.update({
    where: { id: clinicId },
    data: {
      aiSystemPrompt,
      confirmationVideoUrl,
      confirmationVideoCaption,
      attendanceTipMessage,
      attendanceFinalMessage,
      confirmationVideoEnabled,
      confirmationVideoCaptionEnabled,
      attendanceTipEnabled,
      attendanceFinalEnabled,
      budgetAudioUrl,
    },
  });

  revalidatePath(`/crm/clinicas/${clinicId}/agente-ia`);
}

// Formulário próprio (não junto de updateAiAgentSettings) pelo mesmo
// motivo do comentário acima — timing é conceitualmente separado de
// prompt/vídeo/WhatsApp, e por clínica (diferente das outras duas faixas
// de computeAdaptiveDelaySeconds, que são globais e ficam em Configurações).
export async function updateAiAgentTiming(clinicId: string, formData: FormData) {
  await requireInternalSession();

  const firstBandDelaySeconds = parseInt(String(formData.get("firstBandDelaySeconds") ?? ""), 10);
  if (!Number.isFinite(firstBandDelaySeconds) || firstBandDelaySeconds < 5 || firstBandDelaySeconds > 60) {
    throw new Error("O delay da faixa de até 1h precisa ser entre 5 e 60 segundos.");
  }

  await prisma.clinic.update({
    where: { id: clinicId },
    data: { firstBandDelaySeconds },
  });

  revalidatePath(`/crm/clinicas/${clinicId}/agente-ia`);
}

// Configuração geral da clínica (endereço, WhatsApp, ativa/inativa) — ver
// a tela de Automações (clinicas/[id]/automacoes/page.tsx).
export async function updateClinicSettings(clinicId: string, formData: FormData) {
  await requireInternalSession();

  const address = String(formData.get("address") ?? "").trim() || null;

  // Link do Google Maps (ver clinic-location.ts) — só links do Google Maps.
  // Coordenadas extraídas aqui, uma vez, só quando o link muda (ou ainda
  // não tinham saído) — nunca na hora do envio. Falhar a extração NÃO
  // impede salvar: a mensagem sai sem Waze e a tela mostra o aviso.
  const googleMapsUrl = String(formData.get("googleMapsUrl") ?? "").trim() || null;
  if (googleMapsUrl && !isGoogleMapsUrl(googleMapsUrl)) {
    throw new Error(
      "Link do Google Maps inválido: cole um link do Google Maps (google.com/maps, maps.app.goo.gl ou goo.gl/maps)."
    );
  }
  const currentLocation = await prisma.clinic.findUnique({
    where: { id: clinicId },
    select: { googleMapsUrl: true, googleMapsLat: true, googleMapsLng: true },
  });
  let googleMapsLat: number | null = null;
  let googleMapsLng: number | null = null;
  if (googleMapsUrl) {
    const unchanged =
      currentLocation?.googleMapsUrl === googleMapsUrl &&
      currentLocation.googleMapsLat != null &&
      currentLocation.googleMapsLng != null;
    if (unchanged) {
      googleMapsLat = currentLocation.googleMapsLat;
      googleMapsLng = currentLocation.googleMapsLng;
    } else {
      const coords = await resolveGoogleMapsCoordinates(googleMapsUrl);
      googleMapsLat = coords?.lat ?? null;
      googleMapsLng = coords?.lng ?? null;
    }
  }

  const clientWhatsappNumberRaw = String(formData.get("clientWhatsappNumber") ?? "").trim() || null;
  // Mesma validação de Lead.phone (ver saveLeadPhone, conversation-pipeline.ts)
  // — regra de produto: este é o ÚNICO uso de WhatsApp que resta (confirmação
  // de agendamento ao lead + o link wa.me mandado quando ele pede pra falar
  // com a clínica, ver clinicContactContext/maybeSendWhatsappConfirmation),
  // então um DDD faltando aqui quebraria algo que o lead vê de verdade. Só
  // valida o que está sendo gravado AGORA (vazio continua permitido, limpa
  // o campo); não reescreve nem apaga nada que já estava salvo — isso só
  // acontece se a própria clínica resubmeter o formulário.
  if (clientWhatsappNumberRaw) {
    const validation = validateBrazilianPhone(clientWhatsappNumberRaw);
    if (!validation.valid) {
      throw new Error(`WhatsApp da clínica: ${validation.reason}`);
    }
  }
  const clientWhatsappNumber = clientWhatsappNumberRaw;

  // Tipo de conta (ver AccountType no schema) — editável aqui também (não
  // só na criação), porque é razoável decidir/corrigir depois de já ter
  // criado a conta. Mesma regra de accountType em createClinic: qualquer
  // valor diferente de "STORE" cai em CLINIC.
  const accountType = String(formData.get("accountType") ?? "").trim() === "STORE" ? "STORE" : "CLINIC";

  // WhatsApp do dono/vendedor — só usado por contas STORE (ver
  // Clinic.ownerWhatsappNumber, formatQualifiedLeadAlert,
  // conversation-pipeline.ts), mas o campo em si pode ficar salvo mesmo
  // numa conta CLINIC (nunca lido nesse caso) — não precisa apagar se
  // alguém mudar o tipo de conta de volta pra CLINIC depois.
  const ownerWhatsappNumberRaw = String(formData.get("ownerWhatsappNumber") ?? "").trim() || null;
  if (ownerWhatsappNumberRaw) {
    const validation = validateBrazilianPhone(ownerWhatsappNumberRaw);
    if (!validation.valid) {
      throw new Error(`WhatsApp do dono/vendedor: ${validation.reason}`);
    }
  }
  const ownerWhatsappNumber = ownerWhatsappNumberRaw;
  // notifyWhatsappNumber/notifyWhatsappEnabled/remindersWhatsappEnabled:
  // campos e interruptores REMOVIDOS da tela (regra de produto: o WhatsApp
  // da clínica serve só pra confirmação de agendamento, nada mais sai por
  // WhatsApp) — de propósito NÃO lidos nem escritos aqui, pra não apagar
  // nenhum valor antigo ainda salvo no banco (as colunas continuam
  // existindo, só pararam de ser usadas em qualquer lugar do código).
  const active = formData.get("active") === "on";
  // Interruptor "Bônus Full Face" (ver Clinic.fullFaceBonusEnabled) — mesmo
  // form/botão, checkbox ao lado de "Clínica ativa".
  const fullFaceBonusEnabled = formData.get("fullFaceBonusEnabled") === "on";

  // firstReminderHours/secondReminderHours/firstMessageTemplate/
  // secondMessageTemplate NÃO são lidos aqui de propósito — ficam no
  // próprio form/botão "Salvar lembretes" (updateClinicReminders, abaixo),
  // separado deste. Se fossem lidos aqui também, salvar só os lembretes
  // (sem reenviar address/clientWhatsappNumber/active, que não existem
  // naquele form) faria este bloco calcular tudo como vazio/false e
  // APAGAR endereço, WhatsApp e status da clínica por engano — exatamente
  // o que não pode acontecer.

  await prisma.clinic.update({
    where: { id: clinicId },
    data: {
      address,
      googleMapsUrl,
      googleMapsLat,
      googleMapsLng,
      clientWhatsappNumber,
      active,
      fullFaceBonusEnabled,
      accountType,
      ownerWhatsappNumber,
    },
  });

  revalidatePath(`/crm/clinicas/${clinicId}/automacoes`);
  revalidatePath(`/crm/clinicas/${clinicId}`);
  revalidatePath("/dashboard", "layout");
  revalidatePath(`/crm/painel-cliente/${clinicId}`, "layout");
}

// Formulário PRÓPRIO (botão "Salvar lembretes", separado de "Salvar
// configuração" acima) — de propósito, pelo mesmo motivo explicado no
// comentário logo acima: salvar os lembretes nunca pode arriscar apagar
// endereço/WhatsApp/ativa por reenviar um form que não os contém.
//
// Decisão de produto: os lembretes de agendamento voltam (tinham sido
// removidos por entendimento errado de que a tela nunca era usada — ver
// histórico). Mesma validação/formato de antes: dois campos numéricos de
// horas (não um texto livre "24,3" — digitação solta é sujeita a erro de
// formatação) e dois textos opcionais (null = usa o texto padrão fixo,
// ver formatReminderMessage/applyReminderTemplate em src/lib/whatsapp.ts).
export async function updateClinicReminders(clinicId: string, formData: FormData) {
  await requireInternalSession();

  const firstReminderHours = parseInt(String(formData.get("firstReminderHours") ?? ""), 10);
  const secondReminderHours = parseInt(String(formData.get("secondReminderHours") ?? ""), 10);
  if (!Number.isFinite(firstReminderHours) || firstReminderHours <= 0) {
    throw new Error("Informe um número de horas válido (maior que zero) para o 1º lembrete.");
  }
  if (!Number.isFinite(secondReminderHours) || secondReminderHours <= 0) {
    throw new Error("Informe um número de horas válido (maior que zero) para o 2º lembrete.");
  }
  const hoursBefore = [firstReminderHours, secondReminderHours];
  const firstMessageTemplate = String(formData.get("firstMessageTemplate") ?? "").trim() || null;
  const secondMessageTemplate = String(formData.get("secondMessageTemplate") ?? "").trim() || null;

  await prisma.clinic.update({
    where: { id: clinicId },
    data: {
      reminderConfig: {
        upsert: {
          create: { hoursBefore, firstMessageTemplate, secondMessageTemplate },
          update: { hoursBefore, firstMessageTemplate, secondMessageTemplate },
        },
      },
    },
  });

  revalidatePath(`/crm/clinicas/${clinicId}/automacoes`);
}

// Seção "Reativação" de Automações — interna (só Mauro vê, nunca aparece
// pro cliente nem no Painel dele, ver automacoes/page.tsx). QUATRO ações
// independentes (pedido explícito — eram uma só, um botão gravava tudo):
// cada uma grava SÓ o próprio bloco (prazos disponíveis / prazos padrão /
// limite diário de WhatsApp / mensagens) via um upsert PARCIAL — nunca
// inclui os campos dos outros blocos no `update`, então salvar um nunca
// sobrescreve (ou apaga) os outros, mesmo que o form deles nunca tenha
// sido reenviado nesta visita à página. sequenceCounter NUNCA é lido/
// escrito aqui — fica intocado pelo upsert parcial (ver getReactivationCards,
// reactivation.ts), preservando a posição da rotação em sequência mesmo
// quando a clínica edita prazos ou mensagens.
//
// "availablePeriods"/"defaultPeriods" são grupos de checkboxes (ver
// automacoes/page.tsx), não um <select> único — formData.getAll devolve só
// os marcados. Lista vazia é um valor VÁLIDO (nenhum prazo disponível/
// padrão — um agendamento sem marcação manual simplesmente não gera
// nenhum card automático até a secretária marcar um prazo ela mesma, ou
// até a clínica marcar pelo menos um prazo padrão de novo).
export async function updateClinicReturnPeriods(clinicId: string, group: "available" | "default", formData: FormData) {
  await requireInternalSession();

  const fieldName = group === "available" ? "availablePeriods" : "defaultPeriods";
  const periods = formData
    .getAll(fieldName)
    .map((v) => parseInt(String(v), 10))
    .filter(isValidReturnPeriodDays);

  const data = group === "available" ? { availablePeriods: periods } : { defaultPeriods: periods };

  await prisma.reactivationConfig.upsert({
    where: { clinicId },
    create: { clinicId, ...data },
    update: data,
  });

  revalidatePath(`/crm/clinicas/${clinicId}/automacoes`);
}

// "Limite diário de envios por WhatsApp (Reativação + Faltou)" — item 1 do
// pedido, compartilhado pelos dois tipos de card (ver
// countTodaysWhatsappSends, reactivation.ts). Sempre válido (mínimo 1) —
// mesmo motivo do limite diário do Quente abaixo: zero desligaria o envio
// silenciosamente, sem nenhuma forma de a clínica saber por que o botão
// sumiu.
export async function updateClinicDailyWhatsappLimit(clinicId: string, formData: FormData) {
  await requireInternalSession();

  const dailyWhatsappLimit = parseInt(String(formData.get("dailyWhatsappLimit") ?? ""), 10);
  if (!Number.isFinite(dailyWhatsappLimit) || dailyWhatsappLimit < 1) {
    throw new Error("Informe um limite diário válido (1 ou mais).");
  }

  await prisma.reactivationConfig.upsert({
    where: { clinicId },
    create: { clinicId, dailyWhatsappLimit },
    update: { dailyWhatsappLimit },
  });

  revalidatePath(`/crm/clinicas/${clinicId}/automacoes`);
}

// Botão "Retorno" do card de agendamento (ver RetornoButton.tsx) — grava
// só o número de dias no próprio Appointment, não em ReactivationConfig (é
// por AGENDAMENTO, não por clínica). Validação do valor aqui (mesma lista
// fixa de isValidReturnPeriodDays) — setAppointmentReturnPeriod
// (appointments.ts) só decide SE a troca pode acontecer agora (trava:
// depois de enviado, não muda mais).
export async function setAppointmentReturnPeriodAction(
  appointmentId: string,
  selection: number | "unset"
): Promise<SetAppointmentReturnPeriodResult> {
  await requireInternalSession();

  if (selection !== "unset" && !isValidReturnPeriodDays(selection)) {
    throw new Error("Prazo de retorno inválido.");
  }

  const result = await setAppointmentReturnPeriod(appointmentId, selection);
  if (result.ok) {
    const appt = await prisma.appointment.findUnique({ where: { id: appointmentId }, select: { clinicId: true } });
    if (appt) revalidatePath(`/crm/clinicas/${appt.clinicId}`);
  }
  return result;
}

// Card "Quente" (ver hot-lead-cards.ts) — AJUSTE (pedido explícito,
// "unificar os textos... numa única tela GLOBAL"): os 9 textos saíram
// daqui (agora em HotLeadMessagesConfig, editados em Follow-up → "Cards
// do Painel" — ver updatePanelCardSettings, follow-up/actions.ts); esta
// action ficou só com o que continua POR CLÍNICA. dailyLimit sempre
// válido (mínimo 1) — zero desligaria o card silenciosamente sem nenhuma
// forma de a clínica saber por que nenhum card aparece.
export async function updateClinicHotLeadDailyLimit(clinicId: string, formData: FormData) {
  await requireInternalSession();

  const dailyLimit = parseInt(String(formData.get("dailyLimit") ?? ""), 10);
  if (!Number.isFinite(dailyLimit) || dailyLimit < 1) {
    throw new Error("Informe um limite diário válido (1 ou mais).");
  }

  await prisma.hotLeadConfig.upsert({
    where: { clinicId },
    create: { clinicId, dailyLimit },
    update: { dailyLimit },
  });

  revalidatePath(`/crm/clinicas/${clinicId}/automacoes`);
}

export type ConnectionLinkChannel = "google-calendar" | "instagram";

// Link público de auto-conexão (ver src/app/conectar/[token]/page.tsx) —
// token de 24 bytes aleatórios (base64url), nunca o id real da clínica.
// Um por canal (WhatsApp fica de fora, já tem QR code próprio) — se já
// existir um link pendente pro mesmo canal/clínica, reaproveita em vez de
// gerar outro (evita links duplicados de cliques repetidos). Expira em 7
// dias ou no primeiro uso bem-sucedido (usedAt), o que vier primeiro.
//
// Sem redirect: chamada direto de um client component (ver
// ConnectionLinkButton) que copia a URL retornada pra área de
// transferência na hora, sem navegar/recarregar a página.
export async function createConnectionLink(
  clinicId: string,
  channel: ConnectionLinkChannel
): Promise<{ token: string; url: string }> {
  await requireInternalSession();

  const existing = await prisma.connectionLink.findFirst({
    where: { clinicId, channel, usedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
  });
  if (existing) {
    return { token: existing.token, url: `${process.env.APP_URL ?? ""}/conectar/${existing.token}` };
  }

  const token = crypto.randomBytes(24).toString("base64url");

  await prisma.connectionLink.create({
    data: { clinicId, channel, token, expiresAt: new Date(Date.now() + CONNECTION_LINK_TTL_MS) },
  });

  revalidatePath(`/crm/clinicas/${clinicId}/conexoes`);
  return { token, url: `${process.env.APP_URL ?? ""}/conectar/${token}` };
}

// Cancela um link recém-gerado antes de mandar pro cliente (ex: gerou por
// engano) — mesma marca de "usado" que o callback OAuth usa depois de uma
// conexão real, então o link para de funcionar imediatamente.
export async function cancelConnectionLink(clinicId: string, token: string): Promise<void> {
  await requireInternalSession();

  await prisma.connectionLink.updateMany({
    where: { token, clinicId },
    data: { usedAt: new Date() },
  });

  revalidatePath(`/crm/clinicas/${clinicId}/conexoes`);
}

// Versão combinada de createConnectionLink acima, pro onboarding de
// cliente real que nunca acessa o CRM: em vez de mandar links separados
// (um por canal), gera UM token de ConnectionBundle que abre numa página
// só com os três canais — Instagram, Google Calendar e WhatsApp (ver
// /conectar/[token]/page.tsx). Por baixo continua sendo dois
// ConnectionLink normais de sempre pros dois canais OAuth (mesmo
// público-start/callback, sem mudança nenhuma neles), só que amarrados ao
// bundle via bundleId — o bundle em si nunca participa do fluxo OAuth.
// WhatsApp NÃO ganha um ConnectionLink próprio aqui: ele pareia por QR
// code (Evolution API), sem OAuth/callback nenhum — a página pública lê o
// estado direto de bundle.clinicId (ver comentário grande lá).
export async function createConnectionBundle(clinicId: string): Promise<{ token: string; url: string }> {
  await requireInternalSession();

  const existing = await prisma.connectionBundle.findFirst({
    where: { clinicId, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
  });
  if (existing) {
    return { token: existing.token, url: `${process.env.APP_URL ?? ""}/conectar/${existing.token}` };
  }

  const expiresAt = new Date(Date.now() + CONNECTION_LINK_TTL_MS);
  const bundle = await prisma.connectionBundle.create({
    data: {
      clinicId,
      token: crypto.randomBytes(24).toString("base64url"),
      expiresAt,
      links: {
        create: [
          { clinicId, channel: "instagram", token: crypto.randomBytes(24).toString("base64url"), expiresAt },
          { clinicId, channel: "google-calendar", token: crypto.randomBytes(24).toString("base64url"), expiresAt },
        ],
      },
    },
  });

  revalidatePath(`/crm/clinicas/${clinicId}/conexoes`);
  return { token: bundle.token, url: `${process.env.APP_URL ?? ""}/conectar/${bundle.token}` };
}

// Mesmo espírito de cancelConnectionLink, mas apaga o bundle inteiro — o
// onDelete: Cascade do schema já derruba os dois ConnectionLink filhos
// junto, então nenhum dos dois continua utilizável depois disso.
export async function cancelConnectionBundle(clinicId: string, token: string): Promise<void> {
  await requireInternalSession();

  await prisma.connectionBundle.deleteMany({ where: { token, clinicId } });

  revalidatePath(`/crm/clinicas/${clinicId}/conexoes`);
}

// Link permanente de login automático do cliente no painel (ver
// ClientPanelLink no schema e /acesso/[token]/route.ts) — diferente de
// createConnectionLink/createConnectionBundle acima, não expira e não
// marca "usado" no primeiro clique: é pra ser salvo e reaberto pelo
// cliente indefinidamente, então reaproveita o token existente em vez de
// gerar um novo a cada clique em "Copiar link" (evita invalidar sem
// querer um link que o cliente já salvou, só porque alguém abriu o modal
// de novo).
export async function getOrCreateClientPanelLink(clinicId: string): Promise<{ token: string; url: string }> {
  await requireInternalSession();

  const existing = await prisma.clientPanelLink.findUnique({ where: { clinicId } });
  if (existing) {
    return { token: existing.token, url: `${process.env.APP_URL ?? ""}/acesso/${existing.token}` };
  }

  const token = crypto.randomBytes(24).toString("base64url");
  await prisma.clientPanelLink.create({ data: { clinicId, token } });

  revalidatePath(`/crm/clinicas/${clinicId}/painel`);
  revalidatePath("/crm/painel");
  return { token, url: `${process.env.APP_URL ?? ""}/acesso/${token}` };
}

// Revoga o acesso por link (apaga a linha) — depois disso, o token antigo
// devolve pra tela de login normal (ver /acesso/[token]/route.ts) em vez
// de autenticar. Pra gerar um link novo depois, é só usar
// getOrCreateClientPanelLink de novo (cria um token novo, já que este foi
// apagado) — não existe mais um "girar link" separado: link é só
// criar/cancelar, sem meio-termo, por pedido explícito (o e-mail+senha
// como alternativa foi removido de propósito, ver histórico do
// ClientAccessModal — é só isso: um link, ou nenhum).
export async function revokeClientPanelLink(clinicId: string): Promise<void> {
  await requireInternalSession();

  await prisma.clientPanelLink.deleteMany({ where: { clinicId } });

  revalidatePath(`/crm/clinicas/${clinicId}/painel`);
  revalidatePath("/crm/painel");
}

// Segundo link de acesso do cliente (ver ClientFilaLink no schema e
// /acesso-fila/[token]/route.ts) — INDEPENDENTE do ClientPanelLink acima
// (pedido explícito: dá acesso só à Fila de abordagem, nunca ao painel).
// Mesmo padrão exato de getOrCreateClientPanelLink (token reaproveitado
// se já existe, nunca "regenerar" — só criar/cancelar).
export async function getOrCreateClientFilaLink(clinicId: string): Promise<{ token: string; url: string }> {
  await requireInternalSession();

  const existing = await prisma.clientFilaLink.findUnique({ where: { clinicId } });
  if (existing) {
    return { token: existing.token, url: `${process.env.APP_URL ?? ""}/acesso-fila/${existing.token}` };
  }

  const token = crypto.randomBytes(24).toString("base64url");
  await prisma.clientFilaLink.create({ data: { clinicId, token } });

  revalidatePath(`/crm/clinicas/${clinicId}/painel`);
  revalidatePath("/crm/painel");
  return { token, url: `${process.env.APP_URL ?? ""}/acesso-fila/${token}` };
}

export async function revokeClientFilaLink(clinicId: string): Promise<void> {
  await requireInternalSession();

  await prisma.clientFilaLink.deleteMany({ where: { clinicId } });

  revalidatePath(`/crm/clinicas/${clinicId}/painel`);
  revalidatePath("/crm/painel");
}

// Mesmo padrão do ClientPanelLink acima, pra outra finalidade: link
// público de briefing de onboarding (ver BriefingLink no schema). Única
// diferença real — aqui a criação exige dois textos digitados pelo Mauro
// (nome do cliente e nome da clínica, exibidos no cabeçalho da página
// pública) em vez de nascer sem nenhum input, como o ClientPanelLink.
// Chamado de novo com o link já existente (ex: o formulário reaparecer
// por engano) simplesmente devolve o link atual, sem sobrescrever os
// nomes já salvos — só revokeBriefingLink + gerar de novo troca os nomes.
export async function getOrCreateBriefingLink(
  clinicId: string,
  clientDisplayName: string,
  clinicDisplayName: string
): Promise<{ token: string; url: string; clientDisplayName: string; clinicDisplayName: string }> {
  await requireInternalSession();

  const existing = await prisma.briefingLink.findUnique({ where: { clinicId } });
  if (existing) {
    return {
      token: existing.token,
      url: `${process.env.APP_URL ?? ""}/briefing/${existing.token}`,
      clientDisplayName: existing.clientDisplayName,
      clinicDisplayName: existing.clinicDisplayName,
    };
  }

  const trimmedClientName = clientDisplayName.trim();
  const trimmedClinicName = clinicDisplayName.trim();
  if (!trimmedClientName || !trimmedClinicName) {
    throw new Error("Informe o nome do cliente e o nome da clínica.");
  }

  const token = crypto.randomBytes(24).toString("base64url");
  await prisma.briefingLink.create({
    data: { clinicId, token, clientDisplayName: trimmedClientName, clinicDisplayName: trimmedClinicName },
  });

  revalidatePath(`/crm/clinicas/${clinicId}/briefing`);
  return {
    token,
    url: `${process.env.APP_URL ?? ""}/briefing/${token}`,
    clientDisplayName: trimmedClientName,
    clinicDisplayName: trimmedClinicName,
  };
}

// Apaga só o BriefingLink — as respostas já enviadas (Briefing, se
// existirem) continuam associadas à clínica, sem depender do link (ver
// comentário no schema). Gerar um link novo depois não recria/reseta as
// respostas anteriores, elas continuam visíveis na aba Briefing.
export async function revokeBriefingLink(clinicId: string): Promise<void> {
  await requireInternalSession();

  await prisma.briefingLink.deleteMany({ where: { clinicId } });

  revalidatePath(`/crm/clinicas/${clinicId}/briefing`);
}

// Pedido explícito: editar os dois nomes (cliente/clínica) exibidos no
// cabeçalho da página pública SEM revogar e gerar um link novo — antes
// disto, a única forma de corrigir um nome digitado errado era cancelar
// (apaga o token, o cliente perde o link que já pode ter guardado/aberto)
// e criar de novo. Só troca os dois campos de texto — token, createdAt e
// as respostas já enviadas (Briefing, se existirem) continuam intactos.
export async function updateBriefingLinkNames(
  clinicId: string,
  clientDisplayName: string,
  clinicDisplayName: string
): Promise<{ clientDisplayName: string; clinicDisplayName: string }> {
  await requireInternalSession();

  const trimmedClientName = clientDisplayName.trim();
  const trimmedClinicName = clinicDisplayName.trim();
  if (!trimmedClientName || !trimmedClinicName) {
    throw new Error("Informe o nome do cliente e o nome da clínica.");
  }

  await prisma.briefingLink.update({
    where: { clinicId },
    data: { clientDisplayName: trimmedClientName, clinicDisplayName: trimmedClinicName },
  });

  revalidatePath(`/crm/clinicas/${clinicId}/briefing`);
  return { clientDisplayName: trimmedClientName, clinicDisplayName: trimmedClinicName };
}

export async function setConversationStatus(
  conversationId: string,
  status: "IN_CONVERSATION" | "LOST" | "FOLLOW_UP"
) {
  await requireInternalSession();

  await prisma.$transaction([
    // Bug real encontrado: esta função (usada tanto por "Devolver para a
    // IA" quanto por "Marcar como perdido", em conversas/[id]/page.tsx) só
    // atualizava Conversation.status — nunca fechava um FollowUpLog em
    // andamento (respondedAt: null). Se um humano trocasse o status
    // manualmente enquanto um follow-up estava ativo (ex.: a conversa
    // caiu em FOLLOW_UP automaticamente, e alguém clicou "Marcar como
    // perdido" ou, num cenário de teste, voltou o status por fora), o log
    // ficava ÓRFÃO pra sempre: nada mais no sistema fecha um log só
    // porque o status mudou por fora, e processSilentConversations pula
    // silenciosamente qualquer conversa que já tenha um log aberto — a
    // conversa nunca mais recebe um follow-up novo, sem nenhum aviso em
    // lugar nenhum (nem no /crm/dispatch-status, que também trata "já tem
    // log aberto" como "nada a fazer aqui"). Mesmo padrão de "trava
    // invisível" já corrigido nesta sessão pro gatilho de silêncio em si
    // — só que na ponta manual. cancelPendingFollowUp (mesma função
    // usada pelo lead respondendo ou pela secretária desmarcando "não
    // compareceu") faria a mesma coisa, mas separada em duas chamadas —
    // inline aqui, na MESMA transação do update de status, pra nunca
    // deixar uma corrida com o worker (rodando bem nesse meio-tempo) ver
    // um estado inconsistente entre as duas escritas.
    prisma.followUpLog.updateMany({
      where: { conversationId, respondedAt: null },
      data: { respondedAt: new Date() },
    }),
    prisma.message.deleteMany({
      where: { conversationId, status: "PENDING", sender: "AI" },
    }),
    // Cancela o timer de 1h da sequência de confirmação de presença (ver
    // ATTENDANCE_AUTO_SEND_AFTER_MS, conversation-pipeline.ts) quando a
    // conversa é marcada como perdida — mesmo motivo do cancelamento em
    // escalateToHuman (NEEDS_HUMAN): sem isso, um agendamento de uma
    // conversa já perdida continuaria elegível pro job de timeout.
    ...(status === "LOST"
      ? [
          prisma.appointment.updateMany({
            where: { conversationId, status: { in: ["SCHEDULED", "CONFIRMED"] }, confirmationVideoSentAt: null },
            data: { attendancePromptSentAt: null },
          }),
        ]
      : []),
    prisma.conversation.update({
      where: { id: conversationId },
      data: {
        status,
        // Único ponto que leva status pra IN_CONVERSATION é o botão "Devolver
        // para a IA" (ver conversas/[id]/page.tsx) — marca aqui o instante
        // exato pra classifyConversation (conversation-pipeline.ts) parar de
        // reescalonar com base no motivo antigo, que continua no histórico
        // pra sempre mas já foi resolvido por um humano.
        ...(status === "IN_CONVERSATION" ? { needsHumanReason: null, humanReviewedAt: new Date() } : {}),
      },
    }),
  ]);

  const conversation = await prisma.conversation.findUniqueOrThrow({
    where: { id: conversationId },
  });
  revalidatePath(`/crm/conversas/${conversationId}`);
  revalidatePath(`/crm/clinicas/${conversation.clinicId}`);
}

// Chave de comparecimento — a única coisa que a secretária precisa fazer na
// plataforma no dia a dia — por isso fica exposta direto no Painel dela
// (ver NoShowButton), nunca atrás de configuração. Não é exposta na tela
// de conversa (uso do Mauro): comparecimento e remarcação são decisão da
// secretária com o próprio lead, nunca do Mauro. Reversível: clicar na
// opção já marcada desmarca; clicar na outra troca direto.
export async function setAppointmentAttendanceAction(
  appointmentId: string,
  status: "COMPLETED" | "NO_SHOW"
) {
  await requireInternalSession();
  const appt = await setAppointmentAttendance(appointmentId, status);
  if (appt) {
    revalidatePath(`/crm/clinicas/${appt.clinicId}`);
    if (appt.conversationId) revalidatePath(`/crm/conversas/${appt.conversationId}`);
  }
}

// Mesmo toggle que o cliente tem em /dashboard (ver
// toggleReactivationCardSentClientAction, dashboard/actions.ts), exposto
// pra sessão INTERNAL_ADMIN/STAFF — sem a validação de clinicId daquela
// versão: um admin/staff interno pode marcar o card de QUALQUER clínica
// (pedido explícito), igual já vale pra setAppointmentAttendanceAction
// acima.
export async function toggleReactivationCardSentAction(appointmentId: string, thresholdDays: number) {
  await requireInternalSession();
  const result = await toggleReactivationCardSent(appointmentId, thresholdDays);
  if (result) revalidatePath(`/crm/clinicas/${result.clinicId}`);
}

// Mesmo envio de verdade que o cliente tem em /dashboard (ver
// sendReactivationWhatsAppMessageClientAction, dashboard/actions.ts),
// exposto pra sessão INTERNAL_ADMIN/STAFF — sem a validação de clinicId
// daquela versão (admin/staff interno pode mandar pelo card de QUALQUER
// clínica, mesmo padrão de toggleReactivationCardSentAction acima).
export async function sendReactivationWhatsAppMessageAction(
  appointmentId: string,
  thresholdDays: number
): Promise<SendReactivationWhatsAppResult> {
  await requireInternalSession();
  const result = await sendReactivationWhatsAppMessage(appointmentId, thresholdDays);
  if (result.clinicId) revalidatePath(`/crm/clinicas/${result.clinicId}`);
  return result;
}

// Card "Faltou" (ver PanelCardBadge.tsx/ReactivationRail.tsx e
// no-show-cards.ts) — mesmo padrão exato dos dois acima, exposto pra
// sessão INTERNAL_ADMIN/STAFF.
export async function toggleNoShowCardSentAction(appointmentId: string, step: number) {
  await requireInternalSession();
  const result = await toggleNoShowCardSent(appointmentId, step);
  if (result) revalidatePath(`/crm/clinicas/${result.clinicId}`);
}

export async function sendNoShowCardWhatsAppMessageAction(
  appointmentId: string,
  step: number
): Promise<SendReactivationWhatsAppResult> {
  await requireInternalSession();
  const result = await sendNoShowCardWhatsAppMessage(appointmentId, step);
  if (result.clinicId) revalidatePath(`/crm/clinicas/${result.clinicId}`);
  return result;
}

// Card "Quente" (ver hot-lead-cards.ts) — nunca envia de verdade pelo
// VEXO (só copiar + abrir o Instagram, igual Reativação por Instagram),
// então só precisa de UMA action (toggle), sem equivalente ao
// sendReactivationWhatsAppMessageAction acima.
export async function toggleHotLeadCardSentAction(conversationId: string, step: number): Promise<ToggleHotLeadCardSentResult> {
  await requireInternalSession();
  const result = await toggleHotLeadCardSent(conversationId, step);
  if (result.clinicId) revalidatePath(`/crm/clinicas/${result.clinicId}`);
  return result;
}

// Card "Não agendou" (ver never-scheduled-cards.ts) — mesmo padrão exato
// de toggleHotLeadCardSentAction acima, só uma action (toggle), nunca
// envia de verdade pelo VEXO.
export async function toggleNeverScheduledCardSentAction(conversationId: string, step: number) {
  await requireInternalSession();
  const result = await toggleNeverScheduledCardSent(conversationId, step);
  if (result?.clinicId) revalidatePath(`/crm/clinicas/${result.clinicId}`);
  return result;
}

export async function logApproach(clinicId: string, formData: FormData) {
  await requireInternalSession();

  const count = parseInt(String(formData.get("count") ?? "0"), 10);
  if (!count || count <= 0) throw new Error("Informe um número de abordagens maior que zero.");

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  await prisma.approachLog.create({
    data: { clinicId, loggedDate: today, count },
  });

  revalidatePath(`/crm/clinicas/${clinicId}`);
}

// Desconecta o Google Calendar da clínica — revoga o acesso OAuth e volta
// o card de Conexões pra "Não conectado". Caso de uso real: clínica em
// teste (Plano Piloto 21D) desiste antes de terminar; não dá pra depender
// de esperar o token expirar sozinho.
export async function disconnectGoogleCalendarAction(clinicId: string) {
  await requireInternalSession();
  await disconnectGoogleCalendar(clinicId);
  revalidatePath(`/crm/clinicas/${clinicId}/conexoes`);
  revalidatePath(`/crm/clinicas/${clinicId}`);
  revalidatePath("/crm/painel");
}

// Mesmo espírito do disconnect do Google Calendar acima — clínica em teste
// desiste, preciso poder soltar o Instagram na hora sem esperar prazo
// nenhum.
export async function disconnectInstagramAction(clinicId: string) {
  await requireInternalSession();
  await disconnectInstagram(clinicId);
  revalidatePath(`/crm/clinicas/${clinicId}/conexoes`);
  revalidatePath(`/crm/clinicas/${clinicId}`);
  revalidatePath("/crm/painel");
}

export async function renameWhatsappInstanceAction(clinicId: string, formData: FormData) {
  await requireInternalSession();
  const instanceName = String(formData.get("instanceName") ?? "");
  await renameWhatsappInstance(clinicId, instanceName);
  revalidatePath(`/crm/clinicas/${clinicId}/whatsapp`);
}

export async function resetWhatsappInstanceNameAction(clinicId: string) {
  await requireInternalSession();
  await resetWhatsappInstanceName(clinicId);
  revalidatePath(`/crm/clinicas/${clinicId}/whatsapp`);
}

export async function disconnectWhatsappAction(clinicId: string) {
  await requireInternalSession();
  await disconnectWhatsapp(clinicId);
  revalidatePath(`/crm/clinicas/${clinicId}/whatsapp`);
  // Usada também pelo botão "Desconectar" do card de WhatsApp em Conexões
  // (ver conexoes/page.tsx) — mesmo padrão de revalidação do Instagram/
  // Google Calendar, que já revalidam essa rota.
  revalidatePath(`/crm/clinicas/${clinicId}/conexoes`);
  revalidatePath(`/crm/clinicas/${clinicId}`);
  revalidatePath("/crm");
}

// "Reiniciar pareamento" (status "connecting" — ver
// whatsappResetActionLabel/shouldShowWhatsappResetAction,
// whatsapp-connection.ts) — APAGA a instância (resetWhatsappPairing, que
// nunca recria sozinha: a próxima carga da tela de conexão já faz isso).
// Nunca roda sozinho, só no clique explícito deste botão.
export async function resetWhatsappPairingAction(clinicId: string) {
  await requireInternalSession();
  await resetWhatsappPairing(clinicId);
  revalidatePath(`/crm/clinicas/${clinicId}/whatsapp`);
  revalidatePath(`/crm/clinicas/${clinicId}`);
  revalidatePath("/crm");
}

// Poll leve do card de conexão (ver WhatsappConnectionPanel.tsx) — chamada
// a cada ~3s, só enquanto o status não é "open". Só consulta
// /instance/connectionState (via refreshWhatsappStatus, que também já
// grava Clinic.whatsappStatus) — NUNCA cria instância nem pede QR novo
// (create/connect ficam só em ensureWhatsappQrForClinic, acionada pelo
// link "Atualizar / verificar conexão"), pra nunca trocar o QR embaixo de
// quem está escaneando. Sem revalidatePath de propósito: é só leitura
// repetida, não uma mutação que precise invalidar cache de rota.
export async function checkWhatsappConnectionStateAction(clinicId: string): Promise<WhatsappConnectionState> {
  await requireInternalSession();
  return refreshWhatsappStatus(clinicId);
}

// Fotos de resultado (antes/depois) usadas pela IA via send_result_photo
// (ver src/lib/anthropic.ts e conversation-pipeline.ts) — mesma
// infraestrutura de upload do vídeo de confirmação, subdir própria.
export async function addResultPhoto(clinicId: string, formData: FormData) {
  await requireInternalSession();

  const category = String(formData.get("category") ?? "").trim();
  if (!category) throw new Error("Categoria é obrigatória.");

  const file = formData.get("photoFile");
  if (!(file instanceof File) || file.size === 0) {
    throw new Error("Selecione uma foto.");
  }

  // Opcional de propósito (ver comentário em ResultPhoto.caption, schema)
  // — sem legenda, a foto continua saindo sozinha, exatamente como sempre
  // funcionou.
  const caption = String(formData.get("caption") ?? "").trim() || null;

  // Gênero da pessoa na foto — opcional, mas sem ele a foto NUNCA é
  // enviada (ver comentário em ResultPhoto.gender, schema, e sendResultPhoto
  // em conversation-pipeline.ts).
  const genderRaw = String(formData.get("gender") ?? "");
  const gender = genderRaw === "MALE" || genderRaw === "FEMALE" ? genderRaw : null;

  const imageUrl = await saveUploadedAttachment(file, "result-photos");

  await prisma.resultPhoto.create({
    data: { clinicId, category, imageUrl, caption, gender },
  });

  // A tela de fotos de resultado vive dentro de Agente de IA (não existe
  // rota própria "/fotos") — revalidar o path certo é o que faz a foto
  // nova (e a legenda) aparecer na tela sem precisar de um refresh manual.
  revalidatePath(`/crm/clinicas/${clinicId}/agente-ia`);
}

// Formulário separado de addResultPhoto — editar só a legenda de uma foto
// já cadastrada (a foto e a categoria continuam trocáveis só via
// remover + adicionar de novo). Existe principalmente pra dar como
// preencher a legenda de fotos que já foram cadastradas antes desse campo
// existir, sem precisar reenviar a imagem.
export async function updateResultPhotoCaption(clinicId: string, photoId: string, formData: FormData) {
  await requireInternalSession();

  const photo = await prisma.resultPhoto.findUnique({ where: { id: photoId } });
  if (!photo || photo.clinicId !== clinicId) return;

  const caption = String(formData.get("caption") ?? "").trim() || null;

  const genderRaw = String(formData.get("gender") ?? "");
  const gender = genderRaw === "MALE" || genderRaw === "FEMALE" ? genderRaw : null;

  await prisma.resultPhoto.update({ where: { id: photoId }, data: { caption, gender } });

  revalidatePath(`/crm/clinicas/${clinicId}/agente-ia`);
}

export async function deleteResultPhoto(clinicId: string, photoId: string) {
  await requireInternalSession();

  const photo = await prisma.resultPhoto.findUnique({ where: { id: photoId } });
  if (!photo || photo.clinicId !== clinicId) return;

  await prisma.resultPhoto.delete({ where: { id: photoId } });
  await deleteUploadedAttachment(photo.imageUrl);

  revalidatePath(`/crm/clinicas/${clinicId}/agente-ia`);
}

// Pedido explícito: enviar foto de resultado só pro mesmo gênero do lead
// (ver ResultPhoto.gender/Lead.gender, schema, e sendResultPhoto em
// conversation-pipeline.ts) — NUNCA inferido automaticamente (nem pelo
// nome), só esta tela permite cadastrar. "" (select vazio) volta a null —
// desfazer um cadastro errado sem precisar de outra ação.
export async function setLeadGender(conversationId: string, leadId: string, formData: FormData) {
  await requireInternalSession();

  const genderRaw = String(formData.get("gender") ?? "");
  const gender = genderRaw === "MALE" || genderRaw === "FEMALE" ? genderRaw : null;

  await prisma.lead.update({ where: { id: leadId }, data: { gender } });

  revalidatePath(`/crm/conversas/${conversationId}`);
}

export async function sendHumanReply(conversationId: string, formData: FormData) {
  await requireInternalSession();

  const content = String(formData.get("content") ?? "").trim();
  if (!content) return;

  await prisma.message.create({
    data: {
      conversationId,
      direction: "OUTBOUND",
      sender: "HUMAN",
      content,
      status: "PENDING",
      scheduledFor: new Date(),
    },
  });

  revalidatePath(`/crm/conversas/${conversationId}`);
}

// ---------------------------------------------------------------------------
// WhatsApp oficial (Cloud API via Embedded Signup) — ver src/lib/whatsapp-cloud.ts
// ---------------------------------------------------------------------------

export type WhatsappCloudActionResult = { ok: true; message?: string } | { ok: false; error: string };

function whatsappCloudErrorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function revalidateWhatsappCloudPaths(clinicId: string) {
  revalidatePath(`/crm/clinicas/${clinicId}/whatsapp-oficial`);
  revalidatePath(`/crm/clinicas/${clinicId}/conexoes`);
}

// Chamada pelo botão da janela da Meta (EmbeddedSignupButton) assim que o
// cliente termina o fluxo — recebe o código + IDs que a janela devolveu.
export async function connectWhatsappCloudAction(
  clinicId: string,
  input: EmbeddedSignupResult
): Promise<WhatsappCloudActionResult> {
  await requireInternalSession();
  try {
    await connectWhatsappCloudAccount(clinicId, input);
    revalidateWhatsappCloudPaths(clinicId);
    return { ok: true };
  } catch (err) {
    // Resposta completa da Meta (sem secret nenhum — o erro da Graph API
    // nunca inclui isso, só message/code/error_subcode/fbtrace_id) junto do
    // log, pra nunca precisar reproduzir o erro de novo só pra ver o corpo
    // cru (ex.: código 100/subcódigo 36008 do Embedded Signup, sem causa
    // documentada — fbtrace_id é o que o Suporte da Meta pede nesse caso).
    console.error(
      "[vexo:whatsapp-cloud] Falha ao conectar:",
      err,
      err instanceof WhatsappCloudApiError ? `\nResposta completa da Meta: ${err.rawBody}` : ""
    );
    return { ok: false, error: whatsappCloudErrorText(err) };
  }
}

// "Conexão manual (teste)" — só admin, pra gravar o vídeo de revisão da
// Meta com o número de teste (ver connectWhatsappCloudAccountManually).
export async function connectWhatsappCloudManualAction(
  clinicId: string,
  _prev: WhatsappCloudActionResult | null,
  formData: FormData
): Promise<WhatsappCloudActionResult> {
  const session = await requireInternalSession();
  if (session.user.role !== "INTERNAL_ADMIN") {
    return { ok: false, error: "Só administradores podem usar a conexão manual de teste." };
  }
  try {
    const account = await connectWhatsappCloudAccountManually(clinicId, {
      wabaId: String(formData.get("wabaId") ?? ""),
      phoneNumberId: String(formData.get("phoneNumberId") ?? ""),
      accessToken: String(formData.get("accessToken") ?? ""),
    });
    revalidateWhatsappCloudPaths(clinicId);
    const summary = `Conectado: ${account.displayPhoneNumber ?? account.phoneNumberId}${
      account.qualityRating ? ` · qualidade ${account.qualityRating}` : ""
    }`;
    return { ok: true, message: account.setupError ? `${summary} (com avisos — veja o status abaixo)` : summary };
  } catch (err) {
    console.error("[vexo:whatsapp-cloud] Falha na conexão manual (teste):", err);
    return { ok: false, error: whatsappCloudErrorText(err) };
  }
}

export async function disconnectWhatsappCloudAction(clinicId: string) {
  await requireInternalSession();
  await disconnectWhatsappCloudAccount(clinicId);
  revalidateWhatsappCloudPaths(clinicId);
}

export async function sendWhatsappCloudTestAction(
  clinicId: string,
  _prev: WhatsappCloudActionResult | null,
  formData: FormData
): Promise<WhatsappCloudActionResult> {
  await requireInternalSession();
  const to = String(formData.get("to") ?? "");
  const kind = formData.get("kind") === "template" ? "template" : "text";
  try {
    await sendWhatsappCloudTestMessage(
      clinicId,
      to,
      kind === "text"
        ? { kind: "text", text: String(formData.get("text") ?? "") }
        : {
            kind: "template",
            templateName: String(formData.get("templateName") ?? "").trim(),
            languageCode: String(formData.get("languageCode") ?? "pt_BR").trim() || "pt_BR",
          }
    );
    revalidateWhatsappCloudPaths(clinicId);
    return { ok: true, message: "Mensagem enviada pela API oficial." };
  } catch (err) {
    revalidateWhatsappCloudPaths(clinicId);
    return { ok: false, error: whatsappCloudErrorText(err) };
  }
}
