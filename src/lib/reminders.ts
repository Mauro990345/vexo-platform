import { prisma } from "@/lib/prisma";
import { formatReminderMessage, applyReminderTemplate } from "@/lib/whatsapp";
import { sendInstagramMessage, ensureLeadFirstNameFromInstagram } from "@/lib/instagram";
import { normalizeFirstNameForTemplate } from "@/lib/message-template";
import { startOfBrazilDay } from "@/lib/timezone";
import {
  encodeCloudTemplateMessage,
  formatAppointmentDateParts,
  formatReminderWhen,
  renderCloudTemplate,
  type CloudTemplateMessage,
} from "@/lib/whatsapp-cloud-templates";

// Pedido explícito: nenhum lembrete pode chegar de madrugada — se o horário
// calculado (scheduledAt - hoursBefore) cair antes deste horário em
// Brasília, o envio é empurrado pra este horário no mesmo dia. Valores
// fáceis de mudar, de propósito (ver pedido original).
const MIN_SEND_HOUR_BRAZIL = 7;
const HOUR_MS = 60 * 60 * 1000;
const REMINDER_HOURS_BEFORE = [12, 3];
const MIN_HOURS_AFTER_BOOKING = 6;
// Depois de empurrar pro horário mínimo acima, se sobrar menos do que isto
// até a avaliação, o lembrete não sai (empurrar mais ainda deixaria o aviso
// tarde demais pra servir de lembrete).
const MIN_HOURS_BEFORE_APPOINTMENT_AFTER_ADJUSTMENT = 2;

// Empurra triggerAt pras MIN_SEND_HOUR_BRAZIL (Brasília) do mesmo dia,
// quando ele cair antes disso — senão devolve o próprio triggerAt sem
// alteração.
function applyMinimumSendHour(triggerAt: Date): Date {
  const minSendTime = new Date(startOfBrazilDay(triggerAt).getTime() + MIN_SEND_HOUR_BRAZIL * 60 * 60 * 1000);
  return triggerAt < minSendTime ? minSendTime : triggerAt;
}

// Lembretes de agendamento — fixos em 12h e 3h antes, para todas as contas
// (ReminderConfig só guarda os textos personalizados do Instagram). SEMPRE por Instagram (mesmo canal da conversa)
// — regra de produto: o WhatsApp da clínica serve só pra confirmação de
// agendamento (ver maybeSendWhatsappConfirmation, conversation-pipeline.ts),
// nunca pra lembrete. Sem Instagram conectado, pula o lembrete neste ciclo
// (sem gravar ReminderLog) — o próximo ciclo tenta de novo, nunca descarta.
//
// RELIGADO (decisão de produto — a desativação de ReminderConfig.hoursBefore
// um pouco antes disto tinha sido por entendimento errado de que o campo na
// tela de Automações nunca era usado; os lembretes voltam). `const` boolean,
// não variável de ambiente, de propósito: desligar de novo é só virar isto
// pra `false`, sem precisar de deploy de infra nem remover nada do resto
// da função — mesmo padrão já usado por WEEKLY_SUMMARY_WHATSAPP_ENABLED em
// weekly-summary.ts.
const REMINDERS_ENABLED = true;

export async function processReminders(): Promise<{ sent: number }> {
  if (!REMINDERS_ENABLED) return { sent: 0 };

  const now = new Date();
  const horizon = new Date(now.getTime() + 48 * 60 * 60 * 1000); // maior janela configurável (48h)

  const appointments = await prisma.appointment.findMany({
    where: {
      status: { in: ["SCHEDULED", "CONFIRMED"] },
      scheduledAt: { gt: now, lt: horizon },
      // Sem Lead vinculado = importado do Google Calendar sem conversa no
      // Instagram (paciente conhecido, agendado manualmente) — não existe
      // canal (WhatsApp/Instagram) pra mandar lembrete, a clínica lembra
      // esse paciente por fora do VEXO.
      leadId: { not: null },
    },
    include: {
      lead: true,
      clinic: { include: { reminderConfig: true, instagramAccount: true, whatsappCloudAccount: { select: { id: true } } } },
      reminderLogs: true,
    },
  });

  let sent = 0;

  for (const appt of appointments) {
    if (!appt.lead) continue; // defesa a mais — já filtrado no where acima
    // Instante em que o horário foi marcado ou remarcado; agendamentos antigos
    // sem scheduleConfirmedAt caem pra createdAt.
    const confirmedAt = appt.scheduleConfirmedAt ?? appt.createdAt;

    // Resolvido no máximo UMA VEZ por agendamento (não por lembrete — 1º e
    // 2º lembrete são do MESMO agendamento, mesmo nome, mesma data),
    // preguiçosamente (só quando um lembrete realmente vai ser enviado
    // neste ciclo) pra não gastar uma chamada à API do Instagram à toa pra
    // todo agendamento dentro da janela de 48h, a cada ciclo do worker.
    // undefined = ainda não tentado; null = tentado e desconhecido.
    let primeiroNome: string | null | undefined;

    for (const [index, hoursBefore] of REMINDER_HOURS_BEFORE.entries()) {
      // Nunca de madrugada: se o horário calculado cair antes das 7h de
      // Brasília, empurra pras 7h do mesmo dia. Se depois disso sobrar
      // menos do que o mínimo até a consulta, não envia de jeito nenhum.
      const sendAt = applyMinimumSendHour(new Date(appt.scheduledAt.getTime() - hoursBefore * HOUR_MS));
      if (appt.scheduledAt.getTime() - sendAt.getTime() < MIN_HOURS_BEFORE_APPOINTMENT_AFTER_ADJUSTMENT * HOUR_MS) continue;
      // Lembrete logo depois de marcar deixa óbvio que é automático.
      if (sendAt.getTime() - confirmedAt.getTime() < MIN_HOURS_AFTER_BOOKING * HOUR_MS) continue;

      if (now < sendAt) continue; // ainda não chegou a hora deste lembrete
      if (now >= appt.scheduledAt) continue; // já passou do horário do agendamento

      // Compara "longo x curto", não o número exato: log antigo de 24h conta como o de 12h.
      const alreadySent = appt.reminderLogs.some((r) => r.hoursBefore > 3 === hoursBefore > 3);
      if (alreadySent) continue;

      // Conta com WhatsApp oficial e lead com telefone: lembrete SÓ pelo oficial
      // (modelo fixo, sem os textos personalizados de Automações), pela fila —
      // falha fica "não enviou" no Status, sem repetir (ReminderLog gravado junto).
      if (appt.clinic.whatsappCloudAccount && appt.lead.phone) {
        const conversation = await prisma.conversation.findFirst({ where: { leadId: appt.lead.id }, orderBy: { createdAt: "desc" } });
        if (conversation) {
          // "Daqui a pouco... hoje" só pro lembrete curto que sai no próprio dia.
          const isShort = hoursBefore === 3 && startOfBrazilDay(appt.scheduledAt).getTime() === startOfBrazilDay(now).getTime();
          const reminder: CloudTemplateMessage = {
            name: isShort ? "vexo_lembrete_3h_v2" : "vexo_lembrete_12h_v2",
            params: {
              nome: normalizeFirstNameForTemplate(appt.lead.name) ?? "tudo bem",
              clinica: appt.clinic.name,
              quando: formatReminderWhen(appt.scheduledAt, now),
              hora: formatAppointmentDateParts(appt.scheduledAt).hora,
              endereco: appt.clinic.address ?? "",
            },
          };
          try {
            await prisma.$transaction([
              prisma.reminderLog.create({ data: { appointmentId: appt.id, hoursBefore, channel: "whatsapp-oficial" } }),
              prisma.message.create({
                data: {
                  conversationId: conversation.id,
                  direction: "OUTBOUND",
                  sender: "AI",
                  channel: "WHATSAPP",
                  content: renderCloudTemplate(reminder),
                  whatsappTemplate: encodeCloudTemplateMessage(reminder),
                  status: "PENDING",
                  scheduledFor: now,
                },
              }),
            ]);
            sent++;
          } catch (err) {
            console.error(`[vexo] Falha ao enfileirar lembrete pelo WhatsApp oficial (appointment=${appt.id}, hoursBefore=${hoursBefore}):`, err);
          }
          continue;
        }
      }
      if (!appt.clinic.instagramAccount) continue;

      // Bug real corrigido: {{primeiro_nome}} no texto customizado saía
      // literal quando o lead não tinha nome salvo — hoje busca o nome do
      // perfil do Instagram (cacheando em Lead.name, tenta uma vez só, ver
      // ensureLeadFirstNameFromInstagram em instagram.ts) antes de montar
      // o texto, em vez de confiar só no que já estava salvo.
      if (primeiroNome === undefined) {
        const rawName = await ensureLeadFirstNameFromInstagram(appt.lead, appt.clinic.instagramAccount.accessTokenEnc);
        primeiroNome = normalizeFirstNameForTemplate(rawName);
      }

      // index 0 = 1º lembrete, 1 = 2º — cada um pode ter um texto próprio
      // (ReminderConfig.firstMessageTemplate/secondMessageTemplate,
      // editável em Automações). Sem personalização, cai no texto fixo
      // padrão (formatReminderMessage).
      const customTemplate =
        index === 0 ? appt.clinic.reminderConfig?.firstMessageTemplate : appt.clinic.reminderConfig?.secondMessageTemplate;
      const text = customTemplate
        ? applyReminderTemplate(customTemplate, { leadFirstName: primeiroNome ?? "", scheduledAt: appt.scheduledAt })
        : formatReminderMessage({ leadFirstName: primeiroNome ?? "tudo bem", hoursBefore, scheduledAt: appt.scheduledAt });

      try {
        const { messageId } = await sendInstagramMessage({
          accessTokenEnc: appt.clinic.instagramAccount.accessTokenEnc,
          igUserId: appt.clinic.instagramAccount.igUserId,
          recipientIgScopedId: appt.lead.igScopedId,
          text,
        });

        await prisma.reminderLog.create({
          data: { appointmentId: appt.id, hoursBefore, channel: "instagram" },
        });

        // Grava também em Message (pedido explícito: a IA precisa ver o
        // lembrete no histórico da conversa, não só no ReminderLog interno).
        // sender "AI" (nunca "SYSTEM") porque toChatHistory/chat-history.ts
        // exclui SYSTEM do contexto passado à IA de propósito — mesma
        // convenção do passo automático do Follow-up (follow-up.ts).
        // Best-effort e isolado: se a conversa ainda não existir pra este
        // lead (nunca respondeu no Instagram), não cria Conversation aqui —
        // só anexa se já houver uma, pra não inflar o banco com conversas
        // de quem nunca respondeu.
        const conversation = await prisma.conversation.findFirst({
          where: { leadId: appt.lead.id },
          orderBy: { createdAt: "desc" },
        });
        if (conversation) {
          // try/catch próprio: o backfill do histórico do Instagram (roda a
          // cada mensagem do lead) pode já ter gravado este lembrete com o
          // mesmo igMessageId (único). Nesse caso a IA já vê o lembrete, e
          // o erro de duplicado não pode contar como falha de envio.
          try {
            await prisma.message.create({
              data: {
                conversationId: conversation.id,
                direction: "OUTBOUND",
                sender: "AI",
                channel: "INSTAGRAM",
                content: text,
                igMessageId: messageId,
                status: "SENT",
                sentAt: now,
              },
            });
          } catch (err) {
            console.warn(`[vexo] Lembrete enviado, mas não gravou Message (provável cópia já criada pelo backfill, appointment=${appt.id}):`, err);
          }
        }
        sent++;
      } catch (err) {
        console.error(`[vexo] Falha ao enviar lembrete (appointment=${appt.id}, hoursBefore=${hoursBefore}):`, err);
      }
    }
  }

  return { sent };
}
