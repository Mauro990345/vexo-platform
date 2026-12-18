import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EvolutionInstanceNotFoundError } from "@/lib/whatsapp";

// Mocks minimalistas — mesmo padrão de conversation-pipeline.test.ts: só as
// peças que dispatchDueMessages realmente usa recebem implementação de
// verdade, o resto vira stub pra não carregar dependências pesadas.
const messageFindManyMock = vi.fn();
const messageUpdateManyMock = vi.fn();
const messageUpdateMock = vi.fn();
const messageCreateMock = vi.fn();
const messageDeleteManyMock = vi.fn();
const conversationUpdateMock = vi.fn();
const conversationFindUniqueMock = vi.fn();
const appointmentFindUniqueMock = vi.fn();
const clinicUpdateMock = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: {
      findMany: (...args: unknown[]) => messageFindManyMock(...args),
      updateMany: (...args: unknown[]) => messageUpdateManyMock(...args),
      update: (...args: unknown[]) => messageUpdateMock(...args),
      create: (...args: unknown[]) => messageCreateMock(...args),
    },
    conversation: {
      update: (...args: unknown[]) => conversationUpdateMock(...args),
      findUnique: (...args: unknown[]) => conversationFindUniqueMock(...args),
    },
    appointment: {
      findUnique: (...args: unknown[]) => appointmentFindUniqueMock(...args),
    },
    clinic: {
      update: (...args: unknown[]) => clinicUpdateMock(...args),
    },
    // Suporta as duas formas usadas por dispatch.ts: a forma em array (passo
    // WHATSAPP, sem ramificação) e a forma interativa/callback (passo
    // Instagram, que precisa ler/decidir no meio da transação pra avançar a
    // cadeia de confirmação de presença) — ver comentário grande em
    // dispatch.ts sobre por que isso precisou virar uma transação única.
    $transaction: (arg: unknown) => {
      if (typeof arg === "function") {
        return arg({
          message: {
            update: (...args: unknown[]) => messageUpdateMock(...args),
            create: (...args: unknown[]) => messageCreateMock(...args),
            updateMany: (...args: unknown[]) => messageUpdateManyMock(...args),
            deleteMany: (...args: unknown[]) => messageDeleteManyMock(...args),
          },
          conversation: {
            update: (...args: unknown[]) => conversationUpdateMock(...args),
            findUnique: (...args: unknown[]) => conversationFindUniqueMock(...args),
          },
          appointment: {
            findUnique: (...args: unknown[]) => appointmentFindUniqueMock(...args),
          },
        });
      }
      return Promise.all(arg as Promise<unknown>[]);
    },
  },
}));

const sendInstagramMessageMock = vi.fn();
const sendInstagramGenericTemplateCardMock = vi.fn();
vi.mock("@/lib/instagram", () => ({
  sendInstagramMessage: (...args: unknown[]) => sendInstagramMessageMock(...args),
  sendInstagramGenericTemplateCard: (...args: unknown[]) => sendInstagramGenericTemplateCardMock(...args),
}));

const sendWhatsappMessageMock = vi.fn();
const sendWhatsappLocationMock = vi.fn();
vi.mock("@/lib/whatsapp", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/whatsapp")>();
  return {
    ...actual,
    sendWhatsappMessage: (...args: unknown[]) => sendWhatsappMessageMock(...args),
    sendWhatsappLocation: (...args: unknown[]) => sendWhatsappLocationMock(...args),
  };
});

const claimAddressMessageMock = vi.fn();
vi.mock("@/lib/clinic-location", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/clinic-location")>()),
  claimAddressMessage: (...args: unknown[]) => claimAddressMessageMock(...args),
}));

vi.mock("@/lib/uploads", () => ({
  toPublicUploadUrl: (url: string) => url,
}));

// As constantes de delay e as funções de encode/decode de
// PendingAttendanceStep são importadas de verdade (puras, sem efeitos
// colaterais) — evita duplicar os números/formato aqui e garante que o
// teste quebra se a constante ou o formato do JSON mudar sem o teste
// acompanhar.
vi.mock("@/lib/conversation-pipeline", async () => {
  const actual = await vi.importActual<typeof import("@/lib/conversation-pipeline")>("@/lib/conversation-pipeline");
  return {
    ATTENDANCE_VIDEO_DELAY_AFTER_INTRO_MS: actual.ATTENDANCE_VIDEO_DELAY_AFTER_INTRO_MS,
    ATTENDANCE_TIP_DELAY_AFTER_VIDEO_MS: actual.ATTENDANCE_TIP_DELAY_AFTER_VIDEO_MS,
    ATTENDANCE_FINAL_DELAY_AFTER_TIP_MS: actual.ATTENDANCE_FINAL_DELAY_AFTER_TIP_MS,
    ATTENDANCE_ITEM_DELAY_MS: actual.ATTENDANCE_ITEM_DELAY_MS,
    attendanceItemContent: actual.attendanceItemContent,
    RESULT_PHOTO_DELAY_AFTER_CAPTION_MS: actual.RESULT_PHOTO_DELAY_AFTER_CAPTION_MS,
    BUDGET_AUDIO_MESSAGE_CONTENT: actual.BUDGET_AUDIO_MESSAGE_CONTENT,
    encodePendingAttendanceStep: actual.encodePendingAttendanceStep,
    decodePendingAttendanceStep: actual.decodePendingAttendanceStep,
    encodeClinicContactCard: actual.encodeClinicContactCard,
    decodeClinicContactCard: actual.decodeClinicContactCard,
    CLINIC_CONTACT_CARD_SUBTITLE: actual.CLINIC_CONTACT_CARD_SUBTITLE,
    CLINIC_CONTACT_CARD_BUTTON_TITLE: actual.CLINIC_CONTACT_CARD_BUTTON_TITLE,
    encodeInstagramConfirmationCard: actual.encodeInstagramConfirmationCard,
    decodeInstagramConfirmationCard: actual.decodeInstagramConfirmationCard,
    INSTAGRAM_CONFIRMATION_CARD_ENABLED: actual.INSTAGRAM_CONFIRMATION_CARD_ENABLED,
  };
});

const sendCloudTemplateMessageMock = vi.fn();
vi.mock("@/lib/whatsapp-cloud-templates", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/whatsapp-cloud-templates")>()),
  sendCloudTemplateMessage: (...args: unknown[]) => sendCloudTemplateMessageMock(...args),
}));

import { dispatchDueMessages, canResendFailedMessage, META_MESSAGING_WINDOW_MS } from "@/lib/dispatch";
import {
  ATTENDANCE_VIDEO_DELAY_AFTER_INTRO_MS,
  ATTENDANCE_TIP_DELAY_AFTER_VIDEO_MS,
  ATTENDANCE_FINAL_DELAY_AFTER_TIP_MS,
  RESULT_PHOTO_DELAY_AFTER_CAPTION_MS,
  BUDGET_AUDIO_MESSAGE_CONTENT,
  encodePendingAttendanceStep,
  encodeClinicContactCard,
  CLINIC_CONTACT_CARD_SUBTITLE,
  CLINIC_CONTACT_CARD_BUTTON_TITLE,
  encodeInstagramConfirmationCard,
  type PendingAttendanceStep,
} from "@/lib/conversation-pipeline";
import { RESULT_PHOTO_MESSAGE_CONTENT } from "@/lib/result-photo-message";

const APPOINTMENT_ID = "appt-1";
const SCHEDULED_AT_MS = new Date("2026-10-09T12:00:00.000Z").getTime();
const TIP_TEXT = "Cafezinho enquanto espera :)";
const FINAL_TEXT = "Perfeito, até amanhã.";

function buildMessage(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "msg-1",
    conversationId: "conv-1",
    channel: "INSTAGRAM",
    sender: "SYSTEM",
    content: "conteúdo padrão",
    mediaUrl: null,
    pendingAttendanceStep: null,
    createdAt: new Date("2026-10-08T10:00:00.000Z"),
    scheduledFor: new Date("2026-10-08T10:00:15.000Z"),
    conversation: {
      lead: { phone: null, igScopedId: "ig-scoped-1" },
      clinic: {
        whatsappInstanceName: null,
        instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
      },
    },
    ...overrides,
  };
}

// Apresentação ("vou te mandar um vídeo rápido...") — primeiro item da
// sequência, criado por fireAttendanceConfirmationSequence. Ao ser
// enviada, cria a Message do vídeo de verdade (próximo item: "video",
// com "tip"/"final" ainda pendentes depois dele).
function buildIntroMessage(overrides: Partial<{ next: "attendance"; remaining: ("video" | "tip" | "final")[] }> = {}) {
  return buildMessage({
    id: "msg-intro-1",
    content: "Vou te mandar um vídeo rápido mostrando como é o nosso atendimento 🙂",
    pendingAttendanceStep: encodePendingAttendanceStep({
      next: "attendance",
      remaining: ["video", "tip", "final"],
      mediaUrl: "https://cdn/video.mp4",
      tipText: TIP_TEXT,
      finalText: FINAL_TEXT,
      appointmentId: APPOINTMENT_ID,
      scheduledAtMs: SCHEDULED_AT_MS,
      ...overrides,
    } as PendingAttendanceStep),
  });
}

// Vídeo de confirmação — segundo item. Ao ser enviado, cria o cafezinho
// (próximo item: "tip", com "final" ainda pendente depois dele).
function buildVideoMessage(overrides: Partial<{ next: "attendance"; remaining: ("tip" | "final")[] }> = {}) {
  return buildMessage({
    id: "msg-video-1",
    content: "[vídeo de confirmação de agendamento]",
    mediaUrl: "/uploads/video.mp4",
    pendingAttendanceStep: encodePendingAttendanceStep({
      next: "attendance",
      remaining: ["tip", "final"],
      mediaUrl: "https://cdn/video.mp4",
      tipText: TIP_TEXT,
      finalText: FINAL_TEXT,
      appointmentId: APPOINTMENT_ID,
      scheduledAtMs: SCHEDULED_AT_MS,
      ...overrides,
    } as PendingAttendanceStep),
  });
}

// Cafezinho — terceiro item. Ao ser enviado, cria a frase final (último
// item, sem pendingAttendanceStep).
function buildTipMessage(overrides: Partial<{ next: "attendance"; remaining: ("final")[] }> = {}) {
  return buildMessage({
    id: "msg-tip-1",
    content: TIP_TEXT,
    pendingAttendanceStep: encodePendingAttendanceStep({
      next: "attendance",
      remaining: ["final"],
      mediaUrl: null,
      tipText: TIP_TEXT,
      finalText: FINAL_TEXT,
      appointmentId: APPOINTMENT_ID,
      scheduledAtMs: SCHEDULED_AT_MS,
      ...overrides,
    } as PendingAttendanceStep),
  });
}

// Legenda de foto de resultado — elo de um fluxo TOTALMENTE diferente
// (send_result_photo, conversation-pipeline.ts), reaproveitando o MESMO
// mecanismo de despacho antecipado (ver comentário grande em dispatch.ts,
// "resultPhoto"). Ao ser enviada, cria a Message da foto (último elo
// deste mini-fluxo, sem novo pendingAttendanceStep).
const RESULT_PHOTO_IMAGE_URL = "https://cdn/result-photos/botox.jpg";
function buildResultPhotoCaptionMessage(step: Partial<PendingAttendanceStep & { next: "resultPhoto" }> = {}) {
  return buildMessage({
    id: "msg-result-photo-caption-1",
    sender: "AI",
    content: "Separei um resultado real de botox parecido com o que você quer",
    pendingAttendanceStep: encodePendingAttendanceStep({
      next: "resultPhoto",
      mediaUrl: RESULT_PHOTO_IMAGE_URL,
      ...step,
    } as PendingAttendanceStep),
  });
}

// Áudio do orçamento (ver Clinic.budgetAudioUrl, conversation-pipeline.ts)
// — terceiro elo do MESMO mecanismo (texto "Anotei seu número..." ->
// áudio), contas STORE. fallbackText viaja no step pra virar
// Message.budgetAudioFallbackText na mensagem do áudio criada a seguir.
const BUDGET_AUDIO_URL = "https://cdn/budget-audio/orcamento.m4a";
const BUDGET_AUDIO_FALLBACK = "Anotei seu número, Maria! Daqui a pouco te chamo no WhatsApp.";
function buildBudgetAudioIntroMessage(step: Partial<PendingAttendanceStep & { next: "budgetAudio" }> = {}) {
  return buildMessage({
    id: "msg-budget-audio-intro-1",
    sender: "AI",
    content: "Anotei seu número, Maria! 👇",
    pendingAttendanceStep: encodePendingAttendanceStep({
      next: "budgetAudio",
      mediaUrl: BUDGET_AUDIO_URL,
      fallbackText: BUDGET_AUDIO_FALLBACK,
      ...step,
    } as PendingAttendanceStep),
  });
}

describe("dispatchDueMessages — cadeia de confirmação de presença (apresentação -> vídeo -> cafezinho -> frase final)", () => {
  // Rastreia claims por id de mensagem (status PENDING->SENDING e o claim
  // de pendingAttendanceStep), igual ao comportamento real de um UPDATE
  // condicional no Postgres: a MESMA mensagem só pode ser reivindicada uma
  // vez — a segunda tentativa (reprocessamento, corrida com o despacho
  // antecipado, ou com outro ciclo do cron) sempre vê count:0. Testes que
  // precisam de outro comportamento sobrescrevem messageUpdateManyMock
  // localmente (ver "nada duplica", mais abaixo).
  let sendingClaims: Set<string>;
  let stepClaims: Set<string>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();

    sendingClaims = new Set();
    stepClaims = new Set();
    messageUpdateManyMock.mockImplementation(
      async (args: { where?: { id?: string }; data?: Record<string, unknown> }) => {
        const id = args?.where?.id;
        if (args?.data?.status === "SENDING") {
          if (!id || sendingClaims.has(id)) return { count: 0 };
          sendingClaims.add(id);
          return { count: 1 };
        }
        if (args?.data && "pendingAttendanceStep" in args.data) {
          if (!id || stepClaims.has(id)) return { count: 0 };
          stepClaims.add(id);
          return { count: 1 };
        }
        return { count: 1 };
      }
    );
    // Mensagem criada carrega um id realista (como o banco geraria) —
    // necessário pra reprocessar o próprio elo criado (claim, despacho
    // antecipado) nos novos testes de timer, abaixo.
    let createdIdCounter = 0;
    messageCreateMock.mockImplementation(async (args: { data: Record<string, unknown> }) => ({
      id: `created-${++createdIdCounter}`,
      ...args.data,
    }));
    conversationFindUniqueMock.mockResolvedValue({ status: "ACTIVE" });
    appointmentFindUniqueMock.mockResolvedValue({ status: "SCHEDULED", scheduledAt: new Date(SCHEDULED_AT_MS) });
    sendInstagramMessageMock.mockResolvedValue({ messageId: "ig-msg-1" });
    messageUpdateMock.mockResolvedValue({});
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("apresentação enviada com sucesso cria o vídeo (próximo elo) com scheduledFor = sentAt + 5s, levando mediaUrl e o step 'tip'", async () => {
    const intro = buildIntroMessage();
    messageFindManyMock.mockResolvedValueOnce([intro]);

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(result.failed).toBe(0);
    expect(messageCreateMock).toHaveBeenCalledTimes(1);

    const createCall = messageCreateMock.mock.calls[0]![0];
    expect(createCall.data.conversationId).toBe("conv-1");
    expect(createCall.data.content).toBe("[vídeo de confirmação de agendamento]");
    expect(createCall.data.mediaUrl).toBe("https://cdn/video.mp4");
    expect(createCall.data.status).toBe("PENDING");

    const sentAt: Date = messageUpdateMock.mock.calls[0]![0].data.sentAt;
    expect(createCall.data.scheduledFor.getTime()).toBe(sentAt.getTime() + ATTENDANCE_VIDEO_DELAY_AFTER_INTRO_MS);

    const nextStep = JSON.parse(createCall.data.pendingAttendanceStep);
    expect(nextStep).toEqual({
      next: "attendance",
      remaining: ["tip", "final"],
      mediaUrl: "https://cdn/video.mp4",
      tipText: TIP_TEXT,
      finalText: FINAL_TEXT,
      appointmentId: APPOINTMENT_ID,
      scheduledAtMs: SCHEDULED_AT_MS,
    });
  });

  it("lead respondeu no mesmo instante e o backfill já gravou esta mensagem (mesmo igMessageId): apaga a cópia ANTES de gravar, pra não quebrar o envio nem reenviar", async () => {
    const intro = buildIntroMessage();
    messageFindManyMock.mockResolvedValueOnce([intro]);

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(messageDeleteManyMock).toHaveBeenCalledWith({
      where: { igMessageId: "ig-msg-1", id: { not: intro.id } },
    });
    // a remoção da cópia vem antes do update que grava o igMessageId
    expect(messageDeleteManyMock.mock.invocationCallOrder[0]!).toBeLessThan(messageUpdateMock.mock.invocationCallOrder[0]!);
  });

  it("vídeo enviado com sucesso cria o cafezinho (próximo elo) com scheduledFor = sentAt + 10s", async () => {
    const video = buildVideoMessage();
    messageFindManyMock.mockResolvedValueOnce([video]);

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(result.failed).toBe(0);
    expect(messageCreateMock).toHaveBeenCalledTimes(1);

    const createCall = messageCreateMock.mock.calls[0]![0];
    expect(createCall.data.conversationId).toBe("conv-1");
    expect(createCall.data.content).toBe(TIP_TEXT);
    expect(createCall.data.status).toBe("PENDING");
    expect(createCall.data.mediaUrl).toBeUndefined();

    const sentAt: Date = messageUpdateMock.mock.calls[0]![0].data.sentAt;
    expect(createCall.data.scheduledFor.getTime()).toBe(sentAt.getTime() + ATTENDANCE_TIP_DELAY_AFTER_VIDEO_MS);

    const nextStep = JSON.parse(createCall.data.pendingAttendanceStep);
    expect(nextStep).toEqual({
      next: "attendance",
      remaining: ["final"],
      mediaUrl: "https://cdn/video.mp4",
      tipText: TIP_TEXT,
      finalText: FINAL_TEXT,
      appointmentId: APPOINTMENT_ID,
      scheduledAtMs: SCHEDULED_AT_MS,
    });
  });

  it("cafezinho enviado com sucesso cria a frase final (último elo) com scheduledFor = sentAt + 10s, sem novo pendingAttendanceStep", async () => {
    const tip = buildTipMessage();
    messageFindManyMock.mockResolvedValueOnce([tip]);

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(result.failed).toBe(0);
    expect(messageCreateMock).toHaveBeenCalledTimes(1);

    expect(appointmentFindUniqueMock).toHaveBeenCalledWith({
      where: { id: APPOINTMENT_ID },
      select: { status: true, scheduledAt: true },
    });

    const createCall = messageCreateMock.mock.calls[0]![0];
    expect(createCall.data.content).toBe(FINAL_TEXT);
    expect(createCall.data.status).toBe("PENDING");
    expect(createCall.data.pendingAttendanceStep).toBeNull();

    const sentAt: Date = messageUpdateMock.mock.calls[0]![0].data.sentAt;
    expect(createCall.data.scheduledFor.getTime()).toBe(sentAt.getTime() + ATTENDANCE_FINAL_DELAY_AFTER_TIP_MS);
  });

  // Elo de um fluxo TOTALMENTE diferente (legenda cadastrada -> foto de
  // resultado), reaproveitando o MESMO mecanismo de despacho antecipado —
  // ver comentário grande em dispatch.ts, "resultPhoto". Prova a garantia
  // de ordem pedida: a Message da foto só é CRIADA aqui, depois que a
  // legenda já está confirmada SENT — nunca em lote junto com ela.
  it("legenda de foto de resultado enviada com sucesso cria a foto (último elo) com scheduledFor = sentAt + RESULT_PHOTO_DELAY_AFTER_CAPTION_MS, sem novo pendingAttendanceStep", async () => {
    const caption = buildResultPhotoCaptionMessage();
    messageFindManyMock.mockResolvedValueOnce([caption]);

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(result.failed).toBe(0);
    expect(messageCreateMock).toHaveBeenCalledTimes(1);

    const createCall = messageCreateMock.mock.calls[0]![0];
    expect(createCall.data.conversationId).toBe("conv-1");
    expect(createCall.data.sender).toBe("AI");
    expect(createCall.data.content).toBe(RESULT_PHOTO_MESSAGE_CONTENT);
    expect(createCall.data.mediaUrl).toBe(RESULT_PHOTO_IMAGE_URL);
    expect(createCall.data.status).toBe("PENDING");
    expect(createCall.data.pendingAttendanceStep).toBeUndefined();

    const sentAt: Date = messageUpdateMock.mock.calls[0]![0].data.sentAt;
    expect(createCall.data.scheduledFor.getTime()).toBe(sentAt.getTime() + RESULT_PHOTO_DELAY_AFTER_CAPTION_MS);
  });

  // Mesmo mecanismo de despacho antecipado, terceiro elo (áudio do
  // orçamento, contas STORE) — ver PendingAttendanceStep "budgetAudio",
  // conversation-pipeline.ts. budgetAudioFallbackText viaja pra Message do
  // áudio, pro texto de fallback poder sair se ESTE envio específico falhar.
  it("texto 'Anotei seu número...' enviado com sucesso cria o áudio (último elo) com mediaUrl e budgetAudioFallbackText, sem novo pendingAttendanceStep", async () => {
    const intro = buildBudgetAudioIntroMessage();
    messageFindManyMock.mockResolvedValueOnce([intro]);

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(result.failed).toBe(0);
    expect(messageCreateMock).toHaveBeenCalledTimes(1);

    const createCall = messageCreateMock.mock.calls[0]![0];
    expect(createCall.data.conversationId).toBe("conv-1");
    expect(createCall.data.sender).toBe("AI");
    expect(createCall.data.content).toBe(BUDGET_AUDIO_MESSAGE_CONTENT);
    expect(createCall.data.mediaUrl).toBe(BUDGET_AUDIO_URL);
    expect(createCall.data.budgetAudioFallbackText).toBe(BUDGET_AUDIO_FALLBACK);
    expect(createCall.data.status).toBe("PENDING");
    expect(createCall.data.pendingAttendanceStep).toBeUndefined();

    const sentAt: Date = messageUpdateMock.mock.calls[0]![0].data.sentAt;
    expect(createCall.data.scheduledFor.getTime()).toBe(sentAt.getTime() + RESULT_PHOTO_DELAY_AFTER_CAPTION_MS);
  });

  // Furo que esta trava evita: sem isso, o lead que acabou de passar o
  // WhatsApp ficaria sem ABSOLUTAMENTE NENHUMA resposta se o envio do
  // áudio falhar (a Message anterior, "Anotei seu número...", já saiu —
  // só o áudio em si falhou). dispatchOneMessage cria um texto novo com o
  // MESMO conteúdo de budgetAudioFallbackText no lugar, além de marcar a
  // Message do áudio como FAILED (visível no Status) — nunca os dois
  // efeitos sem o outro.
  it("áudio do orçamento falha ao enviar: cria o texto de fallback (budgetAudioFallbackText) além de marcar a Message do áudio como FAILED", async () => {
    const audioMessage = buildMessage({
      id: "msg-budget-audio-1",
      sender: "AI",
      content: BUDGET_AUDIO_MESSAGE_CONTENT,
      mediaUrl: BUDGET_AUDIO_URL,
      budgetAudioFallbackText: BUDGET_AUDIO_FALLBACK,
      pendingAttendanceStep: null,
    });
    messageFindManyMock.mockResolvedValueOnce([audioMessage]);
    sendInstagramMessageMock.mockRejectedValueOnce(new Error("Falha simulada no envio do áudio"));

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(0);
    expect(result.failed).toBe(1);
    expect(messageUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "msg-budget-audio-1" }, data: expect.objectContaining({ status: "FAILED" }) })
    );
    expect(messageCreateMock).toHaveBeenCalledTimes(1);
    const fallbackCall = messageCreateMock.mock.calls[0]![0];
    expect(fallbackCall.data.conversationId).toBe("conv-1");
    expect(fallbackCall.data.content).toBe(BUDGET_AUDIO_FALLBACK);
    expect(fallbackCall.data.status).toBe("PENDING");
    expect(fallbackCall.data.mediaUrl).toBeUndefined();
  });

  it("Message sem budgetAudioFallbackText (qualquer outra mensagem com mídia) falhando NÃO cria nenhum texto extra", async () => {
    const video = buildVideoMessage();
    messageFindManyMock.mockResolvedValueOnce([video]);
    sendInstagramMessageMock.mockRejectedValueOnce(new Error("Falha simulada no envio do vídeo"));

    await dispatchDueMessages();

    expect(messageCreateMock).not.toHaveBeenCalled();
  });

  it("remarcação entre elos corta a frase final: appointment.scheduledAt diferente do capturado na apresentação (scheduledAtMs) impede a criação do último elo", async () => {
    appointmentFindUniqueMock.mockResolvedValue({
      status: "SCHEDULED",
      scheduledAt: new Date(SCHEDULED_AT_MS + 60 * 60 * 1000), // remarcado 1h depois
    });
    const tip = buildTipMessage();
    messageFindManyMock.mockResolvedValueOnce([tip]);

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1); // a Message do cafezinho em si foi enviada normalmente
    expect(messageCreateMock).not.toHaveBeenCalled(); // mas a frase final não sai
  });

  it("agendamento cancelado entre elos também corta a frase final", async () => {
    appointmentFindUniqueMock.mockResolvedValue({ status: "CANCELLED", scheduledAt: new Date(SCHEDULED_AT_MS) });
    const tip = buildTipMessage();
    messageFindManyMock.mockResolvedValueOnce([tip]);

    await dispatchDueMessages();

    expect(messageCreateMock).not.toHaveBeenCalled();
  });

  it("agendamento não encontrado (defensivo) corta a frase final", async () => {
    appointmentFindUniqueMock.mockResolvedValue(null);
    const tip = buildTipMessage();
    messageFindManyMock.mockResolvedValueOnce([tip]);

    await dispatchDueMessages();

    expect(messageCreateMock).not.toHaveBeenCalled();
  });

  it("elo que falha (erro no envio) NÃO cria o próximo elo", async () => {
    const video = buildVideoMessage();
    messageFindManyMock.mockResolvedValueOnce([video]);
    sendInstagramMessageMock.mockRejectedValueOnce(new Error("Falha simulada no envio do vídeo"));

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(0);
    expect(result.failed).toBe(1);
    expect(messageCreateMock).not.toHaveBeenCalled();
    expect(messageUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "msg-video-1" }, data: expect.objectContaining({ status: "FAILED" }) })
    );
  });

  it("conversa em NEEDS_HUMAN no momento do envio corta qualquer elo (apresentação -> vídeo)", async () => {
    conversationFindUniqueMock.mockResolvedValue({ status: "NEEDS_HUMAN" });
    const intro = buildIntroMessage();
    messageFindManyMock.mockResolvedValueOnce([intro]);

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(messageCreateMock).not.toHaveBeenCalled();
  });

  it("conversa em LOST no momento do envio corta qualquer elo (vídeo -> cafezinho)", async () => {
    conversationFindUniqueMock.mockResolvedValue({ status: "LOST" });
    const video = buildVideoMessage();
    messageFindManyMock.mockResolvedValueOnce([video]);

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(messageCreateMock).not.toHaveBeenCalled();
  });

  it("conversa em NEEDS_HUMAN no momento do envio corta qualquer elo (cafezinho -> frase final)", async () => {
    conversationFindUniqueMock.mockResolvedValue({ status: "NEEDS_HUMAN" });
    const tip = buildTipMessage();
    messageFindManyMock.mockResolvedValueOnce([tip]);

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(messageCreateMock).not.toHaveBeenCalled();
    // Conversa NEEDS_HUMAN/LOST é checada ANTES de consultar o agendamento.
    expect(appointmentFindUniqueMock).not.toHaveBeenCalled();
  });

  // "Nada duplica" — reprocessar a MESMA Message depois de já ter sido
  // enviada (retry manual, ou duas execuções concorrentes que passaram
  // ambas pelo claim de status) nunca cria o próximo elo duas vezes. Vale
  // pros três pontos de ramificação (video/tip/final), não só o antigo
  // vídeo->cafezinho.
  it("nada duplica: reprocessar o envio da apresentação não duplica o vídeo", async () => {
    let stepClaimCalls = 0;
    messageUpdateManyMock.mockImplementation(async (args: { where?: { pendingAttendanceStep?: unknown }; data?: { status?: string } }) => {
      if (args?.data?.status === "SENDING") return { count: 1 };
      if (args?.where?.pendingAttendanceStep) {
        stepClaimCalls += 1;
        return { count: stepClaimCalls === 1 ? 1 : 0 };
      }
      return { count: 1 };
    });

    const intro = buildIntroMessage();
    messageFindManyMock.mockResolvedValueOnce([intro]);
    await dispatchDueMessages();

    messageFindManyMock.mockResolvedValueOnce([intro]);
    await dispatchDueMessages();

    expect(messageCreateMock).toHaveBeenCalledTimes(1);
  });

  it("nada duplica: reprocessar o envio do vídeo não duplica o cafezinho", async () => {
    let stepClaimCalls = 0;
    messageUpdateManyMock.mockImplementation(async (args: { where?: { pendingAttendanceStep?: unknown }; data?: { status?: string } }) => {
      if (args?.data?.status === "SENDING") return { count: 1 };
      if (args?.where?.pendingAttendanceStep) {
        stepClaimCalls += 1;
        return { count: stepClaimCalls === 1 ? 1 : 0 };
      }
      return { count: 1 };
    });

    const video = buildVideoMessage();
    messageFindManyMock.mockResolvedValueOnce([video]);
    await dispatchDueMessages();

    messageFindManyMock.mockResolvedValueOnce([video]);
    await dispatchDueMessages();

    expect(messageCreateMock).toHaveBeenCalledTimes(1);
  });

  it("nada duplica: reprocessar o envio do cafezinho não duplica a frase final", async () => {
    let stepClaimCalls = 0;
    messageUpdateManyMock.mockImplementation(async (args: { where?: { pendingAttendanceStep?: unknown }; data?: { status?: string } }) => {
      if (args?.data?.status === "SENDING") return { count: 1 };
      if (args?.where?.pendingAttendanceStep) {
        stepClaimCalls += 1;
        return { count: stepClaimCalls === 1 ? 1 : 0 };
      }
      return { count: 1 };
    });

    const tip = buildTipMessage();
    messageFindManyMock.mockResolvedValueOnce([tip]);
    await dispatchDueMessages();

    messageFindManyMock.mockResolvedValueOnce([tip]);
    await dispatchDueMessages();

    expect(messageCreateMock).toHaveBeenCalledTimes(1);
  });

  // Despacho antecipado (scheduleEagerDispatch/dispatchEagerly, dispatch.ts)
  // — é o que faz o intervalo REAL entre elos bater perto do configurado,
  // sem esperar o próximo ciclo de 15s do cron. Os quatro testes abaixo
  // usam fake timers (vi.useFakeTimers, configurado no beforeEach) pra
  // controlar exatamente quando o setTimeout agendado dispara.
  describe("despacho antecipado (fire-and-forget, sem esperar o próximo ciclo de 15s)", () => {
    it("elo enviado pelo timer com sucesso: vídeo criado pela apresentação é despachado ~5s depois, sem esperar outro ciclo, e encadeia o cafezinho", async () => {
      const intro = buildIntroMessage();
      messageFindManyMock.mockResolvedValueOnce([intro]);
      await dispatchDueMessages();

      // Só a apresentação foi enviada e o vídeo criado como PENDING —
      // nenhum outro ciclo rodou ainda.
      expect(sendInstagramMessageMock).toHaveBeenCalledTimes(1);
      expect(messageCreateMock).toHaveBeenCalledTimes(1);

      // Dispara o timer agendado pra ATTENDANCE_VIDEO_DELAY_AFTER_INTRO_MS
      // (5s) — sem isso, dispatchOneMessage nunca roda pro vídeo.
      await vi.advanceTimersByTimeAsync(ATTENDANCE_VIDEO_DELAY_AFTER_INTRO_MS);

      // O vídeo foi enviado (pelo timer, não por um novo ciclo do cron —
      // messageFindManyMock não foi chamado de novo) e já encadeou o
      // cafezinho como o próximo PENDING.
      expect(sendInstagramMessageMock).toHaveBeenCalledTimes(2);
      expect(messageFindManyMock).toHaveBeenCalledTimes(1);
      expect(messageCreateMock).toHaveBeenCalledTimes(2);
      expect(messageCreateMock.mock.calls[1]![0].data.content).toBe(TIP_TEXT);
    });

    it("crash simulado: se o timer nunca disparar, a mensagem continua PENDING e o ciclo normal a processa sem duplicar — mesmo que o timer atrasado dispare depois", async () => {
      const intro = buildIntroMessage();
      messageFindManyMock.mockResolvedValueOnce([intro]);
      await dispatchDueMessages();

      // Timer agendado (5s) NUNCA é avançado aqui — simula o processo do
      // worker morrendo antes dele disparar (num crash real, o setTimeout
      // em memória simplesmente desaparece junto com o processo). A linha
      // criada pelo create (id + campos) + a relação de conversa (igual a
      // uma query real via fetchDueMessages, que sempre inclui essa
      // relação) é o que um ciclo normal do cron encontraria no banco.
      const videoRow = { ...(await messageCreateMock.mock.results[0]!.value), conversation: intro.conversation };

      // Ciclo normal do cron, até 15s depois, encontra a MESMA linha
      // (ainda PENDING no banco) e processa pelo caminho de sempre.
      messageFindManyMock.mockResolvedValueOnce([videoRow]);
      await dispatchDueMessages();

      expect(sendInstagramMessageMock).toHaveBeenCalledTimes(2); // apresentação + vídeo, nenhum duplicado
      expect(messageCreateMock).toHaveBeenCalledTimes(2); // vídeo + cafezinho, nenhum duplicado

      // Mesmo que o timer "atrasado" do passo 1 acabe disparando MAIS
      // TARDE (processo não morreu de verdade, só demorou) — o claim
      // atômico (já consumido pelo ciclo normal acima) garante que ele não
      // reenvia nem duplica o próximo elo.
      await vi.advanceTimersByTimeAsync(ATTENDANCE_VIDEO_DELAY_AFTER_INTRO_MS);

      expect(sendInstagramMessageMock).toHaveBeenCalledTimes(2);
      expect(messageCreateMock).toHaveBeenCalledTimes(2);
    });

    it("corrida entre o timer e um ciclo normal processando a mesma mensagem: envia uma única vez, nunca duplica", async () => {
      const intro = buildIntroMessage();
      messageFindManyMock.mockResolvedValueOnce([intro]);
      await dispatchDueMessages();

      const videoRow = { ...(await messageCreateMock.mock.results[0]!.value), conversation: intro.conversation };

      // Ciclo normal "vence a corrida": processa o vídeo ANTES do timer
      // (ainda agendado pra daqui a 5s) disparar.
      messageFindManyMock.mockResolvedValueOnce([videoRow]);
      await dispatchDueMessages();

      expect(sendInstagramMessageMock).toHaveBeenCalledTimes(2);
      expect(messageCreateMock).toHaveBeenCalledTimes(2);

      // Agora o timer dispara — tenta reivindicar a MESMA linha do vídeo,
      // já SENT pelo ciclo normal; o claim atômico (status PENDING-only)
      // garante count:0, então nada é reenviado nem recriado.
      await vi.advanceTimersByTimeAsync(ATTENDANCE_VIDEO_DELAY_AFTER_INTRO_MS);

      expect(sendInstagramMessageMock).toHaveBeenCalledTimes(2);
      expect(messageCreateMock).toHaveBeenCalledTimes(2);
    });

    it("conversa virou NEEDS_HUMAN entre a criação do elo e o timer disparar: o timer não envia", async () => {
      const intro = buildIntroMessage();
      messageFindManyMock.mockResolvedValueOnce([intro]);
      await dispatchDueMessages();

      // Conversa escalou pra atendimento humano no intervalo entre a
      // apresentação e o vídeo (ex.: o lead respondeu algo que precisou de
      // uma pessoa).
      conversationFindUniqueMock.mockResolvedValue({ status: "NEEDS_HUMAN" });

      await vi.advanceTimersByTimeAsync(ATTENDANCE_VIDEO_DELAY_AFTER_INTRO_MS);

      // O vídeo NUNCA foi enviado (nem reivindicado) e nada mais foi
      // criado — só a apresentação, de antes. Só a apresentação está em
      // sendingClaims (reivindicada pelo próprio ciclo normal, acima); o
      // vídeo nunca chega a ser reivindicado porque dispatchEagerly
      // retorna antes de chamar dispatchOneMessage.
      expect(sendInstagramMessageMock).toHaveBeenCalledTimes(1);
      expect(messageCreateMock).toHaveBeenCalledTimes(1);
      expect(sendingClaims.size).toBe(1);
    });

    it("conversa virou LOST entre a criação do elo e o timer disparar: o timer não envia", async () => {
      const video = buildVideoMessage();
      messageFindManyMock.mockResolvedValueOnce([video]);
      await dispatchDueMessages();

      conversationFindUniqueMock.mockResolvedValue({ status: "LOST" });

      await vi.advanceTimersByTimeAsync(ATTENDANCE_TIP_DELAY_AFTER_VIDEO_MS);

      // Só o vídeo foi enviado (criando o cafezinho como PENDING) — o
      // próprio cafezinho nunca foi despachado pelo timer.
      expect(sendInstagramMessageMock).toHaveBeenCalledTimes(1);
      expect(messageCreateMock).toHaveBeenCalledTimes(1);
    });
  });
});

// Cartão de contato da clínica (Generic Template) — ver
// Message.clinicContactCard/clinicContactContext (conversation-pipeline.ts)
// e o comentário grande em dispatchOneMessage (dispatch.ts): tenta o
// cartão primeiro, cai pro fallback em texto (message.content, já pronto
// com o link /c/<id>) em QUALQUER erro, sem nunca mandar os dois nem
// falhar o turno.
describe("dispatchDueMessages — cartão de contato da clínica", () => {
  let sendingClaims: Set<string>;

  function buildClinicContactCardMessage(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      id: "msg-card-1",
      conversationId: "conv-1",
      channel: "INSTAGRAM",
      sender: "SYSTEM",
      content: "Pra falar direto com a equipe da Clínica Bela Vida pelo WhatsApp, é só clicar aqui: https://vexo.app/c/clinic-1",
      mediaUrl: null,
      pendingAttendanceStep: null,
      clinicContactCard: encodeClinicContactCard({
        clinicId: "clinic-1",
        clinicName: "Clínica Bela Vida",
        whatsappE164: "5511987654321",
      }),
      createdAt: new Date("2026-10-09T10:00:00.000Z"),
      scheduledFor: new Date("2026-10-09T10:00:02.000Z"),
      conversation: {
        lead: { phone: null, igScopedId: "ig-scoped-1" },
        clinic: {
          whatsappInstanceName: null,
          instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
        },
      },
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    sendingClaims = new Set();
    messageUpdateManyMock.mockImplementation(async (args: { where?: { id?: string }; data?: Record<string, unknown> }) => {
      const id = args?.where?.id;
      if (args?.data?.status === "SENDING") {
        if (!id || sendingClaims.has(id)) return { count: 0 };
        sendingClaims.add(id);
        return { count: 1 };
      }
      return { count: 1 };
    });
    messageUpdateMock.mockResolvedValue({});
    conversationFindUniqueMock.mockResolvedValue({ status: "ACTIVE" });
  });

  it("Meta aceita o cartão: manda o Generic Template com nome/subtítulo/botão certos e NUNCA chama sendInstagramMessage (nenhum segundo link)", async () => {
    const card = buildClinicContactCardMessage();
    messageFindManyMock.mockResolvedValueOnce([card]);
    sendInstagramGenericTemplateCardMock.mockResolvedValue({ messageId: "ig-card-msg-1" });

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(result.failed).toBe(0);
    expect(sendInstagramGenericTemplateCardMock).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientIgScopedId: "ig-scoped-1",
        title: "Clínica Bela Vida",
        subtitle: CLINIC_CONTACT_CARD_SUBTITLE,
        button: { title: CLINIC_CONTACT_CARD_BUTTON_TITLE, url: "https://wa.me/5511987654321" },
      })
    );
    expect(sendInstagramMessageMock).not.toHaveBeenCalled();
    expect(messageUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "SENT", igMessageId: "ig-card-msg-1" }) })
    );
  });

  it("Meta rejeita o cartão (ex.: feature não habilitada): cai pro fallback em texto (content com o link /c/<id>) e marca SENT normalmente, sem falhar o turno", async () => {
    const card = buildClinicContactCardMessage();
    messageFindManyMock.mockResolvedValueOnce([card]);
    sendInstagramGenericTemplateCardMock.mockRejectedValue(
      new Error("Falha ao enviar cartão de contato da clínica no Instagram (400): Template feature is not enabled for this app")
    );
    sendInstagramMessageMock.mockResolvedValue({ messageId: "ig-fallback-msg-1" });

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(result.failed).toBe(0);
    // Fallback mandado como texto normal, com o CONTENT já pronto (link
    // /c/<id>) — nunca um segundo link/cartão junto.
    expect(sendInstagramMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientIgScopedId: "ig-scoped-1",
        text: card.content,
      })
    );
    expect(sendInstagramMessageMock).toHaveBeenCalledTimes(1);
    expect(messageUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "SENT", igMessageId: "ig-fallback-msg-1" }) })
    );
  });

  it("clinicContactCard corrompido (JSON inválido) também cai pro fallback em texto, sem lançar", async () => {
    const card = buildClinicContactCardMessage({ clinicContactCard: "{ json inválido" });
    messageFindManyMock.mockResolvedValueOnce([card]);
    sendInstagramMessageMock.mockResolvedValue({ messageId: "ig-fallback-msg-2" });

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(result.failed).toBe(0);
    expect(sendInstagramGenericTemplateCardMock).not.toHaveBeenCalled();
    expect(sendInstagramMessageMock).toHaveBeenCalledWith(expect.objectContaining({ text: card.content }));
  });
});

// Cartão de confirmação de agendamento por Instagram — DESLIGADO (ver
// INSTAGRAM_CONFIRMATION_CARD_ENABLED, conversation-pipeline.ts; decisão
// de produto: confirmação de agendamento sai só por WhatsApp, o lead já
// recebe a frase da IA confirmando o horário na mesma conversa). Estes
// testes provam que, mesmo que uma Message LEGADA ainda tenha
// Message.instagramConfirmationCard preenchido (de antes da flag ser
// desligada — nenhuma nova é criada com esse campo), dispatchOneMessage
// NUNCA tenta montar o cartão — sempre cai direto pro texto normal
// (message.content, que já tem o mesmo conteúdo da confirmação por
// WhatsApp).
describe("dispatchDueMessages — cartão de confirmação de agendamento no Instagram (desligado)", () => {
  let sendingClaims: Set<string>;

  function buildConfirmationCardMessage(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      id: "msg-confirm-card-1",
      conversationId: "conv-1",
      channel: "INSTAGRAM",
      sender: "AI",
      content:
        "Oi, Maria! Seu horário na Clínica Bela Vida está confirmado para amanhã (05/09) às 15h.\n📍 Av. Paulista, 1000\nQualquer imprevisto, é só me chamar por aqui. Até lá! 💙",
      mediaUrl: null,
      pendingAttendanceStep: null,
      clinicContactCard: null,
      instagramConfirmationCard: encodeInstagramConfirmationCard({
        title: "Clínica Bela Vida",
        subtitle: "amanhã (05/09) às 15h · Av. Paulista, 1000",
      }),
      createdAt: new Date("2026-10-09T10:00:00.000Z"),
      scheduledFor: new Date("2026-10-09T10:00:02.000Z"),
      conversation: {
        lead: { phone: null, igScopedId: "ig-scoped-1" },
        clinic: {
          whatsappInstanceName: null,
          instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
        },
      },
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    sendingClaims = new Set();
    messageUpdateManyMock.mockImplementation(async (args: { where?: { id?: string }; data?: Record<string, unknown> }) => {
      const id = args?.where?.id;
      if (args?.data?.status === "SENDING") {
        if (!id || sendingClaims.has(id)) return { count: 0 };
        sendingClaims.add(id);
        return { count: 1 };
      }
      return { count: 1 };
    });
    messageUpdateMock.mockResolvedValue({});
    conversationFindUniqueMock.mockResolvedValue({ status: "ACTIVE" });
  });

  it("instagramConfirmationCard preenchido (dado legado), mesmo que a Graph API aceitasse o cartão: NUNCA tenta — manda message.content como texto normal direto", async () => {
    const card = buildConfirmationCardMessage();
    messageFindManyMock.mockResolvedValueOnce([card]);
    // Mesmo mockado pra "aceitar", nunca deveria ser chamado — a asserção
    // abaixo (not.toHaveBeenCalled) é o que importa de verdade aqui.
    sendInstagramGenericTemplateCardMock.mockResolvedValue({ messageId: "ig-confirm-msg-1" });
    sendInstagramMessageMock.mockResolvedValue({ messageId: "ig-confirm-text-1" });

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(result.failed).toBe(0);
    expect(sendInstagramGenericTemplateCardMock).not.toHaveBeenCalled();
    expect(sendInstagramMessageMock).toHaveBeenCalledWith(expect.objectContaining({ text: card.content }));
    expect(sendInstagramMessageMock).toHaveBeenCalledTimes(1);
  });

  it("instagramConfirmationCard corrompido (JSON inválido) também cai pro fallback em texto, sem lançar", async () => {
    const card = buildConfirmationCardMessage({ instagramConfirmationCard: "{ json inválido" });
    messageFindManyMock.mockResolvedValueOnce([card]);
    sendInstagramMessageMock.mockResolvedValue({ messageId: "ig-confirm-fallback-2" });

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(result.failed).toBe(0);
    expect(sendInstagramGenericTemplateCardMock).not.toHaveBeenCalled();
    expect(sendInstagramMessageMock).toHaveBeenCalledWith(expect.objectContaining({ text: card.content }));
  });
});

// Confirmação de agendamento por WHATSAPP — ver
// Message.isAppointmentConfirmation/maybeSendWhatsappConfirmation,
// conversation-pipeline.ts: até 3 tentativas com backoff crescente antes
// de desistir, nunca um reenvio além dessas 3 ("nunca em loop"). Follow-up
// (mesmo canal WHATSAPP, SEM essa marca) precisa continuar com o
// comportamento de sempre — uma tentativa só, sem retry — como prova de
// que esta mudança não alterou Follow-up.
describe("dispatchDueMessages — confirmação de agendamento por WhatsApp (retry)", () => {
  let sendingClaims: Set<string>;

  function buildWhatsappMessage(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      id: "msg-whatsapp-confirm-1",
      conversationId: "conv-1",
      channel: "WHATSAPP",
      sender: "AI",
      content: "Oi, Maria! Seu horário na Clínica Bela Vida está confirmado para amanhã às 15h.",
      mediaUrl: null,
      pendingAttendanceStep: null,
      clinicContactCard: null,
      instagramConfirmationCard: null,
      isAppointmentConfirmation: true,
      createdAt: new Date("2026-10-09T10:00:00.000Z"),
      scheduledFor: new Date("2026-10-09T10:00:00.000Z"),
      conversation: {
        lead: { phone: "5511987654321", igScopedId: "ig-scoped-1" },
        clinic: {
          whatsappInstanceName: "clinic-instance",
          instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
        },
      },
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    sendingClaims = new Set();
    messageUpdateManyMock.mockImplementation(async (args: { where?: { id?: string }; data?: Record<string, unknown> }) => {
      const id = args?.where?.id;
      if (args?.data?.status === "SENDING") {
        if (!id || sendingClaims.has(id)) return { count: 0 };
        sendingClaims.add(id);
        return { count: 1 };
      }
      return { count: 1 };
    });
    messageUpdateMock.mockResolvedValue({});
    conversationUpdateMock.mockResolvedValue({});
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("falha 2x e sucede na 3ª tentativa — backoff crescente (500ms, depois 1000ms), termina SENT", async () => {
    const message = buildWhatsappMessage();
    messageFindManyMock.mockResolvedValueOnce([message]);
    sendWhatsappMessageMock
      .mockRejectedValueOnce(new Error("Evolution API: timeout"))
      .mockRejectedValueOnce(new Error("Evolution API: timeout de novo"))
      .mockResolvedValueOnce(undefined);

    const promise = dispatchDueMessages();
    await vi.advanceTimersByTimeAsync(2000);
    const result = await promise;

    expect(result.sent).toBe(1);
    expect(result.failed).toBe(0);
    expect(sendWhatsappMessageMock).toHaveBeenCalledTimes(3);
    expect(messageUpdateMock).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "SENT" }) }));
  });

  it("esgota as 3 tentativas: marca FAILED, loga o erro, sem nenhum reenvio além dessas 3 (nunca em loop)", async () => {
    const message = buildWhatsappMessage();
    messageFindManyMock.mockResolvedValueOnce([message]);
    sendWhatsappMessageMock.mockRejectedValue(new Error("Evolution API: fora do ar"));

    const promise = dispatchDueMessages();
    await vi.advanceTimersByTimeAsync(5000);
    const result = await promise;

    expect(result.sent).toBe(0);
    expect(result.failed).toBe(1);
    expect(sendWhatsappMessageMock).toHaveBeenCalledTimes(3);
    expect(messageUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "FAILED", failReason: expect.stringContaining("fora do ar") }) })
    );
  });

  it("Follow-up (mesmo canal WHATSAPP, sem isAppointmentConfirmation): continua falhando já na 1ª tentativa, SEM retry — comportamento de sempre, intocado", async () => {
    const message = buildWhatsappMessage({ isAppointmentConfirmation: false, sender: "SYSTEM" });
    messageFindManyMock.mockResolvedValueOnce([message]);
    sendWhatsappMessageMock.mockRejectedValue(new Error("Evolution API: erro qualquer"));

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(0);
    expect(result.failed).toBe(1);
    expect(sendWhatsappMessageMock).toHaveBeenCalledTimes(1);
    expect(messageUpdateMock).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }));
  });
});

// Causa raiz real investigada: envio de WhatsApp falhando (404 "Application
// not found" — instância quebrada na Evolution, ver EvolutionInstanceNotFoundError
// em whatsapp.ts) enquanto a tela de Conexões continuava mostrando
// "Conectado", porque o status ali vem de /instance/connectionState — um
// endpoint DIFERENTE do de envio, que pode responder "open" pra essa MESMA
// instância quebrada. Estes testes provam que, agora, o próprio envio que
// falhou corrige Clinic.whatsappStatus na hora (nunca precisa de retry nem
// de alguém reabrir a tela pra isso acontecer).
describe("dispatchDueMessages — instância da Evolution quebrada corrige Clinic.whatsappStatus na hora", () => {
  let sendingClaims: Set<string>;

  function buildWhatsappMessage(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      id: "msg-whatsapp-ghost-1",
      conversationId: "conv-1",
      channel: "WHATSAPP",
      sender: "AI",
      content: "Oi, Maria! Seu horário na Clínica Bela Vida está confirmado para amanhã às 15h.",
      mediaUrl: null,
      pendingAttendanceStep: null,
      clinicContactCard: null,
      instagramConfirmationCard: null,
      isAppointmentConfirmation: true,
      createdAt: new Date("2026-10-09T10:00:00.000Z"),
      scheduledFor: new Date("2026-10-09T10:00:00.000Z"),
      conversation: {
        clinicId: "clinic-1",
        lead: { phone: "5511987654321", igScopedId: "ig-scoped-1" },
        clinic: {
          id: "clinic-1",
          whatsappInstanceName: "clinica-demo",
          instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
        },
      },
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    sendingClaims = new Set();
    messageUpdateManyMock.mockImplementation(async (args: { where?: { id?: string }; data?: Record<string, unknown> }) => {
      const id = args?.where?.id;
      if (args?.data?.status === "SENDING") {
        if (!id || sendingClaims.has(id)) return { count: 0 };
        sendingClaims.add(id);
        return { count: 1 };
      }
      return { count: 1 };
    });
    messageUpdateMock.mockResolvedValue({});
    conversationUpdateMock.mockResolvedValue({});
    clinicUpdateMock.mockResolvedValue({});
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("confirmação de agendamento (com retry): instância quebrada NUNCA insiste 3x (não é transitório) e corrige o status na 1ª falha", async () => {
    const message = buildWhatsappMessage();
    messageFindManyMock.mockResolvedValueOnce([message]);
    sendWhatsappMessageMock.mockRejectedValue(new EvolutionInstanceNotFoundError("clinica-demo"));

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(0);
    expect(result.failed).toBe(1);
    expect(sendWhatsappMessageMock).toHaveBeenCalledTimes(1); // sem retry — não é transitório
    expect(messageUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "FAILED", failReason: expect.stringContaining("não existe") }) })
    );
    expect(clinicUpdateMock).toHaveBeenCalledWith({
      where: { id: "clinic-1" },
      data: { whatsappStatus: "close", whatsappStatusCheckedAt: expect.any(Date) },
    });
  });

  it("Follow-up por WhatsApp (sem retry, de sempre): instância quebrada também corrige o status", async () => {
    const message = buildWhatsappMessage({ isAppointmentConfirmation: false, sender: "SYSTEM" });
    messageFindManyMock.mockResolvedValueOnce([message]);
    sendWhatsappMessageMock.mockRejectedValue(new EvolutionInstanceNotFoundError("clinica-demo"));

    const result = await dispatchDueMessages();

    expect(result.failed).toBe(1);
    expect(sendWhatsappMessageMock).toHaveBeenCalledTimes(1);
    expect(clinicUpdateMock).toHaveBeenCalledWith({
      where: { id: "clinic-1" },
      data: { whatsappStatus: "close", whatsappStatusCheckedAt: expect.any(Date) },
    });
  });

  it("qualquer OUTRA falha (ex.: fora do ar passageiro): nunca toca em Clinic.whatsappStatus — só a instância quebrada corrige", async () => {
    const message = buildWhatsappMessage({ isAppointmentConfirmation: false, sender: "SYSTEM" });
    messageFindManyMock.mockResolvedValueOnce([message]);
    sendWhatsappMessageMock.mockRejectedValue(new Error("Evolution API: fora do ar"));

    const result = await dispatchDueMessages();

    expect(result.failed).toBe(1);
    expect(clinicUpdateMock).not.toHaveBeenCalled();
  });
});

// Decisão de produto: confirmação de agendamento sai SÓ por WhatsApp (ver
// INSTAGRAM_CONFIRMATION_CARD_ENABLED, conversation-pipeline.ts) — estes
// testes provam, no nível que importa de verdade (o despacho real), que
// uma falha da confirmação por WhatsApp nunca gera NENHUMA chamada do
// lado do Instagram (nem cartão, nem texto de fallback) — não existe mais
// nenhum código que reaja ao resultado do WhatsApp criando algo no
// Instagram.
describe("dispatchDueMessages — confirmação de agendamento é só por WhatsApp (falha não gera nada no Instagram)", () => {
  let sendingClaims: Set<string>;

  function buildWhatsappOnlyMessage(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      id: "msg-whatsapp-fail",
      conversationId: "conv-1",
      channel: "WHATSAPP",
      sender: "AI",
      content: "Oi, Maria! Seu horário na Clínica Bela Vida está confirmado para amanhã às 15h.",
      mediaUrl: null,
      pendingAttendanceStep: null,
      clinicContactCard: null,
      instagramConfirmationCard: null,
      isAppointmentConfirmation: true,
      createdAt: new Date("2026-10-09T10:00:00.000Z"),
      scheduledFor: new Date("2026-10-09T10:00:00.000Z"),
      conversation: {
        lead: { phone: "5511987654321", igScopedId: "ig-scoped-1" },
        clinic: {
          whatsappInstanceName: "clinic-instance",
          instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
        },
      },
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    sendingClaims = new Set();
    messageUpdateManyMock.mockImplementation(async (args: { where?: { id?: string }; data?: Record<string, unknown> }) => {
      const id = args?.where?.id;
      if (args?.data?.status === "SENDING") {
        if (!id || sendingClaims.has(id)) return { count: 0 };
        sendingClaims.add(id);
        return { count: 1 };
      }
      return { count: 1 };
    });
    messageUpdateMock.mockResolvedValue({});
    conversationUpdateMock.mockResolvedValue({});
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("WhatsApp esgota as 3 tentativas e falha: ZERO chamadas do lado do Instagram (nem cartão, nem texto)", async () => {
    const message = buildWhatsappOnlyMessage();
    messageFindManyMock.mockResolvedValueOnce([message]);
    sendWhatsappMessageMock.mockRejectedValue(new Error("Evolution API: fora do ar"));

    const promise = dispatchDueMessages();
    await vi.advanceTimersByTimeAsync(5000);
    const result = await promise;

    expect(result.sent).toBe(0);
    expect(result.failed).toBe(1);
    expect(sendInstagramMessageMock).not.toHaveBeenCalled();
    expect(sendInstagramGenericTemplateCardMock).not.toHaveBeenCalled();
    expect(messageUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "msg-whatsapp-fail" }, data: expect.objectContaining({ status: "FAILED" }) })
    );
  });

  it("clínica sem WhatsApp conectado (falha imediata, sem retry): também ZERO chamadas do lado do Instagram", async () => {
    const message = buildWhatsappOnlyMessage({
      conversation: {
        lead: { phone: "5511987654321", igScopedId: "ig-scoped-1" },
        clinic: { whatsappInstanceName: null, instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" } },
      },
    });
    messageFindManyMock.mockResolvedValueOnce([message]);

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(0);
    expect(result.failed).toBe(1);
    expect(sendWhatsappMessageMock).not.toHaveBeenCalled();
    expect(sendInstagramMessageMock).not.toHaveBeenCalled();
    expect(sendInstagramGenericTemplateCardMock).not.toHaveBeenCalled();
    expect(messageUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "msg-whatsapp-fail" },
        data: expect.objectContaining({ status: "FAILED", failReason: "Clínica sem WhatsApp conectado." }),
      })
    );
  });
});

// Pedido explícito: depois de reconectar o Instagram, dar um jeito de
// reenviar uma mensagem que falhou por sessão expirada — só dentro da
// janela de mensagens da Meta (24h desde a última mensagem do LEAD),
// senão reenviar só falharia de novo com outro erro da Graph API (ver
// resendFailedMessageAction, dispatch-status/actions.ts).
describe("canResendFailedMessage", () => {
  const NOW = new Date("2026-11-14T12:00:00Z");

  it("lead nunca mandou mensagem (lastLeadMessageAt null): não pode reenviar", () => {
    expect(canResendFailedMessage(null, NOW)).toBe(false);
  });

  it("última mensagem do lead há menos de 24h: pode reenviar", () => {
    const lastLeadMessageAt = new Date(NOW.getTime() - (META_MESSAGING_WINDOW_MS - 60 * 60 * 1000));
    expect(canResendFailedMessage(lastLeadMessageAt, NOW)).toBe(true);
  });

  it("exatamente no limiar de 24h: ainda pode (<=, não só <)", () => {
    const lastLeadMessageAt = new Date(NOW.getTime() - META_MESSAGING_WINDOW_MS);
    expect(canResendFailedMessage(lastLeadMessageAt, NOW)).toBe(true);
  });

  it("última mensagem do lead há mais de 24h: NÃO pode reenviar — janela da Meta já passou", () => {
    const lastLeadMessageAt = new Date(NOW.getTime() - (META_MESSAGING_WINDOW_MS + 60 * 60 * 1000));
    expect(canResendFailedMessage(lastLeadMessageAt, NOW)).toBe(false);
  });
});

// Mensagem de endereço (📍 + Google Maps + Waze, ver clinic-location.ts)
// como ÚLTIMO elo da sequência de confirmação de presença.
describe("dispatchDueMessages — mensagem de endereço como último elo da sequência", () => {
  const ADDRESS_TEXT = "📍 Av. Paulista, 1578\nGoogle Maps: https://maps.app.goo.gl/x\nWaze: https://waze.com/ul?ll=-23.5,-46.6&navigate=yes";

  function buildFinalWithAddress() {
    return buildMessage({
      id: "msg-final-1",
      content: FINAL_TEXT,
      pendingAttendanceStep: encodePendingAttendanceStep({
        next: "attendance",
        remaining: ["address"],
        mediaUrl: null,
        tipText: TIP_TEXT,
        finalText: FINAL_TEXT,
        addressText: ADDRESS_TEXT,
        appointmentId: APPOINTMENT_ID,
        scheduledAtMs: SCHEDULED_AT_MS,
      }),
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    const claimed = new Set<string>();
    messageUpdateManyMock.mockImplementation(async (args: { where?: { id?: string }; data?: Record<string, unknown> }) => {
      const key = `${args?.where?.id}:${args?.data?.status === "SENDING" ? "s" : "p"}`;
      if (claimed.has(key)) return { count: 0 };
      claimed.add(key);
      return { count: 1 };
    });
    messageCreateMock.mockImplementation(async (args: { data: Record<string, unknown> }) => ({ id: "created-1", ...args.data }));
    conversationFindUniqueMock.mockResolvedValue({ status: "ACTIVE" });
    appointmentFindUniqueMock.mockResolvedValue({ status: "SCHEDULED", scheduledAt: new Date(SCHEDULED_AT_MS) });
    sendInstagramMessageMock.mockResolvedValue({ messageId: "ig-msg-1" });
    messageUpdateMock.mockResolvedValue({});
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("frase final enviada cria a mensagem de endereço (10s depois), depois de reivindicar a trava", async () => {
    claimAddressMessageMock.mockResolvedValue(true);
    messageFindManyMock.mockResolvedValueOnce([buildFinalWithAddress()]);

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(claimAddressMessageMock).toHaveBeenCalledWith(expect.anything(), {
      appointmentId: APPOINTMENT_ID,
      conversationId: "conv-1",
      content: ADDRESS_TEXT,
      now: expect.any(Date),
    });
    expect(messageCreateMock).toHaveBeenCalledTimes(1);
    const createCall = messageCreateMock.mock.calls[0]![0];
    expect(createCall.data.content).toBe(ADDRESS_TEXT);
    expect(createCall.data.mediaUrl).toBeUndefined();
    expect(createCall.data.pendingAttendanceStep).toBeNull();
    const sentAt: Date = messageUpdateMock.mock.calls[0]![0].data.sentAt;
    expect(createCall.data.scheduledFor.getTime()).toBe(sentAt.getTime() + 10_000);
  });

  it("trava recusada (já enviado, mesma mensagem na conversa ou fora da janela de 24h): não cria nada", async () => {
    claimAddressMessageMock.mockResolvedValue(false);
    messageFindManyMock.mockResolvedValueOnce([buildFinalWithAddress()]);

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(messageCreateMock).not.toHaveBeenCalled();
  });

  it("remarcado no meio da sequência: pula a frase final (dia errado) mas ainda manda o endereço", async () => {
    claimAddressMessageMock.mockResolvedValue(true);
    appointmentFindUniqueMock.mockResolvedValue({ status: "SCHEDULED", scheduledAt: new Date(SCHEDULED_AT_MS + 86_400_000) });
    messageFindManyMock.mockResolvedValueOnce([
      buildMessage({
        id: "msg-tip-2",
        content: TIP_TEXT,
        pendingAttendanceStep: encodePendingAttendanceStep({
          next: "attendance",
          remaining: ["final", "address"],
          mediaUrl: null,
          tipText: TIP_TEXT,
          finalText: FINAL_TEXT,
          addressText: ADDRESS_TEXT,
          appointmentId: APPOINTMENT_ID,
          scheduledAtMs: SCHEDULED_AT_MS,
        }),
      }),
    ]);

    await dispatchDueMessages();

    expect(messageCreateMock).toHaveBeenCalledTimes(1);
    expect(messageCreateMock.mock.calls[0]![0].data.content).toBe(ADDRESS_TEXT);
  });

  it("cafezinho com endereço depois da final: cria a final levando o endereço como próximo elo", async () => {
    messageFindManyMock.mockResolvedValueOnce([
      buildMessage({
        id: "msg-tip-3",
        content: TIP_TEXT,
        pendingAttendanceStep: encodePendingAttendanceStep({
          next: "attendance",
          remaining: ["final", "address"],
          mediaUrl: null,
          tipText: TIP_TEXT,
          finalText: FINAL_TEXT,
          addressText: ADDRESS_TEXT,
          appointmentId: APPOINTMENT_ID,
          scheduledAtMs: SCHEDULED_AT_MS,
        }),
      }),
    ]);

    await dispatchDueMessages();

    const createCall = messageCreateMock.mock.calls[0]![0];
    expect(createCall.data.content).toBe(FINAL_TEXT);
    expect(JSON.parse(createCall.data.pendingAttendanceStep)).toMatchObject({ remaining: ["address"], addressText: ADDRESS_TEXT });
    expect(claimAddressMessageMock).not.toHaveBeenCalled();
  });
});

describe("dispatchDueMessages — cartão do endereço (Instagram) e localização (WhatsApp)", () => {
  let sendingClaims: Set<string>;
  const CARD = {
    title: "Av. Paulista, 1578, Bela Vista, São Paulo - SP, 01310-200",
    buttons: [
      { title: "Abrir no Google Maps", url: "https://maps.app.goo.gl/x" },
      { title: "Abrir no Waze", url: "https://waze.com/ul?ll=-23.561414,-46.655881&navigate=yes" },
    ],
  };
  const LOCATION = { latitude: -23.561414, longitude: -46.655881, name: "Clínica Demo", address: "Av. Paulista, 1578" };

  function buildMessage(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      id: "msg-addr-1",
      conversationId: "conv-1",
      channel: "INSTAGRAM",
      sender: "SYSTEM",
      content: "📍 Av. Paulista, 1578\nGoogle Maps: https://vexoia.com.br/m/clinic-1",
      mediaUrl: null,
      pendingAttendanceStep: null,
      clinicContactCard: null,
      instagramConfirmationCard: null,
      addressCard: JSON.stringify(CARD),
      whatsappLocation: null,
      isAppointmentConfirmation: false,
      createdAt: new Date("2026-12-14T10:00:00.000Z"),
      scheduledFor: new Date("2026-12-14T10:00:00.000Z"),
      conversation: {
        lead: { phone: "21998223038", igScopedId: "ig-scoped-1" },
        clinic: {
          whatsappInstanceName: "demo-vexo",
          instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
        },
      },
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    sendingClaims = new Set();
    messageUpdateManyMock.mockImplementation(async (args: { where?: { id?: string }; data?: Record<string, unknown> }) => {
      const id = args?.where?.id;
      if (args?.data?.status === "SENDING") {
        if (!id || sendingClaims.has(id)) return { count: 0 };
        sendingClaims.add(id);
        return { count: 1 };
      }
      return { count: 1 };
    });
    messageUpdateMock.mockResolvedValue({});
    conversationUpdateMock.mockResolvedValue({});
    conversationFindUniqueMock.mockResolvedValue({ status: "ACTIVE" });
  });

  it("Instagram aceita o cartão: título + 2 botões, nenhum texto extra, sem plano B registrado", async () => {
    messageFindManyMock.mockResolvedValueOnce([buildMessage()]);
    sendInstagramGenericTemplateCardMock.mockResolvedValue({ messageId: "ig-1" });

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(sendInstagramGenericTemplateCardMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: CARD.title, buttons: CARD.buttons, recipientIgScopedId: "ig-scoped-1" })
    );
    expect(sendInstagramMessageMock).not.toHaveBeenCalled();
    const sentUpdate = messageUpdateMock.mock.calls.find((c) => c[0].data.status === "SENT")![0];
    expect(sentUpdate.data.fallbackReason).toBeUndefined();
  });

  it("Instagram recusa o cartão: vai o texto com links curtos e o motivo fica gravado (tela Status)", async () => {
    messageFindManyMock.mockResolvedValueOnce([buildMessage()]);
    sendInstagramGenericTemplateCardMock.mockRejectedValue(new Error("(#100) template not supported"));
    sendInstagramMessageMock.mockResolvedValue({ messageId: "ig-2" });

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(sendInstagramMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({ text: "📍 Av. Paulista, 1578\nGoogle Maps: https://vexoia.com.br/m/clinic-1" })
    );
    const sentUpdate = messageUpdateMock.mock.calls.find((c) => c[0].data.status === "SENT")![0];
    expect(sentUpdate.data.fallbackReason).toMatch(/Cartão do endereço recusado.*template not supported/);
  });

  it("WhatsApp: manda a localização nativa (pino), sem texto", async () => {
    messageFindManyMock.mockResolvedValueOnce([
      buildMessage({ channel: "WHATSAPP", addressCard: null, whatsappLocation: JSON.stringify(LOCATION) }),
    ]);
    sendWhatsappLocationMock.mockResolvedValue(undefined);

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(sendWhatsappLocationMock).toHaveBeenCalledWith("demo-vexo", "21998223038", LOCATION);
    expect(sendWhatsappMessageMock).not.toHaveBeenCalled();
  });

  it("WhatsApp: Evolution recusa a localização — vai o texto curto e o motivo fica gravado", async () => {
    messageFindManyMock.mockResolvedValueOnce([
      buildMessage({ channel: "WHATSAPP", addressCard: null, whatsappLocation: JSON.stringify(LOCATION) }),
    ]);
    sendWhatsappLocationMock.mockRejectedValue(new Error("Falha ao enviar localização via Evolution API (404): Not Found"));
    sendWhatsappMessageMock.mockResolvedValue(undefined);

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(sendWhatsappMessageMock).toHaveBeenCalledWith("demo-vexo", "21998223038", buildMessage().content);
    const sentUpdate = messageUpdateMock.mock.calls.find((c) => c[0].data.status === "SENT")![0];
    expect(sentUpdate.data.fallbackReason).toMatch(/Localização recusada pelo WhatsApp/);
  });
});

describe("dispatchDueMessages — WhatsApp oficial por modelo", () => {
  function buildCloudMessage(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      id: "msg-cloud-1",
      conversationId: "conv-1",
      channel: "WHATSAPP",
      sender: "AI",
      content: "Olá, Maria. Seu agendamento...",
      mediaUrl: null,
      pendingAttendanceStep: null,
      clinicContactCard: null,
      instagramConfirmationCard: null,
      isAppointmentConfirmation: true,
      whatsappTemplate: JSON.stringify({ name: "vexo_confirmacao_agendamento", params: { nome: "Maria" } }),
      createdAt: new Date("2026-10-09T10:00:00.000Z"),
      scheduledFor: new Date("2026-10-09T10:00:00.000Z"),
      conversation: {
        lead: { phone: "5511987654321", igScopedId: "ig-scoped-1" },
        clinic: {
          id: "clinic-1",
          whatsappInstanceName: "clinic-instance",
          instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
          whatsappCloudAccount: { phoneNumberId: "pn-1", accessTokenEnc: "enc" },
        },
      },
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    messageUpdateManyMock.mockResolvedValue({ count: 1 });
    messageUpdateMock.mockResolvedValue({});
    conversationUpdateMock.mockResolvedValue({});
  });

  it("envia só pelo oficial (nunca pela Evolution) e guarda o id da Meta", async () => {
    messageFindManyMock.mockResolvedValueOnce([buildCloudMessage()]);
    sendCloudTemplateMessageMock.mockResolvedValueOnce({ waMessageId: "wamid.1" });

    const result = await dispatchDueMessages();

    expect(result.sent).toBe(1);
    expect(sendWhatsappMessageMock).not.toHaveBeenCalled();
    expect(sendCloudTemplateMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({ phoneNumberId: "pn-1" }),
      "5511987654321",
      expect.objectContaining({ name: "vexo_confirmacao_agendamento" })
    );
    expect(messageUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "SENT", waMessageId: "wamid.1" }) })
    );
  });

  it("aviso ao vendedor vai pro número do modelo, não pro lead, e não mexe na conversa", async () => {
    messageFindManyMock.mockResolvedValueOnce([
      buildCloudMessage({
        sender: "SYSTEM",
        isAppointmentConfirmation: false,
        whatsappTemplate: JSON.stringify({ name: "vexo_aviso_lead", params: {}, to: "5511911112222" }),
      }),
    ]);
    sendCloudTemplateMessageMock.mockResolvedValueOnce({ waMessageId: "wamid.2" });

    await dispatchDueMessages();

    expect(sendCloudTemplateMessageMock).toHaveBeenCalledWith(expect.anything(), "5511911112222", expect.anything());
    expect(conversationUpdateMock).not.toHaveBeenCalled();
  });

  it("falha: uma tentativa só, FAILED com o motivo da Meta, sem cair pra Evolution", async () => {
    messageFindManyMock.mockResolvedValueOnce([buildCloudMessage()]);
    sendCloudTemplateMessageMock.mockRejectedValueOnce(new Error("Template does not exist (código 132001)"));

    const result = await dispatchDueMessages();

    expect(result.failed).toBe(1);
    expect(sendCloudTemplateMessageMock).toHaveBeenCalledTimes(1);
    expect(sendWhatsappMessageMock).not.toHaveBeenCalled();
    expect(messageUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED", failReason: expect.stringContaining("132001") }),
      })
    );
  });

  it("oficial desconectado depois de enfileirar: FAILED com motivo, sem enviar por nenhum canal", async () => {
    const message = buildCloudMessage();
    (message.conversation.clinic as { whatsappCloudAccount: unknown }).whatsappCloudAccount = null;
    messageFindManyMock.mockResolvedValueOnce([message]);

    await dispatchDueMessages();

    expect(sendCloudTemplateMessageMock).not.toHaveBeenCalled();
    expect(sendWhatsappMessageMock).not.toHaveBeenCalled();
    expect(messageUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "FAILED", failReason: expect.stringContaining("desconectado") }) })
    );
  });
});
