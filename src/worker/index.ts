import cron from "node-cron";
import { dispatchDueMessages } from "@/lib/dispatch";
import { processReminders } from "@/lib/reminders";
import { processFollowUps } from "@/lib/follow-up";
import { sendWeeklySummaries } from "@/lib/weekly-summary";
import { processClinicReports } from "@/lib/clinic-reports";
import { syncAllGoogleCalendars } from "@/lib/google-calendar-sync";
import { backfillLeadInstagramUsernames } from "@/lib/lead-username-backfill";
import { refreshLeadProfilePictures } from "@/lib/lead-profile-picture-backfill";
import { refreshClinicProfilePictures } from "@/lib/clinic-profile-picture-backfill";
import { processAttendanceConfirmationTimeouts, processSellerTransferTimeouts } from "@/lib/conversation-pipeline";
import { refreshAllInstagramTokens } from "@/lib/instagram-token-refresh";
import { submitPendingWhatsappCloudTemplates } from "@/lib/whatsapp-cloud-templates";

// Worker de background do VEXO — processo separado (serviço próprio no
// Railway) que compartilha o mesmo banco Postgres da aplicação web.
// Responsável por: despachar mensagens agendadas (timing adaptativo),
// lembretes de agendamento, detecção de follow-up, resumo semanal,
// Relatório de resultados quinzenal/mensal e sincronização de leitura do
// Google Calendar.

const TIMEZONE = "America/Sao_Paulo";

const DISPATCH_INTERVAL_MS = 15 * 1000;
const REMINDERS_INTERVAL_MS = 10 * 60 * 1000;
const FOLLOW_UPS_INTERVAL_MS = 30 * 60 * 1000;
const WEEKLY_SUMMARY_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
const GOOGLE_CALENDAR_SYNC_INTERVAL_MS = 5 * 60 * 1000;
const USERNAME_BACKFILL_INTERVAL_MS = 10 * 60 * 1000;
const PROFILE_PICTURE_BACKFILL_INTERVAL_MS = 10 * 60 * 1000;
const CLINIC_PROFILE_PICTURE_BACKFILL_INTERVAL_MS = 10 * 60 * 1000;
const ATTENDANCE_CONFIRMATION_TIMEOUT_INTERVAL_MS = 3 * 60 * 1000;
const SELLER_TRANSFER_TIMEOUT_INTERVAL_MS = 30 * 60 * 1000;
const CLINIC_REPORTS_INTERVAL_MS = 15 * 60 * 1000;
const INSTAGRAM_TOKEN_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;
const WHATSAPP_CLOUD_TEMPLATES_INTERVAL_MS = 60 * 1000;

// Alarme de atraso cumulativo — ver diagnóstico de capacidade (avaliação de
// escala pra 100 clínicas): node-cron não tem proteção nenhuma contra
// sobreposição (não existe opção "noOverlap" nesta versão), então um ciclo
// que demora mais que o próprio intervalo do cron empilha por cima do
// próximo — já causou um bug real de mensagem duplicada (ver comentário
// grande no topo de dispatch.ts), corrigido lá com um claim atômico, mas
// sem NENHUM log até agora avisando quando isso está acontecendo em
// qualquer um dos 6 jobs — só era percebido de fora pelo efeito colateral
// (atraso sentido pelo cliente), nunca direto no log do Railway. Compara a
// duração REAL do ciclo (medida aqui, com Date.now() antes/depois — não
// estimada) contra o intervalo do próprio cron.
function warnIfSlow(name: string, durationMs: number, expectedIntervalMs: number): void {
  if (durationMs > expectedIntervalMs) {
    console.warn(
      `[vexo:worker] ${name} levou ${durationMs}ms — mais que o intervalo esperado entre ciclos ` +
        `(${expectedIntervalMs}ms). Risco de ciclos sobrepostos/atraso cumulativo — considere reduzir o ` +
        `lote (take) deste job ou investigar lentidão numa chamada externa (Meta/Google/OpenRouter).`
    );
  }
}

function runSafely(name: string, fn: () => Promise<unknown>, expectedIntervalMs: number) {
  const startedAt = Date.now();
  fn()
    .then((result) => {
      if (result && typeof result === "object") {
        console.log(`[vexo:worker] ${name} ->`, JSON.stringify(result));
      }
      warnIfSlow(name, Date.now() - startedAt, expectedIntervalMs);
    })
    .catch((err) => {
      console.error(`[vexo:worker] Erro em ${name}:`, err);
      warnIfSlow(name, Date.now() - startedAt, expectedIntervalMs);
    });
}

// Fingerprint de deploy no boot — mesmos campos do diagnóstico já usado em
// /crm/dispatch-status (RAILWAY_GIT_COMMIT_SHA etc.), mas aqui pro serviço
// WORKER especificamente. Faltava: depois de duas correções seguidas
// (PR #56, #57) pro lookup de foto de perfil continuarem dando o MESMO
// erro, com o código das duas chamadas (username, que funciona, e foto de
// perfil, que falha) comprovadamente idêntico byte a byte na URL montada —
// a hipótese mais forte que sobra é o worker ainda estar rodando um
// container com um deploy anterior a essas correções (web e worker são
// serviços SEPARADOS no Railway, cada um com seu próprio ciclo de deploy;
// já vimos esse exato tipo de confusão antes, ver histórico do próprio
// /crm/dispatch-status). Sem esse log, não tinha como confirmar isso a
// partir daqui — só "reiniciado às X" no dashboard, sem dizer QUAL commit.
console.log(
  `[vexo:worker] iniciado — commit=${process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? "?"} ` +
    `service=${process.env.RAILWAY_SERVICE_NAME ?? "?"} ` +
    `environment=${process.env.RAILWAY_ENVIRONMENT_NAME ?? "?"} ` +
    `deploymentId=${process.env.RAILWAY_DEPLOYMENT_ID ?? "?"}`
);

// Despacho de mensagens pendentes — a cada 15s, é o que dá a sensação de
// "timing adaptativo" real (delay curto para a primeira resposta, depois
// espelhando o tempo do lead).
cron.schedule("*/15 * * * * *", () => runSafely("dispatchDueMessages", dispatchDueMessages, DISPATCH_INTERVAL_MS));

// Lembretes de agendamento — checagem a cada 10 minutos é suficiente dado
// que os gatilhos são em horas (24h/3h por padrão).
cron.schedule("*/10 * * * *", () => runSafely("processReminders", processReminders, REMINDERS_INTERVAL_MS));

// Follow-up (conversa silenciosa / não comparecimento) — a cada 30 minutos.
cron.schedule("*/30 * * * *", () => runSafely("processFollowUps", processFollowUps, FOLLOW_UPS_INTERVAL_MS));

// Resumo semanal — toda sexta-feira às 09h (horário da clínica).
cron.schedule(
  "0 9 * * 5",
  () => runSafely("sendWeeklySummaries", sendWeeklySummaries, WEEKLY_SUMMARY_INTERVAL_MS),
  { timezone: TIMEZONE }
);

// Sincronização de leitura do Google Calendar (eventos criados/editados/
// cancelados direto no calendário da clínica, fora do VEXO) — polling com
// syncToken incremental a cada 5 minutos, suficiente pro caso de uso (não
// é tempo real crítico) e bem mais simples que webhook (ver
// src/lib/google-calendar-sync.ts).
cron.schedule("*/5 * * * *", () => runSafely("syncGoogleCalendars", syncAllGoogleCalendars, GOOGLE_CALENDAR_SYNC_INTERVAL_MS));

// Timeout de 1h da sequência de confirmação de presença (vídeo+cafezinho)
// — dispara sozinho quando o lead não responde à pergunta "posso contar
// com sua presença?" (ver ATTENDANCE_AUTO_SEND_AFTER_MS,
// conversation-pipeline.ts). A cada 3 minutos: bem mais preciso que o
// ciclo de follow-up (30min, erro grande demais sobre um alvo de 1h),
// sem precisar da precisão de 15s do despacho de mensagens (não é uma
// fila de envio real, é uma decisão de negócio).
cron.schedule(
  "*/3 * * * *",
  () => runSafely("processAttendanceConfirmationTimeouts", processAttendanceConfirmationTimeouts, ATTENDANCE_CONFIRMATION_TIMEOUT_INTERVAL_MS)
);

// Timeouts de 24h do fluxo de confirmação de transferência pro vendedor,
// contas STORE (ver AccountType, offer_seller_transfer,
// processSellerTransferTimeouts, conversation-pipeline.ts) — expira ofertas
// nunca respondidas claramente (em silêncio) e dispara o aviso ao
// dono/vendedor mesmo sem WhatsApp quando o lead confirmou mas nunca deu o
// número. Prazo em HORAS (24h), não minutos — a cada 30 minutos (mesma
// cadência do follow-up) já dá precisão de sobra sobre esse alvo.
cron.schedule(
  "*/30 * * * *",
  () => runSafely("processSellerTransferTimeouts", processSellerTransferTimeouts, SELLER_TRANSFER_TIMEOUT_INTERVAL_MS)
);

// Relatório de resultados (quinzenal/mensal, ver DESIGN.md e
// clinic-reports.ts) — a cada 15 minutos é preciso o bastante pra um
// horário de envio configurado em HORA/MINUTO (mesma granularidade dos
// lembretes de agendamento, REMINDERS_INTERVAL_MS, acima) sem sobrecarga
// nenhuma: no máximo 2 envios por clínica por mês (mensal) ou 2 por
// quinzena. Timezone de Brasília tratado inteiramente dentro de
// isReportSendMoment/report-period.ts — `new Date()` aqui é só o
// instante UTC de sempre, nenhuma conversão de fuso acontece neste nível.
cron.schedule("*/15 * * * *", () => runSafely("processClinicReports", processClinicReports, CLINIC_REPORTS_INTERVAL_MS));

// Modelos do WhatsApp oficial nas contas recém-conectadas (ver
// submitPendingWhatsappCloudTemplates) — também roda no start, pegando quem já estava conectado.
cron.schedule("* * * * *", () =>
  runSafely("submitPendingWhatsappCloudTemplates", submitPendingWhatsappCloudTemplates, WHATSAPP_CLOUD_TEMPLATES_INTERVAL_MS)
);

// Backfill do @ do Instagram (Lead.igUsername) pra leads que já existiam
// antes desse lookup existir (ver comentário grande em
// lead-username-backfill.ts) — a cada 10 minutos, lote pequeno por ciclo,
// converge sozinho depois de alguns ciclos e vira no-op.
cron.schedule("*/10 * * * *", () =>
  runSafely("backfillLeadInstagramUsernames", backfillLeadInstagramUsernames, USERNAME_BACKFILL_INTERVAL_MS)
);

// Foto de perfil do Instagram — REATIVADA, agora via Business Discovery
// (conexão SEPARADA e OPCIONAL, ver comentário grande em instagram.ts e
// em conexoes/page.tsx) em vez da Conversations API do Instagram Login,
// que uma investigação exaustiva anterior confirmou não expor esse dado
// (ver "CONCLUSÃO DEFINITIVA" em
// getInstagramConversationParticipantProfilePicture, instagram.ts — ainda
// lá só de referência histórica, essa função não é mais chamada). Mesma
// cadência de sempre, refresh contínuo por janela de tempo (não converge —
// ver comentário grande em lead-profile-picture-backfill.ts). Clínica que
// não conectar a Business Discovery simplesmente não gera custo nenhum
// (skip rápido, ver refreshLeadProfilePictures).
cron.schedule("*/10 * * * *", () =>
  runSafely("refreshLeadProfilePictures", refreshLeadProfilePictures, PROFILE_PICTURE_BACKFILL_INTERVAL_MS)
);

// Foto de perfil da PRÓPRIA conta conectada (círculo da clínica, ver
// ClinicAvatar.tsx) — MESMO padrão exato do job acima, só que pra
// InstagramAccount.profilePictureUrl em vez de Lead.profilePictureUrl (ver
// clinic-profile-picture-backfill.ts). Dataset bem menor (uma linha por
// clínica, não por lead), mesma cadência de 10min por simplicidade — nunca
// chega perto de qualquer rate limit com esse volume.
cron.schedule("*/10 * * * *", () =>
  runSafely("refreshClinicProfilePictures", refreshClinicProfilePictures, CLINIC_PROFILE_PICTURE_BACKFILL_INTERVAL_MS)
);

// Renovação do token de longa duração do Instagram (ver comentário grande
// em instagram-token-refresh.ts) — problema real corrigido: o token da
// Clínica Demo venceu sozinho, sem nenhuma renovação automática nem aviso
// visível antes disso. Uma vez por dia é de sobra (janela de troca é de
// 15 dias, sobre um token que dura 60) — horário de madrugada (6h de
// Brasília) só pra não competir por rede/CPU com os outros jobs no mesmo
// minuto, sem nenhum motivo mais forte que isso.
cron.schedule(
  "0 6 * * *",
  () => runSafely("refreshAllInstagramTokens", refreshAllInstagramTokens, INSTAGRAM_TOKEN_REFRESH_INTERVAL_MS),
  { timezone: TIMEZONE }
);

// Roda uma primeira vez imediatamente ao subir, para não esperar o primeiro tick.
runSafely("dispatchDueMessages", dispatchDueMessages, DISPATCH_INTERVAL_MS);
runSafely("submitPendingWhatsappCloudTemplates", submitPendingWhatsappCloudTemplates, WHATSAPP_CLOUD_TEMPLATES_INTERVAL_MS);
// Mesmo motivo do dispatch acima — não esperar até 24h pra ver o primeiro
// resultado depois de um deploy novo (ex: contas existentes sem
// tokenExpiresAt salvo, que precisam do backfill via debug_token).
runSafely("refreshAllInstagramTokens", refreshAllInstagramTokens, INSTAGRAM_TOKEN_REFRESH_INTERVAL_MS);
