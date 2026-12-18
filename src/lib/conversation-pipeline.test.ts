import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";

// Mocks minimalistas pra TODA a árvore de dependências de conversation-pipeline.ts
// (módulo grande, com muitas integrações externas) — só as duas peças que
// buildAvailabilityCheck realmente usa (checkAvailability e
// prisma.appointment.findFirst) recebem uma implementação de verdade; o
// resto vira `{}` só pra evitar que o arquivo real (com dependências
// pesadas, ex. googleapis via google-calendar.ts) seja carregado.
const checkAvailabilityMock = vi.fn();
vi.mock("@/lib/google-calendar", () => ({
  checkAvailability: (...args: unknown[]) => checkAvailabilityMock(...args),
  createCalendarEvent: vi.fn(),
  updateCalendarEvent: vi.fn(),
  updateCalendarEventDescription: vi.fn(),
  getRawBusyPeriods: vi.fn(),
}));

const appointmentFindFirstMock = vi.fn();
const appointmentFindManyMock = vi.fn();
const appointmentFindUniqueMock = vi.fn();
const appointmentUpdateManyMock = vi.fn();
const appointmentCreateMock = vi.fn();
const appointmentUpdateMock = vi.fn();
const clinicFindUniqueMock = vi.fn();
const conversationFindUniqueMock = vi.fn();
const conversationFindManyMock = vi.fn();
const conversationUpdateMock = vi.fn();
const conversationUpdateManyMock = vi.fn();
const leadFindUniqueMock = vi.fn();
const messageCreateMock = vi.fn();
const messageFindFirstMock = vi.fn();
const messageFindManyMock = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    // Sem WhatsApp oficial nos testes daqui: avisos seguem pela Evolution.
    whatsappCloudAccount: { findUnique: async () => null },
    appointment: {
      findFirst: (...args: unknown[]) => appointmentFindFirstMock(...args),
      findMany: (...args: unknown[]) => appointmentFindManyMock(...args),
      findUnique: (...args: unknown[]) => appointmentFindUniqueMock(...args),
      updateMany: (...args: unknown[]) => appointmentUpdateManyMock(...args),
      create: (...args: unknown[]) => appointmentCreateMock(...args),
      update: (...args: unknown[]) => appointmentUpdateMock(...args),
    },
    clinic: { findUnique: (...args: unknown[]) => clinicFindUniqueMock(...args) },
    conversation: {
      findUnique: (...args: unknown[]) => conversationFindUniqueMock(...args),
      findMany: (...args: unknown[]) => conversationFindManyMock(...args),
      update: (...args: unknown[]) => conversationUpdateMock(...args),
      updateMany: (...args: unknown[]) => conversationUpdateManyMock(...args),
    },
    lead: { findUnique: (...args: unknown[]) => leadFindUniqueMock(...args) },
    message: {
      create: (...args: unknown[]) => messageCreateMock(...args),
      findFirst: (...args: unknown[]) => messageFindFirstMock(...args),
      findMany: (...args: unknown[]) => messageFindManyMock(...args),
    },
    // Forma em array (a de sempre) e forma callback (usada pela mensagem
    // de endereço, maybeSendInstagramAddressMessage) — o "tx" é o mesmo
    // conjunto de mocks.
    $transaction: (arg: unknown) => {
      if (typeof arg === "function") {
        return arg({
          appointment: {
            findUnique: (...args: unknown[]) => appointmentFindUniqueMock(...args),
            updateMany: (...args: unknown[]) => appointmentUpdateManyMock(...args),
          },
          message: {
            create: (...args: unknown[]) => messageCreateMock(...args),
            findFirst: (...args: unknown[]) => messageFindFirstMock(...args),
          },
        });
      }
      return Promise.all(arg as Promise<unknown>[]);
    },
  },
}));

const claimAddressMessageMock = vi.fn();
vi.mock("@/lib/clinic-location", async () => {
  const actual = await vi.importActual<typeof import("@/lib/clinic-location")>("@/lib/clinic-location");
  return { ...actual, claimAddressMessage: (...args: unknown[]) => claimAddressMessageMock(...args) };
});

const classifyAttendanceReplyMock = vi.fn();
const classifySellerTransferReplyMock = vi.fn();
vi.mock("@/lib/anthropic", () => ({
  classifyAttendanceReply: (...args: unknown[]) => classifyAttendanceReplyMock(...args),
  classifySellerTransferReply: (...args: unknown[]) => classifySellerTransferReplyMock(...args),
}));
vi.mock("@/lib/conversation-context", () => ({}));
vi.mock("@/lib/instagram", () => ({}));
vi.mock("@/lib/lead-profile-picture-backfill", () => ({}));
vi.mock("@/lib/crypto", () => ({}));
vi.mock("@/lib/scheduler", () => ({}));
vi.mock("@/lib/default-prompt", () => ({}));
// formatBrazilianPhoneForDisplay é usada de verdade por
// buildCalendarEventDescription (testada abaixo) — importActual mantém a
// implementação real (pura, sem I/O) em vez de `{}`, que faria
// buildCalendarEventDescription quebrar ao chamar uma função inexistente.
const sendWhatsappMessageMock = vi.fn();
vi.mock("@/lib/whatsapp", async () => {
  const actual = await vi.importActual<typeof import("@/lib/whatsapp")>("@/lib/whatsapp");
  return {
    formatBrazilianPhoneForDisplay: actual.formatBrazilianPhoneForDisplay,
    // validateBrazilianPhone é pura (sem I/O) e usada de verdade por
    // resolveClinicWhatsappLink, testada abaixo — mesmo motivo de manter
    // formatBrazilianPhoneForDisplay real, acima.
    validateBrazilianPhone: actual.validateBrazilianPhone,
    // formatDateTimeLabel é pura (sem I/O) e usada de verdade por
    // buildInstagramConfirmationCardSubtitle, testada abaixo.
    formatDateTimeLabel: actual.formatDateTimeLabel,
    encodeWhatsappLocation: actual.encodeWhatsappLocation,
    formatAppointmentConfirmationMessage: actual.formatAppointmentConfirmationMessage,
    // formatQualifiedLeadAlert é pura (sem I/O) e usada de verdade por
    // processSellerTransferTimeouts, testada abaixo (sendQualifiedLeadAlert
    // monta o texto de verdade). sendWhatsappMessage faz I/O de rede —
    // mockada, nunca chama a Evolution API de verdade num teste.
    formatQualifiedLeadAlert: actual.formatQualifiedLeadAlert,
    sendWhatsappMessage: (...args: unknown[]) => sendWhatsappMessageMock(...args),
  };
});
const getFollowUpWindowSettingsMock = vi.fn();
vi.mock("@/lib/follow-up", () => ({
  getFollowUpWindowSettings: (...args: unknown[]) => getFollowUpWindowSettingsMock(...args),
}));
vi.mock("@/lib/chat-history", () => ({ toChatHistory: vi.fn() }));
vi.mock("@/lib/result-photo-message", () => ({}));
vi.mock("@/lib/loop-guard", () => ({}));

import {
  buildAvailabilityCheck,
  isSlotFreeIgnoringOwnAppointment,
  buildCalendarEventDescription,
  fireAttendanceConfirmationSequence,
  maybeSendInstagramAddressMessage,
  ADDRESS_AFTER_BOOKING_MAX_AGE_MS,
  findReschedulableAppointment,
  buildWhatsappClinicLocation,
  resolveOwnerAlertNumbers,
  buildLeadWhatsappInstruction,
  logAgendaCheck,
  checkPendingAttendanceReply,
  applyAttendanceReplyDecision,
  processAttendanceConfirmationTimeouts,
  resolveClinicWhatsappLink,
  resolveClassifierHistoryCutoff,
  resolveClinicContactCardDecision,
  buildClinicContactContext,
  encodeClinicContactCard,
  decodeClinicContactCard,
  buildClinicContactFallbackText,
  encodeInstagramConfirmationCard,
  decodeInstagramConfirmationCard,
  buildInstagramConfirmationCardSubtitle,
  INSTAGRAM_CONFIRMATION_CARD_ENABLED,
  buildHistoryBackfillRows,
  buildAttendanceSequenceItems,
  attendanceItemContent,
  shouldSuppressAiFarewell,
  buildAttendanceConfirmedContext,
  checkPendingSellerTransferReply,
  applySellerTransferReplyDecision,
  buildSellerTransferConfirmedContext,
  processSellerTransferTimeouts,
  SELLER_TRANSFER_OFFER_EXPIRES_AFTER_MS,
  encodePendingAttendanceStep,
  decodePendingAttendanceStep,
} from "@/lib/conversation-pipeline";

// Bug real corrigido (ver comentário grande em buildAvailabilityCheck):
// qualquer erro de check_availability — incluindo uma falha REAL da API do
// Google (token revogado, 5xx, rede) — virava só `{error: err.message}`
// devolvido pra IA, que podia interpretar isso como "esse horário não está
// disponível" e dizer uma causa inventada ao lead. Estes testes provam que
// uma falha real do Google agora é sinalizada separadamente (via
// onGoogleFailure), com uma mensagem de erro que explicitamente probe a IA
// de tratar isso como indisponibilidade ou confirmação.
describe("buildAvailabilityCheck", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    appointmentFindFirstMock.mockResolvedValue(null);
  });

  it("devolve os slots normalmente quando o Google responde com sucesso", async () => {
    checkAvailabilityMock.mockResolvedValue(["2026-09-19T12:00:00.000Z"]); // 9h Brasília

    const onGoogleFailure = vi.fn();
    const check = buildAvailabilityCheck("clinic-1", "conv-1", onGoogleFailure);
    const result = await check({ dateFromLocal: "2026-09-19T09:00", dateToLocal: "2026-09-19T10:00" });

    expect(onGoogleFailure).not.toHaveBeenCalled();
    expect(result).toEqual({ slots: ["2026-09-19T09:00"] });
  });

  it("falha real do Google (ex: invalid_grant) chama onGoogleFailure e NUNCA diz 'indisponível' — trata como falha de sistema", async () => {
    checkAvailabilityMock.mockRejectedValue(new Error("invalid_grant: Token has been expired or revoked."));

    const onGoogleFailure = vi.fn();
    const check = buildAvailabilityCheck("clinic-1", "conv-1", onGoogleFailure);
    const result = await check({ dateFromLocal: "2026-09-19T09:00", dateToLocal: "2026-09-19T10:00" });

    expect(onGoogleFailure).toHaveBeenCalledTimes(1);
    expect(onGoogleFailure.mock.calls[0]![0]).toContain("invalid_grant");

    expect("error" in result).toBe(true);
    const message = (result as { error: string }).error;
    // A mensagem PRECISA instruir a IA a não fazer nenhuma das duas
    // afirmações (nem "confirmado", nem "indisponível") — é exatamente
    // essa instrução que corrige o bug: antes, o erro genérico levava a IA
    // a inventar "esse horário não está disponível" como causa.
    expect(message).toContain("NÃO diga ao lead");
    expect(message).toContain("confirmado");
    expect(message).toContain("indisponível");
    expect(message).toContain("falha real do sistema");
  });

  it("erro de parsing de data (entrada inválida da IA) NÃO conta como falha do Google — não chama onGoogleFailure", async () => {
    const onGoogleFailure = vi.fn();
    const check = buildAvailabilityCheck("clinic-1", "conv-1", onGoogleFailure);
    const result = await check({ dateFromLocal: "data-invalida", dateToLocal: "2026-09-19T10:00" });

    expect(onGoogleFailure).not.toHaveBeenCalled();
    expect(checkAvailabilityMock).not.toHaveBeenCalled();
    expect("error" in result).toBe(true);
  });

  it("inclui ownAppointmentLocal quando já existe um agendamento ativo desta conversa na mesma janela", async () => {
    checkAvailabilityMock.mockResolvedValue([]);
    appointmentFindFirstMock.mockResolvedValue({
      scheduledAt: new Date("2026-09-19T12:00:00.000Z"), // 9h Brasília
    });

    const check = buildAvailabilityCheck("clinic-1", "conv-1", vi.fn());
    const result = await check({ dateFromLocal: "2026-09-19T09:00", dateToLocal: "2026-09-19T10:00" });

    expect(result).toEqual({ slots: [], ownAppointmentLocal: "2026-09-19T09:00" });
  });

  // Bug real corrigido (caso Mauro Camargo, 06/10 ~19:38): ao reconfirmar
  // um horário específico ("9h fica bom"), o modelo chamou
  // check_availability com dateFromLocal == dateToLocal — um intervalo de
  // largura ZERO, que o Google rejeita com "The specified time range is
  // empty", virando uma falha de sistema (NEEDS_HUMAN) pra um agendamento
  // perfeitamente normal. Os testes abaixo cobrem a correção (estender pra
  // 1h em vez de devolver erro) e a distinção do caso genuinamente
  // inválido (invertido).
  describe("validação de dateFromLocal/dateToLocal", () => {
    it("horário cheio (9h, janela de 1h) — passa normalmente", async () => {
      checkAvailabilityMock.mockResolvedValue([]);
      const check = buildAvailabilityCheck("clinic-1", "conv-1", vi.fn());

      await check({ dateFromLocal: "2026-10-07T09:00", dateToLocal: "2026-10-07T10:00" });

      expect(checkAvailabilityMock).toHaveBeenCalledWith(
        "clinic-1",
        "2026-10-07T12:00:00.000Z",
        "2026-10-07T13:00:00.000Z"
      );
    });

    it("meia hora (janela menor que 1h, mas não-vazia) — passa sem estender", async () => {
      checkAvailabilityMock.mockResolvedValue([]);
      const check = buildAvailabilityCheck("clinic-1", "conv-1", vi.fn());

      await check({ dateFromLocal: "2026-10-07T09:00", dateToLocal: "2026-10-07T09:30" });

      expect(checkAvailabilityMock).toHaveBeenCalledWith(
        "clinic-1",
        "2026-10-07T12:00:00.000Z",
        "2026-10-07T12:30:00.000Z"
      );
    });

    it("fim de dia (17h-18h, borda do horário de funcionamento) — passa normalmente", async () => {
      checkAvailabilityMock.mockResolvedValue([]);
      const check = buildAvailabilityCheck("clinic-1", "conv-1", vi.fn());

      await check({ dateFromLocal: "2026-10-07T17:00", dateToLocal: "2026-10-07T18:00" });

      expect(checkAvailabilityMock).toHaveBeenCalledWith(
        "clinic-1",
        "2026-10-07T20:00:00.000Z",
        "2026-10-07T21:00:00.000Z"
      );
    });

    it("CASO REAL DO BUG — dateFromLocal === dateToLocal (9h == 9h): estende pra 1h e NÃO falha, nunca chama onGoogleFailure", async () => {
      checkAvailabilityMock.mockResolvedValue([]);
      const onGoogleFailure = vi.fn();
      const check = buildAvailabilityCheck("clinic-1", "conv-1", onGoogleFailure);

      const result = await check({ dateFromLocal: "2026-10-07T09:00", dateToLocal: "2026-10-07T09:00" });

      // Antes desta correção, isto chamava o Google com
      // timeMin === timeMax === "2026-10-07T12:00:00.000Z" (intervalo
      // vazio) — agora dateTo é estendido pra dateFrom + 1h.
      expect(checkAvailabilityMock).toHaveBeenCalledWith(
        "clinic-1",
        "2026-10-07T12:00:00.000Z",
        "2026-10-07T13:00:00.000Z"
      );
      expect(onGoogleFailure).not.toHaveBeenCalled();
      expect("error" in result).toBe(false);
    });

    it("invertido (10h -> 9h, sem leitura razoável): devolve erro, NUNCA chama checkAvailability nem onGoogleFailure", async () => {
      const onGoogleFailure = vi.fn();
      const check = buildAvailabilityCheck("clinic-1", "conv-1", onGoogleFailure);

      const result = await check({ dateFromLocal: "2026-10-07T10:00", dateToLocal: "2026-10-07T09:00" });

      expect(checkAvailabilityMock).not.toHaveBeenCalled();
      expect(onGoogleFailure).not.toHaveBeenCalled();
      expect("error" in result).toBe(true);
    });

    it("virada de dia (23h -> 1h do dia seguinte): passa normalmente, ordem preservada na conversão pra UTC", async () => {
      checkAvailabilityMock.mockResolvedValue([]);
      const check = buildAvailabilityCheck("clinic-1", "conv-1", vi.fn());

      await check({ dateFromLocal: "2026-10-07T23:00", dateToLocal: "2026-10-08T01:00" });

      // 23:00 BRT (07/10) = 02:00 UTC (08/10); 01:00 BRT (08/10) = 04:00 UTC (08/10).
      expect(checkAvailabilityMock).toHaveBeenCalledWith(
        "clinic-1",
        "2026-10-08T02:00:00.000Z",
        "2026-10-08T04:00:00.000Z"
      );
    });
  });
});

// Bug real corrigido: remarcar pra um horário que se sobrepõe ao horário
// ATUAL do próprio agendamento desta conversa (ex.: 14:00 -> 14:30) era
// recusado como "não está livre" — o evento antigo ainda está no Google
// (só é movido DEPOIS de passar por esta checagem) e o freebusy não
// distingue "ocupado por mim mesmo" de "ocupado por outra pessoa". Estes
// testes cobrem a função pura extraída de dentro de scheduleAppointment
// (conversation-pipeline.ts) que decide isso.
describe("isSlotFreeIgnoringOwnAppointment", () => {
  it("caso do bug: remarcar de 14:00 pra 14:30 (se sobrepõe ao horário atual do próprio lead) passa a ser considerado livre", () => {
    // Evento atual: 14:00-15:00 (Brasília) = 17:00-18:00 UTC. Novo horário
    // pedido: 14:30-15:30 (Brasília) = 17:30-18:30 UTC. O Google ainda
    // reporta o período antigo (17:00-18:00 UTC) como ocupado — exatamente
    // o próprio evento, ainda não movido.
    const ownWindow = { start: new Date("2026-09-19T17:00:00.000Z"), end: new Date("2026-09-19T18:00:00.000Z") };
    const result = isSlotFreeIgnoringOwnAppointment({
      start: new Date("2026-09-19T17:30:00.000Z"),
      end: new Date("2026-09-19T18:30:00.000Z"),
      rawBusy: [{ start: ownWindow.start.toISOString(), end: ownWindow.end.toISOString() }],
      ownAppointmentWindow: ownWindow,
    });

    expect(result).toBe(true);
  });

  it("horário realmente ocupado por OUTRA pessoa continua sendo recusado, mesmo com um agendamento próprio ativo", () => {
    // Mesmo evento próprio de antes (17:00-18:00 UTC), mas agora existe
    // TAMBÉM um evento de outra pessoa (17:45-18:15 UTC) que colide com o
    // novo horário pedido (17:30-18:30 UTC) — esse período não bate com a
    // janela do próprio agendamento, então continua bloqueando.
    const ownWindow = { start: new Date("2026-09-19T17:00:00.000Z"), end: new Date("2026-09-19T18:00:00.000Z") };
    const result = isSlotFreeIgnoringOwnAppointment({
      start: new Date("2026-09-19T17:30:00.000Z"),
      end: new Date("2026-09-19T18:30:00.000Z"),
      rawBusy: [
        { start: ownWindow.start.toISOString(), end: ownWindow.end.toISOString() },
        { start: "2026-09-19T17:45:00.000Z", end: "2026-09-19T18:15:00.000Z" },
      ],
      ownAppointmentWindow: ownWindow,
    });

    expect(result).toBe(false);
  });

  it("sem ownAppointmentWindow (primeira marcação, sem agendamento ativo), um período ocupado continua bloqueando normalmente", () => {
    const result = isSlotFreeIgnoringOwnAppointment({
      start: new Date("2026-09-19T17:30:00.000Z"),
      end: new Date("2026-09-19T18:30:00.000Z"),
      rawBusy: [{ start: "2026-09-19T17:45:00.000Z", end: "2026-09-19T18:15:00.000Z" }],
    });

    expect(result).toBe(false);
  });

  it("sem nenhum período ocupado na janela, está livre", () => {
    const result = isSlotFreeIgnoringOwnAppointment({
      start: new Date("2026-09-19T17:30:00.000Z"),
      end: new Date("2026-09-19T18:30:00.000Z"),
      rawBusy: [],
      ownAppointmentWindow: { start: new Date("2026-09-19T17:00:00.000Z"), end: new Date("2026-09-19T18:00:00.000Z") },
    });

    expect(result).toBe(true);
  });
});

// Bug real reportado: "WhatsApp: 998223038" (sem DDD) aparecia na descrição
// do evento do Google Calendar — buildCalendarEventDescription só colava
// leadPhone cru, sem formatar nem validar. leadPhone chega aqui já
// validado (ver validateBrazilianPhone, saveLeadPhone em
// conversation-pipeline.ts) — esta função só cuida da exibição legível.
describe("buildCalendarEventDescription", () => {
  it("formata o WhatsApp legível (DDD + celular) na descrição do evento — Lead.phone salvo SEM o 55", () => {
    // Formato salvo hoje em Lead.phone (ver saveLeadPhone): só DDD + número,
    // sem o código do país — o 55 só entra na hora de ENVIAR (sendWhatsappMessage).
    const description = buildCalendarEventDescription({ leadName: "Mauro Camargo", leadPhone: "21998223038" });

    expect(description).toContain("WhatsApp: (21) 99822-3038");
    expect(description).toContain("Lead: Mauro Camargo");
  });

  it("formata igual pra um telefone legado salvo ANTES desta correção, ainda com o 55 na frente", () => {
    // Retrocompatibilidade: leads capturados enquanto Lead.phone ainda
    // salvava com 55 (antes desta correção) continuam exibindo certo —
    // formatBrazilianPhoneForDisplay reconhece os dois formatos.
    const description = buildCalendarEventDescription({ leadName: "Mauro Camargo", leadPhone: "5521998223038" });

    expect(description).toContain("WhatsApp: (21) 99822-3038");
  });

  it("sem telefone, mostra \"ainda não informado\" em vez de uma linha vazia", () => {
    const description = buildCalendarEventDescription({ leadName: "Mauro Camargo", leadPhone: null });

    expect(description).toContain("WhatsApp: ainda não informado.");
  });
});

// Enxugamento do atendimento humano: Clinic.clientWhatsappNumber passa a
// alimentar também o link wa.me mandado direto ao lead quando ele pede
// humano (ver handleInboundInstagramMessage — não testável direto, função
// enorme — então as duas peças puras usadas lá dentro são testadas aqui,
// isoladas, mesmo padrão de buildAvailabilityCheck acima).
describe("resolveClinicWhatsappLink", () => {
  it("número válido (com DDD): devolve os dígitos em E.164, com 55", () => {
    expect(resolveClinicWhatsappLink("11987654321")).toBe("5511987654321");
  });

  it("número válido já com 55 e pontuação: normaliza igual", () => {
    expect(resolveClinicWhatsappLink("+55 (11) 98765-4321")).toBe("5511987654321");
  });

  it("sem número (null): devolve null", () => {
    expect(resolveClinicWhatsappLink(null)).toBeNull();
  });

  it("sem número (undefined): devolve null", () => {
    expect(resolveClinicWhatsappLink(undefined)).toBeNull();
  });

  it("número inválido (sem DDD, 9 dígitos): devolve null", () => {
    expect(resolveClinicWhatsappLink("987654321")).toBeNull();
  });
});

// Bug real em produção: o cartão de contato da clínica saiu DE NOVO num
// turno em que o lead NÃO pediu humano (às 15:48 pediu "falar com a
// secretária" e recebeu o cartão; às 18:57 só perguntou sobre
// procedimentos, mas o cartão saiu de novo). Causa raiz: classifyConversation
// julga a conversa INTEIRA a cada turno, e o caminho do cartão nunca
// marca Conversation.humanReviewedAt (só escalonamento manual marca) —
// então o "quero falar com a secretária" de 15:48 nunca saía da janela
// julgada, e o classificador reclassificava needsHuman=true de novo no
// turno seguinte, mesmo sem nenhum pedido novo. Estes testes cobrem as
// duas peças puras extraídas da correção (ver comentário grande em cada
// uma, conversation-pipeline.ts).
describe("resolveClassifierHistoryCutoff", () => {
  it("sem nenhum marcador: sem corte (null) — comportamento original intacto", () => {
    expect(resolveClassifierHistoryCutoff({ humanReviewedAt: null, clinicContactCardSentAt: null })).toBeNull();
  });

  it("só clinicContactCardSentAt preenchido: corta nesse ponto — é a correção da causa raiz do bug", () => {
    const cardSentAt = new Date("2026-10-09T15:48:30.000Z");
    const cutoff = resolveClassifierHistoryCutoff({ humanReviewedAt: null, clinicContactCardSentAt: cardSentAt });

    expect(cutoff).toEqual(cardSentAt);

    // Prova o efeito de verdade, reproduzindo o cenário relatado: a
    // mensagem que pediu humano (antes do corte) desaparece da janela do
    // classificador; a pergunta comercial normal de um turno seguinte
    // (depois do corte) continua visível.
    const history = [
      { createdAt: new Date("2026-10-09T15:48:00.000Z"), content: "Quero falar com a secretária" },
      { createdAt: new Date("2026-10-09T18:57:00.000Z"), content: "Queria saber sobre procedimentos" },
    ];
    const visibleParaClassificador = history.filter((m) => !cutoff || m.createdAt > cutoff);

    expect(visibleParaClassificador).toHaveLength(1);
    expect(visibleParaClassificador[0]!.content).toBe("Queria saber sobre procedimentos");
  });

  it("só humanReviewedAt preenchido: corta nesse ponto — comportamento original (escalonamento manual) preservado", () => {
    const reviewedAt = new Date("2026-10-09T10:00:00.000Z");
    expect(resolveClassifierHistoryCutoff({ humanReviewedAt: reviewedAt, clinicContactCardSentAt: null })).toEqual(reviewedAt);
  });

  it("os dois preenchidos: usa o MAIS RECENTE dos dois, não importa a ordem dos parâmetros", () => {
    const older = new Date("2026-10-09T10:00:00.000Z");
    const newer = new Date("2026-10-09T15:48:00.000Z");

    expect(resolveClassifierHistoryCutoff({ humanReviewedAt: older, clinicContactCardSentAt: newer })).toEqual(newer);
    expect(resolveClassifierHistoryCutoff({ humanReviewedAt: newer, clinicContactCardSentAt: older })).toEqual(newer);
  });
});

describe("resolveClinicContactCardDecision", () => {
  const ONE_HOUR_MS = 60 * 60 * 1000;

  it("turno sem pedido de humano (needsHuman=false): nunca manda cartão, mesmo com um cartão enviado antes nesta conversa", () => {
    const result = resolveClinicContactCardDecision({
      needsHuman: false,
      hasValidClinicWhatsapp: true,
      clinicContactCardSentAt: new Date("2026-10-09T15:48:30.000Z"),
      now: new Date("2026-10-09T18:57:00.000Z"),
    });

    expect(result.wantsHumanWithClinicWhatsapp).toBe(false);
  });

  it("pedido de humano novo, sem cartão enviado antes nesta conversa: manda o cartão e suprime a escalação", () => {
    const result = resolveClinicContactCardDecision({
      needsHuman: true,
      hasValidClinicWhatsapp: true,
      clinicContactCardSentAt: null,
      now: new Date("2026-10-09T15:48:00.000Z"),
    });

    expect(result.wantsHumanWithClinicWhatsapp).toBe(true);
    expect(result.suppressHumanEscalation).toBe(true);
  });

  it("pedido de humano novo, cartão anterior enviado há MAIS de 60 minutos: manda de novo", () => {
    const cardSentAt = new Date("2026-10-09T15:48:00.000Z");
    const now = new Date(cardSentAt.getTime() + ONE_HOUR_MS + 1_000); // 1h e 1s depois

    const result = resolveClinicContactCardDecision({
      needsHuman: true,
      hasValidClinicWhatsapp: true,
      clinicContactCardSentAt: cardSentAt,
      now,
    });

    expect(result.wantsHumanWithClinicWhatsapp).toBe(true);
  });

  it("pedido de humano novo, cartão anterior enviado há MENOS de 60 minutos: NÃO reenvia — mas também não escala (IA só responde normalmente)", () => {
    const cardSentAt = new Date("2026-10-09T15:48:00.000Z");
    const now = new Date(cardSentAt.getTime() + 30 * 60 * 1000); // 30min depois

    const result = resolveClinicContactCardDecision({
      needsHuman: true,
      hasValidClinicWhatsapp: true,
      clinicContactCardSentAt: cardSentAt,
      now,
    });

    expect(result.wantsHumanWithClinicWhatsapp).toBe(false);
    expect(result.suppressHumanEscalation).toBe(true);
  });

  it("exatamente no limite dos 60 minutos: cooldown já encerrado (comparação estrita), pode mandar de novo", () => {
    const cardSentAt = new Date("2026-10-09T15:48:00.000Z");
    const now = new Date(cardSentAt.getTime() + ONE_HOUR_MS);

    const result = resolveClinicContactCardDecision({
      needsHuman: true,
      hasValidClinicWhatsapp: true,
      clinicContactCardSentAt: cardSentAt,
      now,
    });

    expect(result.wantsHumanWithClinicWhatsapp).toBe(true);
  });

  it("sem WhatsApp válido configurado na clínica: nunca manda cartão, nunca suprime escalação — comportamento de sempre", () => {
    const result = resolveClinicContactCardDecision({
      needsHuman: true,
      hasValidClinicWhatsapp: false,
      clinicContactCardSentAt: null,
      now: new Date(),
    });

    expect(result.wantsHumanWithClinicWhatsapp).toBe(false);
    expect(result.suppressHumanEscalation).toBe(false);
  });
});

// Cartão de contato (Generic Template) substituiu o link cru em texto — a
// IA não recebe (e não deve escrever) nenhum link nem número nesta
// resposta; o sistema manda o cartão numa Message separada (ver
// clinicContactCard, mais abaixo, e o bloco logo depois de generateLeadReply
// em handleInboundInstagramMessage).
describe("buildClinicContactContext", () => {
  it("nunca inclui link ou número — só avisa a IA que o sistema manda um cartão", () => {
    const context = buildClinicContactContext("Clínica Bela Vida");

    expect(context).toContain("Clínica Bela Vida");
    expect(context).not.toContain("wa.me");
    expect(context).not.toMatch(/\d{10,}/); // nenhuma sequência longa de dígitos (telefone)
  });

  it("instrui explicitamente a IA a não escrever link/número na resposta", () => {
    const context = buildClinicContactContext("Clínica Bela Vida");

    expect(context).toMatch(/não deve escrever nenhum link/i);
  });
});

describe("encodeClinicContactCard / decodeClinicContactCard", () => {
  it("round-trip preserva clinicId, clinicName e whatsappE164", () => {
    const card = { clinicId: "clinic-1", clinicName: "Clínica Bela Vida", whatsappE164: "5511987654321" };
    const decoded = decodeClinicContactCard(encodeClinicContactCard(card));

    expect(decoded).toEqual(card);
  });

  it("JSON inválido devolve null, nunca lança", () => {
    expect(decodeClinicContactCard("não é json")).toBeNull();
  });

  it("JSON válido mas incompleto (faltando campo) devolve null", () => {
    expect(decodeClinicContactCard(JSON.stringify({ clinicId: "clinic-1" }))).toBeNull();
  });
});

// Terceiro elo do mesmo mecanismo de despacho antecipado que "resultPhoto"
// já usa (ver comentário grande em dispatch.ts) — áudio do orçamento,
// contas STORE (ver Clinic.budgetAudioUrl, BUDGET_AUDIO_INTRO_TEXT).
describe("encodePendingAttendanceStep / decodePendingAttendanceStep — variante 'budgetAudio'", () => {
  it("round-trip preserva mediaUrl e fallbackText", () => {
    const step = {
      next: "budgetAudio" as const,
      mediaUrl: "https://cdn/budget-audio/orcamento.m4a",
      fallbackText: "Anotei seu número, Maria! Daqui a pouco te chamo no WhatsApp.",
    };

    expect(decodePendingAttendanceStep(encodePendingAttendanceStep(step))).toEqual(step);
  });

  it("JSON válido mas de outro formato (next desconhecido) devolve null", () => {
    expect(decodePendingAttendanceStep(JSON.stringify({ next: "outraCoisa", mediaUrl: "x" }))).toBeNull();
  });
});

describe("buildClinicContactFallbackText", () => {
  const ORIGINAL_APP_URL = process.env.APP_URL;

  afterEach(() => {
    process.env.APP_URL = ORIGINAL_APP_URL;
  });

  it("monta o link /c/<id> no domínio público, com o nome da clínica, nunca o número", () => {
    process.env.APP_URL = "https://vexo-platform-production.up.railway.app";

    const text = buildClinicContactFallbackText("Clínica Bela Vida", "clinic-1");

    expect(text).toContain("Clínica Bela Vida");
    expect(text).toContain("https://vexoia.com.br/c/clinic-1");
    expect(text).not.toMatch(/\d{10,}/); // nenhum número de telefone cru
  });
});

// Cartão de confirmação de agendamento por Instagram (ver
// maybeSendInstagramConfirmationCard/dispatchOneMessage) — mesmo padrão de
// ClinicContactCard, só que sem botão (título = nome da clínica, subtítulo
// = dia/horário/endereço).
describe("encodeInstagramConfirmationCard / decodeInstagramConfirmationCard", () => {
  it("round-trip preserva title e subtitle", () => {
    const card = { title: "Clínica Bela Vida", subtitle: "amanhã (05/09) às 15h · Av. Paulista, 1000" };
    expect(decodeInstagramConfirmationCard(encodeInstagramConfirmationCard(card))).toEqual(card);
  });

  it("JSON inválido devolve null, nunca lança", () => {
    expect(decodeInstagramConfirmationCard("não é json")).toBeNull();
  });

  it("JSON válido mas incompleto (faltando subtitle) devolve null", () => {
    expect(decodeInstagramConfirmationCard(JSON.stringify({ title: "Clínica Bela Vida" }))).toBeNull();
  });
});

describe("buildInstagramConfirmationCardSubtitle", () => {
  it("inclui dia/horário e o endereço, separados por “·”, quando o endereço está preenchido", () => {
    const subtitle = buildInstagramConfirmationCardSubtitle(
      new Date("2026-09-19T12:00:00.000Z"), // 9h de Brasília
      "Av. Paulista, 1000"
    );

    expect(subtitle).toContain("9h");
    expect(subtitle).toContain("Av. Paulista, 1000");
    expect(subtitle).toContain(" · ");
  });

  // Item explícito: endereço vazio é OMITIDO (nunca uma linha/separador
  // vazio, nunca "endereço não informado").
  it("omite o endereço por completo quando null, undefined ou string em branco", () => {
    for (const clinicAddress of [null, undefined, "   "]) {
      const subtitle = buildInstagramConfirmationCardSubtitle(new Date("2026-09-19T12:00:00.000Z"), clinicAddress);
      expect(subtitle).not.toContain("·");
      expect(subtitle).not.toContain("undefined");
      expect(subtitle).not.toContain("null");
    }
  });

  it("nunca contém link nenhum (http ou wa.me)", () => {
    const subtitle = buildInstagramConfirmationCardSubtitle(new Date("2026-09-19T12:00:00.000Z"), "Av. Paulista, 1000");
    expect(subtitle.toLowerCase()).not.toContain("http");
    expect(subtitle.toLowerCase()).not.toContain("wa.me");
  });
});

// Decisão de produto: confirmação de agendamento sai SÓ por WhatsApp — o
// lead já recebe a frase da IA confirmando o horário na mesma conversa do
// Instagram. maybeSendInstagramConfirmationCard sai sem fazer nada quando
// esta flag é false (mesmo padrão de REMINDERS_ENABLED, reminders.ts) —
// este teste falha alto e claro se alguém religar a flag sem querer.
describe("INSTAGRAM_CONFIRMATION_CARD_ENABLED", () => {
  it("está desligada — nenhum cartão de confirmação é criado no Instagram ao agendar", () => {
    expect(INSTAGRAM_CONFIRMATION_CARD_ENABLED).toBe(false);
  });
});

// Mudança de comportamento pedida: vídeo do doutor + cafezinho + frase
// final saem separados (apresentação primeiro), uma única vez por
// agendamento, disparados só por código (nunca mais a IA escrevendo esses
// textos sozinha). Ajuste mais recente: esta função cria SÓ a apresentação
// — vídeo, cafezinho e frase final são criados em CADEIA por
// dispatchDueMessages (dispatch.test.ts), cada um só depois de confirmar o
// SENT do anterior (ver PendingAttendanceStep, Message.pendingAttendanceStep
// e o comentário grande na função, pro motivo: a Meta aceita um vídeo
// rápido mas entrega de forma assíncrona; um elo de texto puro agendado num
// relógio cego podia chegar antes do elo anterior).
//
describe("buildAttendanceSequenceItems", () => {
  const ALL_ENABLED = { introEnabled: true, videoEnabled: true, tipEnabled: true, finalEnabled: true };

  it("todas marcadas, com arquivo: os 4 itens, na ordem", () => {
    expect(buildAttendanceSequenceItems(ALL_ENABLED, true)).toEqual(["intro", "video", "tip", "final"]);
  });

  it("vídeo desmarcado: a apresentação não entra, mesmo marcada (depende do vídeo)", () => {
    expect(buildAttendanceSequenceItems({ ...ALL_ENABLED, videoEnabled: false }, true)).toEqual(["tip", "final"]);
  });

  it("vídeo marcado mas SEM arquivo: nem vídeo nem apresentação entram", () => {
    expect(buildAttendanceSequenceItems(ALL_ENABLED, false)).toEqual(["tip", "final"]);
  });

  it("apresentação desmarcada, vídeo marcado: só o vídeo entra (sem a frase antes dele)", () => {
    expect(buildAttendanceSequenceItems({ ...ALL_ENABLED, introEnabled: false }, true)).toEqual([
      "video",
      "tip",
      "final",
    ]);
  });

  it("só a mensagem final marcada", () => {
    expect(
      buildAttendanceSequenceItems({ introEnabled: false, videoEnabled: false, tipEnabled: false, finalEnabled: true }, true)
    ).toEqual(["final"]);
  });

  it("tudo desmarcado: lista vazia", () => {
    expect(
      buildAttendanceSequenceItems({ introEnabled: false, videoEnabled: false, tipEnabled: false, finalEnabled: false }, true)
    ).toEqual([]);
  });
});

describe("attendanceItemContent", () => {
  const TEXTS = { introText: "intro", tipText: "tip", finalText: "final" };

  it("cada kind devolve o texto certo, exceto 'video' (sem texto próprio)", () => {
    expect(attendanceItemContent("intro", TEXTS)).toBe("intro");
    expect(attendanceItemContent("video", TEXTS)).toBe("[vídeo de confirmação de agendamento]");
    expect(attendanceItemContent("tip", TEXTS)).toBe("tip");
    expect(attendanceItemContent("final", TEXTS)).toBe("final");
  });
});

// A IA só é instruída a não se despedir quando a sequência de confirmação
// de presença VAI disparar neste turno (decision === "NAO_REMARCA") E a
// mensagem final dela está marcada — com a final desmarcada, nenhuma
// frase de encerramento sai pelo código (mesmo que vídeo/cafezinho
// disparem), então a IA precisa se despedir normalmente.
describe("shouldSuppressAiFarewell", () => {
  const ALL_ENABLED = { introEnabled: true, videoEnabled: true, tipEnabled: true, finalEnabled: true };

  it("NAO_REMARCA + final marcada: true (suprime a despedida da IA)", () => {
    expect(shouldSuppressAiFarewell("NAO_REMARCA", ALL_ENABLED, true)).toBe(true);
  });

  it("NAO_REMARCA + final DESMARCADA: false (IA se despede normalmente)", () => {
    expect(shouldSuppressAiFarewell("NAO_REMARCA", { ...ALL_ENABLED, finalEnabled: false }, true)).toBe(false);
  });

  it("REMARCA: false, mesmo com a final marcada (sequência não dispara pra REMARCA)", () => {
    expect(shouldSuppressAiFarewell("REMARCA", ALL_ENABLED, true)).toBe(false);
  });

  it("DUVIDA: false", () => {
    expect(shouldSuppressAiFarewell("DUVIDA", ALL_ENABLED, true)).toBe(false);
  });

  it("sem decisão nenhuma (undefined — nenhuma pergunta de presença pendente): false", () => {
    expect(shouldSuppressAiFarewell(undefined, ALL_ENABLED, true)).toBe(false);
  });
});

// Bug real corrigido: com a sequência de confirmação de presença
// desligada (ex.: todas as caixinhas da PR #252 desmarcadas), a IA nunca
// ficava sabendo que o lead tinha acabado de confirmar presença ("sim,
// claro.") e respondia qualquer coisa sem sentido ("Por nada."). Agora
// SEMPRE existe um aviso quando decision === "NAO_REMARCA" — a única
// coisa que muda é se ele permite despedida ou não, dependendo de
// shouldSuppressAiFarewell (mesma condição, nunca uma segunda detecção).
describe("buildAttendanceConfirmedContext", () => {
  const ALL_ENABLED = { introEnabled: true, videoEnabled: true, tipEnabled: true, finalEnabled: true };
  const ALL_DISABLED = { introEnabled: false, videoEnabled: false, tipEnabled: false, finalEnabled: false };

  it("NAO_REMARCA + sequência vai mandar a frase final: aviso SEM despedida (evita duplicar)", () => {
    const context = buildAttendanceConfirmedContext("NAO_REMARCA", ALL_ENABLED, true);
    expect(context).toContain("sem nenhuma despedida");
    expect(context).toContain("confirmar presença");
  });

  // Ajuste de 3 pontos pedido: depois que o lead confirma presença, o
  // sistema já manda tudo sozinho (aviso + vídeo + cafezinho) — a IA só
  // deve responder se o lead tiver dito mais alguma coisa.
  it("NAO_REMARCA + sequência vai mandar a frase final: avisa pra usar o sinal de sem resposta quando não há mais nada a dizer", () => {
    const context = buildAttendanceConfirmedContext("NAO_REMARCA", ALL_ENABLED, true);
    expect(context).toContain("sinal combinado");
    expect(context).toContain("não escreva absolutamente nada");
  });

  it("NAO_REMARCA + sequência DESLIGADA (todas as caixinhas desmarcadas): aviso novo, PERMITINDO despedida", () => {
    const context = buildAttendanceConfirmedContext("NAO_REMARCA", ALL_DISABLED, false);
    expect(context).not.toBeNull();
    expect(context).not.toContain("NÃO inclua nenhuma despedida");
    expect(context).toContain("pode se despedir normalmente");
    expect(context).toContain("Não pergunte de novo se ele vai");
  });

  it("NAO_REMARCA + só a caixinha final desmarcada (sem vídeo cadastrado): aviso novo, PERMITINDO despedida — mesmo caso do bug reportado", () => {
    const context = buildAttendanceConfirmedContext("NAO_REMARCA", { ...ALL_ENABLED, finalEnabled: false }, false);
    expect(context).not.toContain("NÃO inclua nenhuma despedida");
    expect(context).toContain("pode se despedir normalmente");
  });

  it("REMARCA: null (lead não confirmou presença neste turno)", () => {
    expect(buildAttendanceConfirmedContext("REMARCA", ALL_ENABLED, true)).toBeNull();
  });

  it("DUVIDA: null", () => {
    expect(buildAttendanceConfirmedContext("DUVIDA", ALL_ENABLED, true)).toBeNull();
  });

  it("sem decisão nenhuma (undefined): null", () => {
    expect(buildAttendanceConfirmedContext(undefined, ALL_ENABLED, true)).toBeNull();
  });
});

// afterScheduledFor não é parâmetro — a função busca a referência direto no
// banco (última Message OUTBOUND ainda PENDING da conversa), nunca menor
// que "agora" (Math.max). Corrige o bug de confirmação+apresentação do
// vídeo saindo coladas (ver comentário grande na função).
describe("fireAttendanceConfirmationSequence", () => {
  const CLINIC_OK = {
    confirmationVideoUrl: "https://cdn/video.mp4",
    confirmationVideoCaption: null,
    attendanceTipMessage: null,
    attendanceFinalMessage: null,
    confirmationVideoCaptionEnabled: true,
    confirmationVideoEnabled: true,
    attendanceTipEnabled: true,
    attendanceFinalEnabled: true,
  };
  const CONVERSATION_OK = { lead: { phone: "21998223038" } };
  // "amanhã" em relação aos horários de "agora" usados nos testes (sempre
  // 2026-10-07, ver vi.setSystemTime abaixo).
  const APPOINTMENT_OK = { scheduledAt: new Date("2026-10-08T12:00:00.000Z") };

  function decodeIntroStep(introCallData: { pendingAttendanceStep: string }) {
    return JSON.parse(introCallData.pendingAttendanceStep);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    appointmentUpdateManyMock.mockResolvedValue({ count: 1 });
    appointmentFindUniqueMock.mockResolvedValue(APPOINTMENT_OK);
    // Default: nenhuma Message OUTBOUND PENDING na conversa — ancora em
    // "agora" (comportamento quando não há nada pendente, ver testes
    // dedicados mais abaixo).
    messageFindFirstMock.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("resposta da IA pendente com scheduledFor FUTURO: apresentação sai pelo menos 15s depois dela (não sobre 'agora')", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-07T11:59:30.000Z")); // "agora" ANTES do scheduledFor pendente
    clinicFindUniqueMock.mockResolvedValue(CLINIC_OK);
    conversationFindUniqueMock.mockResolvedValue(CONVERSATION_OK);
    // Última Message OUTBOUND PENDING da conversa (ex.: a própria resposta
    // de confirmação do agendamento deste turno, ainda não despachada).
    messageFindFirstMock.mockResolvedValue({ scheduledFor: new Date("2026-10-07T12:00:00.000Z") });

    const sent = await fireAttendanceConfirmationSequence({
      appointmentId: "appt-1",
      clinicId: "clinic-1",
      conversationId: "conv-1",
    });

    expect(sent).toBe(true);
    expect(messageFindFirstMock).toHaveBeenCalledWith({
      where: { conversationId: "conv-1", direction: "OUTBOUND", status: "PENDING" },
      orderBy: [{ scheduledFor: "desc" }, { id: "desc" }],
      select: { scheduledFor: true },
    });
    expect(messageCreateMock).toHaveBeenCalledTimes(1); // só a apresentação — o resto vem em cadeia, via dispatch.ts

    const introCall = messageCreateMock.mock.calls[0]![0].data;
    expect(introCall).toMatchObject({
      content: "Vou te mandar um vídeo rápido mostrando como é o nosso atendimento 🙂",
      scheduledFor: new Date("2026-10-07T12:00:15.000Z"), // +15s sobre o scheduledFor pendente
    });
    expect(introCall.scheduledFor.getTime() - new Date("2026-10-07T12:00:00.000Z").getTime()).toBeGreaterThanOrEqual(
      15_000
    );

    const step = decodeIntroStep(introCall);
    expect(step).toEqual({
      next: "attendance",
      remaining: ["video", "tip", "final"],
      mediaUrl: "https://cdn/video.mp4",
      tipText: "Se puder, chegue uns 15 minutinhos antes, teremos um cafezinho te esperando.",
      finalText: "Perfeito, até amanhã.",
      appointmentId: "appt-1",
      scheduledAtMs: APPOINTMENT_OK.scheduledAt.getTime(),
    });

    expect(appointmentUpdateManyMock).toHaveBeenCalledWith({
      where: { id: "appt-1", confirmationVideoSentAt: null },
      data: { confirmationVideoSentAt: expect.any(Date) },
    });
  });

  it("sem resposta pendente: ancora em 'agora' (comportamento atual, sem nenhuma Message OUTBOUND PENDING na conversa)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-07T12:00:00.000Z"));
    clinicFindUniqueMock.mockResolvedValue(CLINIC_OK);
    conversationFindUniqueMock.mockResolvedValue(CONVERSATION_OK);
    messageFindFirstMock.mockResolvedValue(null); // nada pendente

    await fireAttendanceConfirmationSequence({
      appointmentId: "appt-1",
      clinicId: "clinic-1",
      conversationId: "conv-1",
    });

    const introCall = messageCreateMock.mock.calls[0]![0].data;
    expect(introCall.scheduledFor).toEqual(new Date("2026-10-07T12:00:15.000Z")); // +15s sobre "agora"
  });

  it("resposta pendente com scheduledFor já no PASSADO (processamento mais lento que o delay adaptativo): ancora em 'agora', nunca num instante já passado", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-07T12:00:00.000Z"));
    clinicFindUniqueMock.mockResolvedValue(CLINIC_OK);
    conversationFindUniqueMock.mockResolvedValue(CONVERSATION_OK);
    // scheduledFor da mensagem pendente já passou (ex.: delay adaptativo de
    // 5s, mas o processamento desta função só rodou 20s depois) — bug real
    // que esta correção evita: ancorar nesse valor já velho faria
    // introAt sair também no passado, caindo perto/dentro do mesmo ciclo de
    // despacho da resposta pendente.
    messageFindFirstMock.mockResolvedValue({ scheduledFor: new Date("2026-10-07T11:59:40.000Z") });

    await fireAttendanceConfirmationSequence({
      appointmentId: "appt-1",
      clinicId: "clinic-1",
      conversationId: "conv-1",
    });

    const introCall = messageCreateMock.mock.calls[0]![0].data;
    expect(introCall.scheduledFor).toEqual(new Date("2026-10-07T12:00:15.000Z")); // +15s sobre "agora", não sobre o valor passado
  });

  it("usa os textos configurados pela clínica, quando preenchidos (inclusive a frase final com {{dia}})", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-07T12:00:00.000Z"));
    clinicFindUniqueMock.mockResolvedValue({
      ...CLINIC_OK,
      confirmationVideoCaption: "Olha o vídeo da clínica!",
      attendanceTipMessage: "Cafézinho especial esperando por você.",
      attendanceFinalMessage: "Combinado, {{dia}} te vejo lá!",
    });
    conversationFindUniqueMock.mockResolvedValue(CONVERSATION_OK);

    await fireAttendanceConfirmationSequence({
      appointmentId: "appt-1",
      clinicId: "clinic-1",
      conversationId: "conv-1",
    });

    const introCall = messageCreateMock.mock.calls[0]![0].data;
    expect(introCall.content).toBe("Olha o vídeo da clínica!");
    const step = decodeIntroStep(introCall);
    expect(step.tipText).toBe("Cafézinho especial esperando por você.");
    expect(step.finalText).toBe("Combinado, amanhã te vejo lá!");
  });

  it("frase final de agendamento em 3 dias usa o nome do dia da semana (não 'amanhã'/'hoje')", async () => {
    vi.useFakeTimers();
    // Segunda-feira 2026-10-05 (Brasília) -> agendamento quinta-feira 2026-10-08 (Brasília), 3 dias depois.
    vi.setSystemTime(new Date("2026-10-05T12:00:00.000Z"));
    appointmentFindUniqueMock.mockResolvedValue({ scheduledAt: new Date("2026-10-08T12:00:00.000Z") });
    clinicFindUniqueMock.mockResolvedValue(CLINIC_OK);
    conversationFindUniqueMock.mockResolvedValue(CONVERSATION_OK);

    await fireAttendanceConfirmationSequence({
      appointmentId: "appt-1",
      clinicId: "clinic-1",
      conversationId: "conv-1",
    });

    const introCall = messageCreateMock.mock.calls[0]![0].data;
    const step = decodeIntroStep(introCall);
    expect(step.finalText).toBe("Perfeito, até quinta.");
  });

  // Caixinha "Enviar" individual por item (ver buildAttendanceSequenceItems)
  // — item desmarcado é PULADO, a sequência segue pro próximo marcado.
  describe("caixinhas individuais (item desmarcado é pulado)", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-10-07T12:00:00.000Z")); // mesmo "agora" usado no resto do describe — agendamento (APPOINTMENT_OK) é "amanhã"
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("todas marcadas: comportamento atual — apresentação + vídeo encadeados (igual ao teste de cima)", async () => {
      clinicFindUniqueMock.mockResolvedValue(CLINIC_OK);
      conversationFindUniqueMock.mockResolvedValue(CONVERSATION_OK);

      const sent = await fireAttendanceConfirmationSequence({
        appointmentId: "appt-1",
        clinicId: "clinic-1",
        conversationId: "conv-1",
      });

      expect(sent).toBe(true);
      const introCall = messageCreateMock.mock.calls[0]![0].data;
      expect(introCall.content).toBe("Vou te mandar um vídeo rápido mostrando como é o nosso atendimento 🙂");
      expect(decodeIntroStep(introCall).remaining).toEqual(["video", "tip", "final"]);
    });

    it("só a mensagem final marcada: ela sai direto (primeiro e único item), sem apresentação/vídeo/cafezinho", async () => {
      clinicFindUniqueMock.mockResolvedValue({
        ...CLINIC_OK,
        confirmationVideoCaptionEnabled: false,
        confirmationVideoEnabled: false,
        attendanceTipEnabled: false,
        attendanceFinalEnabled: true,
      });
      conversationFindUniqueMock.mockResolvedValue(CONVERSATION_OK);

      const sent = await fireAttendanceConfirmationSequence({
        appointmentId: "appt-1",
        clinicId: "clinic-1",
        conversationId: "conv-1",
      });

      expect(sent).toBe(true);
      expect(messageCreateMock).toHaveBeenCalledTimes(1);
      const call = messageCreateMock.mock.calls[0]![0].data;
      expect(call.content).toBe("Perfeito, até amanhã.");
      expect(call.mediaUrl).toBeNull();
      expect(call.pendingAttendanceStep).toBeNull(); // último (e único) item, sem cadeia
    });

    it("cafezinho + final marcados (vídeo e apresentação desmarcados): cafezinho sai primeiro, encadeando a final", async () => {
      clinicFindUniqueMock.mockResolvedValue({
        ...CLINIC_OK,
        confirmationVideoCaptionEnabled: false,
        confirmationVideoEnabled: false,
        attendanceTipEnabled: true,
        attendanceFinalEnabled: true,
      });
      conversationFindUniqueMock.mockResolvedValue(CONVERSATION_OK);

      const sent = await fireAttendanceConfirmationSequence({
        appointmentId: "appt-1",
        clinicId: "clinic-1",
        conversationId: "conv-1",
      });

      expect(sent).toBe(true);
      const call = messageCreateMock.mock.calls[0]![0].data;
      expect(call.content).toBe("Se puder, chegue uns 15 minutinhos antes, teremos um cafezinho te esperando.");
      expect(decodeIntroStep(call)).toEqual({
        next: "attendance",
        remaining: ["final"],
        mediaUrl: "https://cdn/video.mp4",
        tipText: "Se puder, chegue uns 15 minutinhos antes, teremos um cafezinho te esperando.",
        finalText: "Perfeito, até amanhã.",
        appointmentId: "appt-1",
        scheduledAtMs: APPOINTMENT_OK.scheduledAt.getTime(),
      });
    });

    it("vídeo desmarcado: a frase de apresentação não sai (ela só existe pra anunciar o vídeo) — cafezinho vira o primeiro item", async () => {
      clinicFindUniqueMock.mockResolvedValue({
        ...CLINIC_OK,
        confirmationVideoCaptionEnabled: true, // marcada, mas sem efeito — depende do vídeo
        confirmationVideoEnabled: false,
        attendanceTipEnabled: true,
        attendanceFinalEnabled: true,
      });
      conversationFindUniqueMock.mockResolvedValue(CONVERSATION_OK);

      await fireAttendanceConfirmationSequence({
        appointmentId: "appt-1",
        clinicId: "clinic-1",
        conversationId: "conv-1",
      });

      const call = messageCreateMock.mock.calls[0]![0].data;
      expect(call.content).not.toBe("Vou te mandar um vídeo rápido mostrando como é o nosso atendimento 🙂");
      expect(call.content).toBe("Se puder, chegue uns 15 minutinhos antes, teremos um cafezinho te esperando.");
    });

    it("tudo desmarcado: a sequência não dispara (nem reivindica, nem cria nada)", async () => {
      clinicFindUniqueMock.mockResolvedValue({
        ...CLINIC_OK,
        confirmationVideoCaptionEnabled: false,
        confirmationVideoEnabled: false,
        attendanceTipEnabled: false,
        attendanceFinalEnabled: false,
      });
      conversationFindUniqueMock.mockResolvedValue(CONVERSATION_OK);

      const sent = await fireAttendanceConfirmationSequence({
        appointmentId: "appt-1",
        clinicId: "clinic-1",
        conversationId: "conv-1",
      });

      expect(sent).toBe(false);
      expect(appointmentUpdateManyMock).not.toHaveBeenCalled();
      expect(messageCreateMock).not.toHaveBeenCalled();
    });

    it("vídeo marcado mas SEM arquivo (confirmationVideoUrl nulo): bloqueado — vídeo e apresentação não entram, mesmo marcados", async () => {
      clinicFindUniqueMock.mockResolvedValue({
        ...CLINIC_OK,
        confirmationVideoUrl: null,
        confirmationVideoCaptionEnabled: true,
        confirmationVideoEnabled: true,
        attendanceTipEnabled: true,
        attendanceFinalEnabled: true,
      });
      conversationFindUniqueMock.mockResolvedValue(CONVERSATION_OK);

      await fireAttendanceConfirmationSequence({
        appointmentId: "appt-1",
        clinicId: "clinic-1",
        conversationId: "conv-1",
      });

      const call = messageCreateMock.mock.calls[0]![0].data;
      // cafezinho é o primeiro item de verdade — vídeo/apresentação nunca
      // entraram por falta de arquivo, mesmo com as 2 caixinhas marcadas.
      expect(call.content).toBe("Se puder, chegue uns 15 minutinhos antes, teremos um cafezinho te esperando.");
      expect(call.mediaUrl).toBeNull();
    });

    it("clínica sem vídeo configurado E as 4 caixinhas desmarcadas (migration de clínica já existente): não dispara nada", async () => {
      clinicFindUniqueMock.mockResolvedValue({
        ...CLINIC_OK,
        confirmationVideoUrl: null,
        confirmationVideoCaptionEnabled: false,
        confirmationVideoEnabled: false,
        attendanceTipEnabled: false,
        attendanceFinalEnabled: false,
      });
      conversationFindUniqueMock.mockResolvedValue(CONVERSATION_OK);

      const sent = await fireAttendanceConfirmationSequence({
        appointmentId: "appt-1",
        clinicId: "clinic-1",
        conversationId: "conv-1",
      });

      expect(sent).toBe(false);
      expect(messageCreateMock).not.toHaveBeenCalled();
    });
  });

  it("lead ainda sem WhatsApp: não reivindica nem manda nada (tenta de novo depois)", async () => {
    clinicFindUniqueMock.mockResolvedValue(CLINIC_OK);
    conversationFindUniqueMock.mockResolvedValue({ lead: { phone: null } });

    const sent = await fireAttendanceConfirmationSequence({
      appointmentId: "appt-1",
      clinicId: "clinic-1",
      conversationId: "conv-1",
    });

    expect(sent).toBe(false);
    expect(appointmentUpdateManyMock).not.toHaveBeenCalled();
    expect(messageCreateMock).not.toHaveBeenCalled();
  });

  // Caso explícito pedido: o job de timeout (1h) e a resposta do lead
  // chegando ao mesmo tempo nunca disparam a sequência duas vezes — a
  // reivindicação atômica (updateMany condicional por confirmationVideoSentAt)
  // garante que só uma das duas chamadas concorrentes vence.
  it("segunda chamada concorrente (job + resposta do lead ao mesmo tempo): só a primeira dispara", async () => {
    clinicFindUniqueMock.mockResolvedValue(CLINIC_OK);
    conversationFindUniqueMock.mockResolvedValue(CONVERSATION_OK);
    appointmentUpdateManyMock
      .mockResolvedValueOnce({ count: 1 }) // 1ª chamada reivindica
      .mockResolvedValueOnce({ count: 0 }); // 2ª chamada concorrente: já reivindicado

    const params = { appointmentId: "appt-1", clinicId: "clinic-1", conversationId: "conv-1" };
    const [firstResult, secondResult] = await Promise.all([
      fireAttendanceConfirmationSequence(params),
      fireAttendanceConfirmationSequence(params),
    ]);

    expect([firstResult, secondResult].filter(Boolean)).toHaveLength(1);
    expect(messageCreateMock).toHaveBeenCalledTimes(1); // só uma vez (a apresentação), nunca 2
  });
});

// Classificador REMARCA/NAO_REMARCA/DUVIDA (substitui a antiga tool
// confirm_attendance) decidindo o que fazer com a resposta do lead à
// pergunta de presença. checkPendingAttendanceReply (lookup + classifica)
// e applyAttendanceReplyDecision (age sobre a decisão já calculada) agora
// são duas funções separadas — handleInboundInstagramMessage chama a
// primeira ANTES de generateLeadReply (pra moldar o contextNote deste
// turno) e reaproveita o mesmo resultado, no fim do turno, pra
// applyAttendanceReplyDecision. Os testes abaixo cobrem as duas funções
// separadamente e, por último, o reaproveitamento (sem segunda chamada ao
// classificador).
describe("checkPendingAttendanceReply", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("existe pergunta de presença pendente: classifica a resposta mais recente e devolve a decisão junto do appointmentId", async () => {
    appointmentFindFirstMock.mockResolvedValue({ id: "appt-1" });
    classifyAttendanceReplyMock.mockResolvedValue("NAO_REMARCA");

    const result = await checkPendingAttendanceReply({
      conversationId: "conv-1",
      recentHistory: [
        { role: "assistant", content: "Posso contar com a sua presença?" },
        { role: "user", content: "sim, pode contar comigo!" },
      ],
    });

    expect(result).toEqual({ appointmentId: "appt-1", decision: "NAO_REMARCA", finalOnly: false });
    expect(appointmentFindFirstMock).toHaveBeenCalledWith({
      where: {
        conversationId: "conv-1",
        status: { in: ["SCHEDULED", "CONFIRMED"] },
        attendancePromptSentAt: { not: null },
        OR: [{ confirmationVideoSentAt: null }, { rescheduleFinalPendingAt: { not: null } }],
      },
      orderBy: { createdAt: "desc" },
    });
  });

  it("remarcação com a sequência já enviada: devolve finalOnly (só a frase final vai sair)", async () => {
    appointmentFindFirstMock.mockResolvedValue({ id: "appt-1", confirmationVideoSentAt: new Date(), rescheduleFinalPendingAt: new Date() });
    classifyAttendanceReplyMock.mockResolvedValue("NAO_REMARCA");
    const result = await checkPendingAttendanceReply({ conversationId: "conv-1", recentHistory: [{ role: "user", content: "Claro" }] });
    expect(result).toEqual({ appointmentId: "appt-1", decision: "NAO_REMARCA", finalOnly: true });
  });

  it("sem pergunta de presença pendente (ex.: sequência já enviada antes — segunda resposta ou \"obrigado\" depois): nem chama o classificador, devolve null", async () => {
    appointmentFindFirstMock.mockResolvedValue(null); // a query real já filtra confirmationVideoSentAt: null

    const result = await checkPendingAttendanceReply({
      conversationId: "conv-1",
      recentHistory: [{ role: "user", content: "obrigado!" }],
    });

    expect(result).toBeNull();
    expect(classifyAttendanceReplyMock).not.toHaveBeenCalled();
  });

  it("classificador devolve DUVIDA (inclusive por erro de chamada, já tratado dentro de classifyAttendanceReply): devolve a decisão como DUVIDA mesmo assim — quem decide o que fazer é applyAttendanceReplyDecision", async () => {
    appointmentFindFirstMock.mockResolvedValue({ id: "appt-1" });
    classifyAttendanceReplyMock.mockResolvedValue("DUVIDA");

    const result = await checkPendingAttendanceReply({
      conversationId: "conv-1",
      recentHistory: [{ role: "user", content: "oi, vcs tem estacionamento?" }],
    });

    expect(result).toEqual({ appointmentId: "appt-1", decision: "DUVIDA", finalOnly: false });
  });
});

describe("applyAttendanceReplyDecision", () => {
  const CLINIC_OK = {
    confirmationVideoUrl: "https://cdn/video.mp4",
    confirmationVideoCaption: null,
    attendanceTipMessage: null,
    attendanceFinalMessage: null,
    confirmationVideoCaptionEnabled: true,
    confirmationVideoEnabled: true,
    attendanceTipEnabled: true,
    attendanceFinalEnabled: true,
  };
  const CONVERSATION_OK = { lead: { phone: "21998223038" } };

  beforeEach(() => {
    vi.clearAllMocks();
    appointmentUpdateManyMock.mockResolvedValue({ count: 1 });
    appointmentFindUniqueMock.mockResolvedValue({ scheduledAt: new Date("2026-10-08T12:00:00.000Z") });
    clinicFindUniqueMock.mockResolvedValue(CLINIC_OK);
    conversationFindUniqueMock.mockResolvedValue(CONVERSATION_OK);
    messageFindFirstMock.mockResolvedValue(null);
  });

  it("decisão NAO_REMARCA: dispara a sequência (fireAttendanceConfirmationSequence) — só a apresentação sai aqui, o resto vem em cadeia via dispatch.ts", async () => {
    await applyAttendanceReplyDecision({
      clinicId: "clinic-1",
      conversationId: "conv-1",
      appointmentId: "appt-1",
      decision: "NAO_REMARCA",
    });

    expect(messageCreateMock).toHaveBeenCalledTimes(1);
    expect(appointmentUpdateManyMock).toHaveBeenCalledWith({
      where: { id: "appt-1", confirmationVideoSentAt: null },
      data: { confirmationVideoSentAt: expect.any(Date) },
    });
  });

  it('decisão REMARCA: nada sai e o timer (attendancePromptSentAt) é zerado', async () => {
    await applyAttendanceReplyDecision({
      clinicId: "clinic-1",
      conversationId: "conv-1",
      appointmentId: "appt-1",
      decision: "REMARCA",
    });

    expect(messageCreateMock).not.toHaveBeenCalled();
    expect(appointmentUpdateManyMock).toHaveBeenCalledWith({
      where: { id: "appt-1", confirmationVideoSentAt: null },
      data: { attendancePromptSentAt: null },
    });
  });

  it("decisão DUVIDA: não envia nada e não cancela — o timer de 1h decide depois (mesmo comportamento seguro de antes)", async () => {
    await applyAttendanceReplyDecision({
      clinicId: "clinic-1",
      conversationId: "conv-1",
      appointmentId: "appt-1",
      decision: "DUVIDA",
    });

    expect(messageCreateMock).not.toHaveBeenCalled();
    expect(appointmentUpdateManyMock).not.toHaveBeenCalled();
  });
});

// Item explícito pedido: a classificação roda ANTES de generateLeadReply
// (pra moldar o contextNote deste turno, suprimindo a despedida da própria
// IA quando a sequência vai disparar) e o MESMO resultado é reaproveitado
// no fim do turno, por applyAttendanceReplyDecision — nunca uma segunda
// chamada ao classificador pro mesmo turno, mesmo em caso de erro/DUVIDA.
describe("checkPendingAttendanceReply + applyAttendanceReplyDecision (reaproveitamento, sem segunda chamada)", () => {
  const CLINIC_OK = {
    confirmationVideoUrl: "https://cdn/video.mp4",
    confirmationVideoCaption: null,
    attendanceTipMessage: null,
    attendanceFinalMessage: null,
    confirmationVideoCaptionEnabled: true,
    confirmationVideoEnabled: true,
    attendanceTipEnabled: true,
    attendanceFinalEnabled: true,
  };
  const CONVERSATION_OK = { lead: { phone: "21998223038" } };

  beforeEach(() => {
    vi.clearAllMocks();
    appointmentUpdateManyMock.mockResolvedValue({ count: 1 });
    appointmentFindUniqueMock.mockResolvedValue({ scheduledAt: new Date("2026-10-08T12:00:00.000Z") });
    clinicFindUniqueMock.mockResolvedValue(CLINIC_OK);
    conversationFindUniqueMock.mockResolvedValue(CONVERSATION_OK);
    messageFindFirstMock.mockResolvedValue(null);
  });

  it("DUVIDA (ou erro de classificação, já absorvido como DUVIDA): classifica uma única vez, não dispara a sequência, não cancela o timer", async () => {
    appointmentFindFirstMock.mockResolvedValue({ id: "appt-1" });
    classifyAttendanceReplyMock.mockResolvedValue("DUVIDA");

    const check = await checkPendingAttendanceReply({
      conversationId: "conv-1",
      recentHistory: [{ role: "user", content: "oi, vcs tem estacionamento?" }],
    });
    expect(check).toEqual({ appointmentId: "appt-1", decision: "DUVIDA", finalOnly: false });

    // Reaproveita o resultado já calculado (como handleInboundInstagramMessage faz
    // no fim do turno) — não reclassifica.
    await applyAttendanceReplyDecision({
      clinicId: "clinic-1",
      conversationId: "conv-1",
      appointmentId: check!.appointmentId,
      decision: check!.decision,
    });

    expect(classifyAttendanceReplyMock).toHaveBeenCalledTimes(1);
    expect(messageCreateMock).not.toHaveBeenCalled();
    expect(appointmentUpdateManyMock).not.toHaveBeenCalled();
  });

  it("NAO_REMARCA: classifica uma única vez e dispara a sequência ao aplicar a decisão reaproveitada", async () => {
    appointmentFindFirstMock.mockResolvedValue({ id: "appt-1" });
    classifyAttendanceReplyMock.mockResolvedValue("NAO_REMARCA");

    const check = await checkPendingAttendanceReply({
      conversationId: "conv-1",
      recentHistory: [{ role: "user", content: "sim, pode contar comigo!" }],
    });

    await applyAttendanceReplyDecision({
      clinicId: "clinic-1",
      conversationId: "conv-1",
      appointmentId: check!.appointmentId,
      decision: check!.decision,
    });

    expect(classifyAttendanceReplyMock).toHaveBeenCalledTimes(1);
    expect(messageCreateMock).toHaveBeenCalledTimes(1);
  });
});

// Job do worker (a cada 3 minutos) — dispara a sequência sozinho quando o
// lead não responde à pergunta de presença em 1h, respeitando a janela de
// envio do follow-up (adia se vencer fora da janela, nunca descarta).
describe("processAttendanceConfirmationTimeouts", () => {
  const CLINIC_OK = {
    confirmationVideoUrl: "https://cdn/video.mp4",
    confirmationVideoCaption: null,
    attendanceTipMessage: null,
    attendanceFinalMessage: null,
    confirmationVideoCaptionEnabled: true,
    confirmationVideoEnabled: true,
    attendanceTipEnabled: true,
    attendanceFinalEnabled: true,
  };
  const CONVERSATION_OK = { lead: { phone: "21998223038" } };
  // Segunda-feira 12:00 UTC = 09:00 em Brasília — dentro da janela padrão (08h-18h, seg-sex).
  const NOW_WITHIN_WINDOW = new Date("2026-10-05T12:00:00.000Z");
  // Mesma segunda, mas 04:00 UTC = 01:00 em Brasília — fora da janela.
  const NOW_OUTSIDE_WINDOW = new Date("2026-10-05T04:00:00.000Z");
  const DEFAULT_WINDOW_SETTINGS = { windowDays: [1, 2, 3, 4, 5], windowStartMinute: 8 * 60, windowEndMinute: 18 * 60 };

  beforeEach(() => {
    vi.clearAllMocks();
    appointmentUpdateManyMock.mockResolvedValue({ count: 1 });
    appointmentFindUniqueMock.mockResolvedValue({ scheduledAt: new Date("2026-10-08T12:00:00.000Z") });
    clinicFindUniqueMock.mockResolvedValue(CLINIC_OK);
    conversationFindUniqueMock.mockResolvedValue(CONVERSATION_OK);
    getFollowUpWindowSettingsMock.mockResolvedValue(DEFAULT_WINDOW_SETTINGS);
    messageFindFirstMock.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("sem nenhum agendamento pendente: não dispara nada e nem checa a janela", async () => {
    appointmentFindManyMock.mockResolvedValue([]);

    const result = await processAttendanceConfirmationTimeouts();

    expect(result).toEqual({ fired: 0 });
    expect(getFollowUpWindowSettingsMock).not.toHaveBeenCalled();
    expect(messageCreateMock).not.toHaveBeenCalled();
  });

  it("1h vencida DENTRO da janela de envio: dispara a sequência", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_WITHIN_WINDOW);
    appointmentFindManyMock.mockResolvedValue([{ id: "appt-1", clinicId: "clinic-1", conversationId: "conv-1" }]);

    const result = await processAttendanceConfirmationTimeouts();

    expect(result).toEqual({ fired: 1 });
    expect(messageCreateMock).toHaveBeenCalledTimes(1); // só a apresentação — o resto vem em cadeia, via dispatch.ts
  });

  it("1h vencida FORA da janela de envio: adia (não dispara nada neste ciclo, mas não descarta)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_OUTSIDE_WINDOW);
    appointmentFindManyMock.mockResolvedValue([{ id: "appt-1", clinicId: "clinic-1", conversationId: "conv-1" }]);

    const result = await processAttendanceConfirmationTimeouts();

    expect(result).toEqual({ fired: 0 });
    expect(messageCreateMock).not.toHaveBeenCalled();
    // O agendamento NÃO foi marcado como enviado — continua elegível no
    // próximo ciclo (3 min depois), até a janela abrir. "Adia, nunca descarta."
    expect(appointmentUpdateManyMock).not.toHaveBeenCalled();
  });

  it("falha num agendamento do lote não impede os outros de serem tentados", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_WITHIN_WINDOW);
    appointmentFindManyMock.mockResolvedValue([
      { id: "appt-bad", clinicId: "clinic-bad", conversationId: "conv-bad" },
      { id: "appt-good", clinicId: "clinic-good", conversationId: "conv-good" },
    ]);
    clinicFindUniqueMock.mockImplementation(({ where }: { where: { id: string } }) =>
      where.id === "clinic-bad" ? Promise.reject(new Error("falha de banco simulada")) : Promise.resolve(CLINIC_OK)
    );

    const result = await processAttendanceConfirmationTimeouts();

    expect(result).toEqual({ fired: 1 }); // só o "good" disparou
    expect(messageCreateMock).toHaveBeenCalledTimes(1); // só a apresentação do "good"
  });
});

// Confirmação explícita da transferência pro vendedor, contas STORE — ver
// AccountType, offer_seller_transfer. Substitui a qualificação de lead por
// inferência de conteúdo (furo real: lead citava o ambiente e até
// perguntava preço, mas dizia explicitamente que não queria falar com o
// vendedor agora, e era qualificado por engano).
describe("checkPendingSellerTransferReply", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sem oferta pendente (sellerTransferOfferedAt null): nem chama o classificador, devolve null", async () => {
    const result = await checkPendingSellerTransferReply({
      sellerTransferOfferedAt: null,
      recentHistory: [{ role: "user", content: "oi" }],
    });

    expect(result).toBeNull();
    expect(classifySellerTransferReplyMock).not.toHaveBeenCalled();
  });

  it("oferta pendente, dentro do prazo de 24h: classifica a resposta mais recente", async () => {
    classifySellerTransferReplyMock.mockResolvedValue("CONFIRMA");
    const offeredAt = new Date("2026-10-05T12:00:00.000Z");
    const now = new Date(offeredAt.getTime() + 60 * 60 * 1000); // 1h depois

    const result = await checkPendingSellerTransferReply({
      sellerTransferOfferedAt: offeredAt,
      recentHistory: [{ role: "user", content: "sim, pode passar" }],
      now,
    });

    expect(result).toBe("CONFIRMA");
    expect(classifySellerTransferReplyMock).toHaveBeenCalledWith([{ role: "user", content: "sim, pode passar" }]);
  });

  it("oferta pendente, mas já passou das 24h: trata como se não existisse mais (não chama o classificador, devolve null)", async () => {
    const offeredAt = new Date("2026-10-05T12:00:00.000Z");
    const now = new Date(offeredAt.getTime() + SELLER_TRANSFER_OFFER_EXPIRES_AFTER_MS + 1000); // 24h e 1s depois

    const result = await checkPendingSellerTransferReply({
      sellerTransferOfferedAt: offeredAt,
      recentHistory: [{ role: "user", content: "sim, pode passar" }],
      now,
    });

    expect(result).toBeNull();
    expect(classifySellerTransferReplyMock).not.toHaveBeenCalled();
  });
});

describe("applySellerTransferReplyDecision", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("CONFIRMA: avança pro estado confirmado (aguardando WhatsApp) e limpa a oferta pendente", async () => {
    const result = await applySellerTransferReplyDecision({ conversationId: "conv-1", decision: "CONFIRMA" });

    expect(result).toEqual({ sellerTransferOfferedAt: null, sellerTransferConfirmedAt: expect.any(Date) });
    expect(conversationUpdateMock).toHaveBeenCalledWith({
      where: { id: "conv-1" },
      data: { sellerTransferOfferedAt: null, sellerTransferConfirmedAt: expect.any(Date) },
    });
  });

  it("RECUSA: limpa a oferta pendente, sem disparar nada — a conversa segue normal", async () => {
    const result = await applySellerTransferReplyDecision({ conversationId: "conv-1", decision: "RECUSA" });

    expect(result).toEqual({ sellerTransferOfferedAt: null });
    expect(conversationUpdateMock).toHaveBeenCalledWith({
      where: { id: "conv-1" },
      data: { sellerTransferOfferedAt: null },
    });
  });

  it("DUVIDA: não muda nada no banco — a oferta continua pendente até a próxima resposta ou o timeout de 24h", async () => {
    const result = await applySellerTransferReplyDecision({ conversationId: "conv-1", decision: "DUVIDA" });

    expect(result).toBeNull();
    expect(conversationUpdateMock).not.toHaveBeenCalled();
  });
});

describe("buildSellerTransferConfirmedContext", () => {
  it("aguardando telefone (awaitingPhone=true): instrui a IA a pedir o WhatsApp com DDD", () => {
    const context = buildSellerTransferConfirmedContext(true);
    expect(context).toContain("WhatsApp");
    expect(context).toContain("save_lead_phone");
  });

  it("sem nada pendente (awaitingPhone=false): null — nunca planta a instrução fora de hora", () => {
    expect(buildSellerTransferConfirmedContext(false)).toBeNull();
  });
});

describe("processSellerTransferTimeouts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    conversationUpdateManyMock.mockResolvedValue({ count: 0 });
    conversationFindManyMock.mockResolvedValue([]);
  });

  it("sem nenhuma conversa pendente: não dispara nada", async () => {
    const result = await processSellerTransferTimeouts();

    expect(result).toEqual({ expiredOffers: 0, firedWithoutPhone: 0 });
    expect(sendWhatsappMessageMock).not.toHaveBeenCalled();
  });

  it("ofertas 'aguardando resposta' vencidas (24h, nunca respondidas claramente): expiram em silêncio, sem disparar nenhum aviso", async () => {
    conversationUpdateManyMock.mockResolvedValue({ count: 3 });

    const result = await processSellerTransferTimeouts();

    expect(result.expiredOffers).toBe(3);
    expect(conversationUpdateManyMock).toHaveBeenCalledWith({
      where: { sellerTransferOfferedAt: { not: null, lte: expect.any(Date) } },
      data: { sellerTransferOfferedAt: null },
    });
    expect(sendWhatsappMessageMock).not.toHaveBeenCalled();
  });

  it("confirmado há mais de 24h sem telefone: dispara o aviso ao dono/vendedor mesmo assim, escalona pra NEEDS_HUMAN e limpa a trava", async () => {
    conversationFindManyMock.mockResolvedValue([{ id: "conv-1", clinicId: "clinic-1", leadId: "lead-1" }]);
    clinicFindUniqueMock.mockResolvedValue({
      id: "clinic-1",
      whatsappInstanceName: "clinica-demo",
      ownerWhatsappNumbers: ["+55 11 99999-8888"],
    });
    leadFindUniqueMock.mockResolvedValue({ name: "Maria", phone: null, igUsername: "maria.ig" });
    messageFindManyMock.mockResolvedValue([
      { sender: "LEAD", content: "quero o guarda-roupa pro quarto" },
      { sender: "AI", content: "Legal! Quer que eu te passe pro vendedor?" },
      { sender: "LEAD", content: "sim, pode passar" },
    ]);

    const result = await processSellerTransferTimeouts();

    expect(result.firedWithoutPhone).toBe(1);
    expect(sendWhatsappMessageMock).toHaveBeenCalledTimes(1);
    const [instanceName, phoneE164, text] = sendWhatsappMessageMock.mock.calls[0]!;
    expect(instanceName).toBe("clinica-demo");
    expect(phoneE164).toBe("5511999998888");
    expect(text).toContain("@maria.ig");
    expect(text).toContain("não passou o WhatsApp em 24h");
    expect(conversationUpdateMock).toHaveBeenCalledWith({
      where: { id: "conv-1" },
      data: {
        status: "NEEDS_HUMAN",
        needsHumanReason: expect.stringContaining("WhatsApp não chegou"),
        sellerTransferConfirmedAt: null,
      },
    });
  });

  it("vários números: avisa todos ao mesmo tempo, sem repetir número; falha de um não impede os outros", async () => {
    conversationFindManyMock.mockResolvedValue([{ id: "conv-1", clinicId: "clinic-1", leadId: "lead-1" }]);
    clinicFindUniqueMock.mockResolvedValue({
      id: "clinic-1",
      whatsappInstanceName: "loja-demo",
      ownerWhatsappNumbers: ["(11) 99999-8888", "+55 11 99999-8888", "(21) 99822-3038", "(31) 3333-4444"],
    });
    leadFindUniqueMock.mockResolvedValue({ name: "Maria", phone: null, igUsername: "maria.ig" });
    messageFindManyMock.mockResolvedValue([]);
    sendWhatsappMessageMock.mockImplementation((_i: string, to: string) =>
      to === "5511999998888" ? Promise.reject(new Error("instância caiu")) : Promise.resolve()
    );

    await processSellerTransferTimeouts();

    expect(sendWhatsappMessageMock.mock.calls.map((c) => c[1])).toEqual(["5511999998888", "5521998223038", "553133334444"]);
    expect(conversationUpdateMock).toHaveBeenCalledWith({
      where: { id: "conv-1" },
      data: { qualifiedLeadAlertSentAt: expect.any(Date) },
    });
  });

  it("sem instância WhatsApp/número do dono configurado: não envia o WhatsApp, mas ainda escalona pra NEEDS_HUMAN (mesmo padrão do caminho de pedido explícito — o card 'Humano' no CRM não depende do aviso automático)", async () => {
    conversationFindManyMock.mockResolvedValue([{ id: "conv-1", clinicId: "clinic-1", leadId: "lead-1" }]);
    clinicFindUniqueMock.mockResolvedValue({ id: "clinic-1", whatsappInstanceName: null, ownerWhatsappNumbers: [] });
    leadFindUniqueMock.mockResolvedValue({ name: "Maria", phone: null, igUsername: "maria.ig" });
    messageFindManyMock.mockResolvedValue([]);

    const result = await processSellerTransferTimeouts();

    expect(result.firedWithoutPhone).toBe(1);
    expect(sendWhatsappMessageMock).not.toHaveBeenCalled();
    expect(conversationUpdateMock).toHaveBeenCalledWith({
      where: { id: "conv-1" },
      data: {
        status: "NEEDS_HUMAN",
        needsHumanReason: expect.stringContaining("WhatsApp não chegou"),
        sellerTransferConfirmedAt: null,
      },
    });
  });

  it("falha numa conversa do lote não impede as outras de serem tentadas", async () => {
    conversationFindManyMock.mockResolvedValue([
      { id: "conv-bad", clinicId: "clinic-bad", leadId: "lead-bad" },
      { id: "conv-good", clinicId: "clinic-good", leadId: "lead-good" },
    ]);
    clinicFindUniqueMock.mockImplementation(({ where }: { where: { id: string } }) =>
      where.id === "clinic-bad"
        ? Promise.reject(new Error("falha de banco simulada"))
        : Promise.resolve({ id: "clinic-good", whatsappInstanceName: "loja-demo", ownerWhatsappNumbers: ["+5511999998888"] })
    );
    leadFindUniqueMock.mockResolvedValue({ name: "João", phone: null, igUsername: "joao.ig" });
    messageFindManyMock.mockResolvedValue([]);

    const result = await processSellerTransferTimeouts();

    expect(result.firedWithoutPhone).toBe(1); // só o "good" disparou
    expect(sendWhatsappMessageMock).toHaveBeenCalledTimes(1);
  });
});

// Backfill de histórico do Instagram (pedido do cliente: a IA precisa ver
// no histórico tudo que foi mandado ao lead pelo Instagram antes da
// primeira resposta dele — abordagem manual por outro app, card colado
// pela secretária, lembrete automático). buildHistoryBackfillRows é a
// peça PURA extraída do bloco `isNewConversation` em
// handleInboundInstagramMessage (não testável direto — ver comentário em
// resolveClinicWhatsappLink, acima); a chamada à Meta
// (getInstagramConversationHistory) já é testada isoladamente em
// instagram.test.ts, sempre devolvendo [] em qualquer falha.
describe("buildHistoryBackfillRows", () => {
  const CONVERSATION_ID = "conv-demo-1";

  // Cenário "Clínica Demo" pedido pelo usuário: a Meta devolve, no
  // histórico da conversa, a abordagem manual (mandada de outro app), o
  // card colado pela secretária ("Faltou D15") e o lembrete automático —
  // tudo ANTES da primeira resposta do lead, que chega agora no webhook
  // (currentBatchIds) e não deve ser duplicada pelo backfill.
  it("Clínica Demo: abordagem + card colado + lembrete viram linhas sender=AI/OUTBOUND, sem duplicar a resposta atual do lead", () => {
    const historyItems: Parameters<typeof buildHistoryBackfillRows>[0] = [
      { igMessageId: "mid.abordagem", text: "Oi! Vi que você se interessou pelo procedimento X, bora marcar uma avaliação?", fromBusiness: true, createdAt: new Date("2026-11-01T10:00:00Z") },
      { igMessageId: "mid.card", text: "Faltou D15", fromBusiness: true, createdAt: new Date("2026-11-02T09:00:00Z") },
      { igMessageId: "mid.lembrete", text: "Oi! Passando pra lembrar da sua consulta amanhã às 15h 😊", fromBusiness: true, createdAt: new Date("2026-11-03T08:00:00Z") },
      { igMessageId: "mid.resposta-atual", text: "Oi, desculpa a demora! Pode ser sim", fromBusiness: false, createdAt: new Date("2026-11-04T12:00:00Z") },
    ];
    const currentBatchIds = new Set(["mid.resposta-atual"]); // já é inserida pelo fluxo normal, fora do backfill

    const rows = buildHistoryBackfillRows(historyItems, currentBatchIds, CONVERSATION_ID);

    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.igMessageId)).toEqual(["mid.abordagem", "mid.card", "mid.lembrete"]);
    for (const row of rows) {
      expect(row.conversationId).toBe(CONVERSATION_ID);
      expect(row.direction).toBe("OUTBOUND");
      // sender AI (nunca SYSTEM) — é exatamente isso que faz a IA
      // enxergar essas mensagens no histórico (toChatHistory exclui
      // SYSTEM de propósito, ver chat-history.ts).
      expect(row.sender).toBe("AI");
      expect(row.status).toBe("SENT");
    }
  });

  it("resposta antiga do lead que porventura esteja só no histórico da Meta (não no banco): vira sender=LEAD/INBOUND", () => {
    const historyItems: Parameters<typeof buildHistoryBackfillRows>[0] = [
      { igMessageId: "mid.resposta-antiga", text: "Quanto custa?", fromBusiness: false, createdAt: new Date("2026-10-20T10:00:00Z") },
    ];

    const rows = buildHistoryBackfillRows(historyItems, new Set(), CONVERSATION_ID);

    expect(rows).toEqual([
      {
        conversationId: CONVERSATION_ID,
        direction: "INBOUND",
        sender: "LEAD",
        content: "Quanto custa?",
        igMessageId: "mid.resposta-antiga",
        sentAt: new Date("2026-10-20T10:00:00Z"),
        createdAt: new Date("2026-10-20T10:00:00Z"),
        status: "SENT",
      },
    ]);
  });

  it("Meta não devolve histórico (getInstagramConversationHistory falhou ou veio vazio): [] — nenhuma linha gravada", () => {
    const rows = buildHistoryBackfillRows([], new Set(), CONVERSATION_ID);
    expect(rows).toEqual([]);
  });

  it("exclui do backfill qualquer item que já está no lote atual do webhook, mesmo vindo de fromBusiness", () => {
    const historyItems: Parameters<typeof buildHistoryBackfillRows>[0] = [
      { igMessageId: "mid.ja-no-lote", text: "mensagem que o VEXO já vai gravar pelo fluxo normal", fromBusiness: false, createdAt: new Date("2026-11-04T12:00:00Z") },
      { igMessageId: "mid.novo", text: "mensagem de fato nova pro backfill", fromBusiness: true, createdAt: new Date("2026-11-01T10:00:00Z") },
    ];

    const rows = buildHistoryBackfillRows(historyItems, new Set(["mid.ja-no-lote"]), CONVERSATION_ID);

    expect(rows.map((r) => r.igMessageId)).toEqual(["mid.novo"]);
  });
});

// "Rodar duas vezes não duplica" — skipDuplicates é mecanismo nativo do
// Prisma (não é código nosso), mas simulamos aqui o efeito real dele contra
// um "banco" em memória, pra provar que o backfill disparando de novo numa
// conversa que já recebeu backfill antes (ex.: dois lembretes seguidos,
// cada um reabrindo a janela de staleness) nunca grava a mesma mensagem
// duas vezes.
describe("buildHistoryBackfillRows — idempotência (rodar duas vezes não duplica)", () => {
  function simulateCreateManySkipDuplicates(store: Map<string, unknown>, rows: ReturnType<typeof buildHistoryBackfillRows>) {
    let inserted = 0;
    for (const row of rows) {
      if (store.has(row.igMessageId)) continue; // mesmo efeito de skipDuplicates (igMessageId @unique)
      store.set(row.igMessageId, row);
      inserted++;
    }
    return inserted;
  }

  it("mesmo histórico da Meta processado duas vezes (ex.: lembrete reabriu a janela de staleness 2x): só grava cada mensagem uma vez", () => {
    const historyItems: Parameters<typeof buildHistoryBackfillRows>[0] = [
      { igMessageId: "mid.card", text: "Faltou D15", fromBusiness: true, createdAt: new Date("2026-11-02T09:00:00Z") },
      { igMessageId: "mid.lembrete", text: "Oi! Passando pra lembrar da sua consulta amanhã às 15h 😊", fromBusiness: true, createdAt: new Date("2026-11-03T08:00:00Z") },
    ];
    const store = new Map<string, unknown>();

    const rows1 = buildHistoryBackfillRows(historyItems, new Set(), "conv-1");
    const inserted1 = simulateCreateManySkipDuplicates(store, rows1);

    // 2ª passagem pelo mesmo histórico (a Meta devolve tudo de novo — ela
    // não sabe o que o VEXO já salvou; quem evita duplicar é o nosso lado).
    const rows2 = buildHistoryBackfillRows(historyItems, new Set(), "conv-1");
    const inserted2 = simulateCreateManySkipDuplicates(store, rows2);

    expect(inserted1).toBe(2);
    expect(inserted2).toBe(0); // nada novo pra gravar na 2ª vez
    expect(store.size).toBe(2); // sem duplicata no "banco"
  });
});

// Mensagem de endereço (📍 + Google Maps + Waze, ver clinic-location.ts).
describe("mensagem de endereço no fim da confirmação de agendamento", () => {
  const ADDRESS_FIELDS = {
    id: "clinic-1",
    accountType: "CLINIC",
    address: "Av. Paulista, 1578, Bela Vista, São Paulo - SP, 01310-200",
    googleMapsUrl: "https://maps.app.goo.gl/AbC123",
    googleMapsLat: -23.561414,
    googleMapsLng: -46.655881,
  };
  const EXPECTED_TEXT =
    "📍 Av. Paulista, 1578, Bela Vista, São Paulo - SP, 01310-200\n" +
    "Google Maps: https://vexoia.com.br/m/clinic-1\n" +
    "Waze: https://vexoia.com.br/w/clinic-1";
  const ORIGINAL_APP_URL = process.env.APP_URL;
  afterAll(() => {
    process.env.APP_URL = ORIGINAL_APP_URL;
  });
  const SEQUENCE_ON = {
    confirmationVideoUrl: "https://cdn/video.mp4",
    confirmationVideoCaption: null,
    attendanceTipMessage: null,
    attendanceFinalMessage: null,
    confirmationVideoCaptionEnabled: true,
    confirmationVideoEnabled: true,
    attendanceTipEnabled: true,
    attendanceFinalEnabled: true,
  };
  const SEQUENCE_OFF = {
    ...SEQUENCE_ON,
    confirmationVideoUrl: null,
    confirmationVideoCaptionEnabled: false,
    confirmationVideoEnabled: false,
    attendanceTipEnabled: false,
    attendanceFinalEnabled: false,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    appointmentUpdateManyMock.mockResolvedValue({ count: 1 });
    appointmentFindUniqueMock.mockResolvedValue({ scheduledAt: new Date("2026-10-08T12:00:00.000Z") });
    messageFindFirstMock.mockResolvedValue(null);
    claimAddressMessageMock.mockResolvedValue(true);
    process.env.APP_URL = "https://vexoia.com.br";
  });

  it("com sequência (vídeo etc.): endereço vira o ÚLTIMO elo, depois da frase final", async () => {
    clinicFindUniqueMock.mockResolvedValue({ ...SEQUENCE_ON, ...ADDRESS_FIELDS });
    conversationFindUniqueMock.mockResolvedValue({ lead: { phone: "21998223038" } });

    await fireAttendanceConfirmationSequence({ appointmentId: "appt-1", clinicId: "clinic-1", conversationId: "conv-1" });

    const step = JSON.parse(messageCreateMock.mock.calls[0]![0].data.pendingAttendanceStep);
    expect(step.remaining).toEqual(["video", "tip", "final", "address"]);
    expect(step.addressText).toBe(EXPECTED_TEXT);
  });

  it("com sequência mas sem endereço, ou conta Loja: nada de endereço na cadeia", async () => {
    conversationFindUniqueMock.mockResolvedValue({ lead: { phone: "21998223038" } });
    clinicFindUniqueMock.mockResolvedValue({ ...SEQUENCE_ON, ...ADDRESS_FIELDS, address: null });
    await fireAttendanceConfirmationSequence({ appointmentId: "appt-1", clinicId: "clinic-1", conversationId: "conv-1" });
    expect(JSON.parse(messageCreateMock.mock.calls[0]![0].data.pendingAttendanceStep).remaining).toEqual(["video", "tip", "final"]);

    messageCreateMock.mockClear();
    clinicFindUniqueMock.mockResolvedValue({ ...SEQUENCE_ON, ...ADDRESS_FIELDS, accountType: "STORE" });
    await fireAttendanceConfirmationSequence({ appointmentId: "appt-1", clinicId: "clinic-1", conversationId: "conv-1" });
    expect(JSON.parse(messageCreateMock.mock.calls[0]![0].data.pendingAttendanceStep).remaining).toEqual(["video", "tip", "final"]);
  });

  describe("maybeSendInstagramAddressMessage (conta sem nenhum item na sequência)", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("logo depois da confirmação: enfileira o endereço 10s depois da resposta pendente da IA", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-14T15:00:00.000Z"));
      clinicFindUniqueMock.mockResolvedValue({ ...SEQUENCE_OFF, ...ADDRESS_FIELDS });
      appointmentFindFirstMock.mockResolvedValue({ id: "appt-1", scheduleConfirmedAt: new Date("2026-12-14T14:59:50.000Z") });
      messageFindFirstMock.mockResolvedValue({ scheduledFor: new Date("2026-12-14T15:00:20.000Z") });

      await maybeSendInstagramAddressMessage({ clinicId: "clinic-1", conversationId: "conv-1" });

      expect(claimAddressMessageMock).toHaveBeenCalledWith(expect.anything(), {
        appointmentId: "appt-1",
        conversationId: "conv-1",
        content: EXPECTED_TEXT,
      });
      expect(messageCreateMock).toHaveBeenCalledWith({
        data: {
          conversationId: "conv-1",
          direction: "OUTBOUND",
          sender: "SYSTEM",
          content: EXPECTED_TEXT,
          addressCard: JSON.stringify({
            title: "Av. Paulista, 1578, Bela Vista, São Paulo - SP, 01310-200",
            buttons: [
              { title: "Abrir no Google Maps", url: "https://maps.app.goo.gl/AbC123" },
              { title: "Abrir no Waze", url: "https://waze.com/ul?ll=-23.561414,-46.655881&navigate=yes" },
            ],
          }),
          status: "PENDING",
          scheduledFor: new Date("2026-12-14T15:00:30.000Z"),
        },
      });
    });

    it("não envia: conta com sequência, conta Loja, sem endereço, agendamento antigo, ou trava recusada", async () => {
      appointmentFindFirstMock.mockResolvedValue({ id: "appt-1", scheduleConfirmedAt: new Date() });

      clinicFindUniqueMock.mockResolvedValue({ ...SEQUENCE_ON, ...ADDRESS_FIELDS });
      await maybeSendInstagramAddressMessage({ clinicId: "clinic-1", conversationId: "conv-1" });

      clinicFindUniqueMock.mockResolvedValue({ ...SEQUENCE_OFF, ...ADDRESS_FIELDS, accountType: "STORE" });
      await maybeSendInstagramAddressMessage({ clinicId: "clinic-1", conversationId: "conv-1" });

      clinicFindUniqueMock.mockResolvedValue({ ...SEQUENCE_OFF, ...ADDRESS_FIELDS, address: "" });
      await maybeSendInstagramAddressMessage({ clinicId: "clinic-1", conversationId: "conv-1" });

      clinicFindUniqueMock.mockResolvedValue({ ...SEQUENCE_OFF, ...ADDRESS_FIELDS });
      appointmentFindFirstMock.mockResolvedValue({
        id: "appt-1",
        scheduleConfirmedAt: new Date(Date.now() - ADDRESS_AFTER_BOOKING_MAX_AGE_MS - 1000),
      });
      await maybeSendInstagramAddressMessage({ clinicId: "clinic-1", conversationId: "conv-1" });

      appointmentFindFirstMock.mockResolvedValue({ id: "appt-1", scheduleConfirmedAt: new Date() });
      claimAddressMessageMock.mockResolvedValue(false);
      await maybeSendInstagramAddressMessage({ clinicId: "clinic-1", conversationId: "conv-1" });

      expect(messageCreateMock).not.toHaveBeenCalled();
      expect(claimAddressMessageMock).toHaveBeenCalledTimes(1); // só o último caso chegou até a trava
    });
  });
});

describe("agendamento novo x remarcação", () => {
  const now = new Date("2026-12-14T18:00:00.000Z");

  it("agendamento ativo ainda no futuro: é remarcação (move o mesmo)", () => {
    const existing = { id: "a", scheduledAt: new Date("2026-12-16T18:00:00.000Z") };
    expect(findReschedulableAppointment(existing, now)).toBe(existing);
  });

  it("agendamento ativo que já passou, ou nenhum: é agendamento novo", () => {
    expect(findReschedulableAppointment({ id: "a", scheduledAt: new Date("2026-12-10T18:00:00.000Z") }, now)).toBeNull();
    expect(findReschedulableAppointment(null, now)).toBeNull();
  });
});

describe("fireAttendanceConfirmationSequence — remarcação (só a frase final)", () => {
  const CLINIC = {
    confirmationVideoUrl: "https://cdn/video.mp4",
    confirmationVideoCaption: null,
    attendanceTipMessage: null,
    attendanceFinalMessage: null,
    confirmationVideoCaptionEnabled: true,
    confirmationVideoEnabled: true,
    attendanceTipEnabled: true,
    attendanceFinalEnabled: true,
    accountType: "CLINIC",
    address: "Rua A, 1",
    googleMapsUrl: "https://maps.app.goo.gl/x",
    googleMapsLat: -23.5,
    googleMapsLng: -46.6,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-07T12:00:00.000Z"));
    conversationFindUniqueMock.mockResolvedValue({ lead: { phone: "21998223038" } });
    messageFindFirstMock.mockResolvedValue(null);
    appointmentUpdateManyMock.mockResolvedValue({ count: 1 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("sequência já enviada + remarcação pendente: cria SÓ a frase final com o dia novo, sem vídeo/cafezinho/endereço", async () => {
    clinicFindUniqueMock.mockResolvedValue(CLINIC);
    appointmentFindUniqueMock.mockResolvedValue({
      scheduledAt: new Date("2026-10-09T18:00:00.000Z"),
      confirmationVideoSentAt: new Date("2026-10-01T12:00:00.000Z"),
      rescheduleFinalPendingAt: new Date("2026-10-07T11:59:00.000Z"),
    });

    const sent = await fireAttendanceConfirmationSequence({ appointmentId: "appt-1", clinicId: "clinic-1", conversationId: "conv-1" });

    expect(sent).toBe(true);
    expect(appointmentUpdateManyMock).toHaveBeenCalledWith({
      where: { id: "appt-1", rescheduleFinalPendingAt: { not: null } },
      data: { rescheduleFinalPendingAt: null },
    });
    expect(messageCreateMock).toHaveBeenCalledTimes(1);
    const data = messageCreateMock.mock.calls[0]![0].data;
    expect(data.content).toBe("Perfeito, até sexta."); // mesmo formato de hoje, com o dia NOVO
    expect(data.mediaUrl).toBeUndefined();
    expect(data.pendingAttendanceStep).toBeUndefined();
    expect(data.scheduledFor).toEqual(new Date("2026-10-07T12:00:15.000Z"));
  });

  it("sequência já enviada e nenhuma remarcação pendente, ou frase final desmarcada: nada sai", async () => {
    clinicFindUniqueMock.mockResolvedValue(CLINIC);
    appointmentFindUniqueMock.mockResolvedValue({
      scheduledAt: new Date("2026-10-09T18:00:00.000Z"),
      confirmationVideoSentAt: new Date(),
      rescheduleFinalPendingAt: null,
    });
    expect(await fireAttendanceConfirmationSequence({ appointmentId: "appt-1", clinicId: "clinic-1", conversationId: "conv-1" })).toBe(false);

    clinicFindUniqueMock.mockResolvedValue({ ...CLINIC, attendanceFinalEnabled: false });
    appointmentFindUniqueMock.mockResolvedValue({
      scheduledAt: new Date("2026-10-09T18:00:00.000Z"),
      confirmationVideoSentAt: new Date(),
      rescheduleFinalPendingAt: new Date(),
    });
    expect(await fireAttendanceConfirmationSequence({ appointmentId: "appt-1", clinicId: "clinic-1", conversationId: "conv-1" })).toBe(false);
    expect(messageCreateMock).not.toHaveBeenCalled();
  });

  it("trava já pega por outra chamada: nada sai (uma vez por remarcação)", async () => {
    clinicFindUniqueMock.mockResolvedValue(CLINIC);
    appointmentFindUniqueMock.mockResolvedValue({
      scheduledAt: new Date("2026-10-09T18:00:00.000Z"),
      confirmationVideoSentAt: new Date(),
      rescheduleFinalPendingAt: new Date(),
    });
    appointmentUpdateManyMock.mockResolvedValue({ count: 0 });
    expect(await fireAttendanceConfirmationSequence({ appointmentId: "appt-1", clinicId: "clinic-1", conversationId: "conv-1" })).toBe(false);
    expect(messageCreateMock).not.toHaveBeenCalled();
  });
});

describe("buildWhatsappClinicLocation", () => {
  const clinic = {
    name: "Clínica Demo VEXO",
    address: "Av. Paulista, 1578, Bela Vista, São Paulo - SP, 01310-200",
    googleMapsUrl: "https://maps.app.goo.gl/x",
    googleMapsLat: -23.561414,
    googleMapsLng: -46.655881,
  };

  it("com coordenadas salvas: pino com nome e endereço; texto com Maps e Waze como plano B", () => {
    expect(buildWhatsappClinicLocation(clinic)).toEqual({
      location: { latitude: -23.561414, longitude: -46.655881, name: "Clínica Demo VEXO", address: clinic.address },
      text:
        `📍 ${clinic.address}\nGoogle Maps: https://maps.app.goo.gl/x\n` +
        "Waze: https://waze.com/ul?ll=-23.561414,-46.655881&navigate=yes",
    });
  });

  it("sem coordenadas: sem pino, só o texto com os links de busca; sem endereço: nada", () => {
    const r = buildWhatsappClinicLocation({ ...clinic, googleMapsUrl: null, googleMapsLat: null, googleMapsLng: null })!;
    expect(r.location).toBeNull();
    expect(r.text).toContain("Google Maps: https://www.google.com/maps/search/?api=1&query=Av.%20Paulista");
    expect(r.text).toContain("Waze: https://waze.com/ul?q=Av.%20Paulista");
    expect(buildWhatsappClinicLocation({ ...clinic, address: " " })).toBeNull();
  });
});

describe("resolveOwnerAlertNumbers", () => {
  it("só números válidos, sem repetir o mesmo número escrito de outro jeito", () => {
    expect(resolveOwnerAlertNumbers(["(21) 99822-3038", "+55 21 99822-3038", "", "123", "11 3333-4444"])).toEqual([
      "5521998223038",
      "551133334444",
    ]);
  });
});

describe("remarcação com o WhatsApp já salvo nesta conversa", () => {
  it("a instrução da IA manda NÃO pedir o número de novo (inclusive na remarcação) e cita o final do número salvo", () => {
    const text = buildLeadWhatsappInstruction(true, "21998223038");
    expect(text).toContain("já confirmado (termina em 3038)");
    expect(text).toContain("Não peça o WhatsApp de novo, inclusive numa remarcação");
    // A frase antiga que contradizia ("SEMPRE pergunte o WhatsApp antes de confirmar") não existe mais.
    expect(text).not.toMatch(/SEMPRE pergunte|Peça o WhatsApp antes/);
  });

  it("WhatsApp ainda não confirmado nesta conversa: pede o número antes de agendar (mesmo com número de conversa antiga)", () => {
    for (const text of [buildLeadWhatsappInstruction(false, "21998223038"), buildLeadWhatsappInstruction(false, null)]) {
      expect(text).toContain("AINDA NÃO confirmado");
      expect(text).toContain("Peça o WhatsApp antes de confirmar o agendamento");
      expect(text).not.toContain("termina em");
    }
  });

  it("confirmado mas sem número salvo (dado inconsistente): pede de novo, nunca inventa", () => {
    expect(buildLeadWhatsappInstruction(true, null)).toContain("AINDA NÃO confirmado");
  });

  it("remarcação concluída: sai só a frase final com o dia novo (agendamento futuro é remarcado, não duplicado)", async () => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-14T21:00:00.000Z"));
    const existing = { id: "appt-1", scheduledAt: new Date("2026-12-16T18:00:00.000Z"), confirmationVideoSentAt: new Date() };
    expect(findReschedulableAppointment(existing, new Date())).toBe(existing);

    clinicFindUniqueMock.mockResolvedValue({
      confirmationVideoUrl: "https://cdn/video.mp4",
      confirmationVideoCaption: null,
      attendanceTipMessage: null,
      attendanceFinalMessage: null,
      confirmationVideoCaptionEnabled: true,
      confirmationVideoEnabled: true,
      attendanceTipEnabled: true,
      attendanceFinalEnabled: true,
      accountType: "CLINIC",
      address: "Rua A, 1",
      googleMapsUrl: "https://maps.app.goo.gl/x",
      googleMapsLat: -23.5,
      googleMapsLng: -46.6,
    });
    conversationFindUniqueMock.mockResolvedValue({ lead: { phone: "21998223038" } });
    messageFindFirstMock.mockResolvedValue(null);
    appointmentUpdateManyMock.mockResolvedValue({ count: 1 });
    appointmentFindUniqueMock.mockResolvedValue({
      scheduledAt: new Date("2026-12-15T12:00:00.000Z"), // amanhã 9h (Brasília)
      confirmationVideoSentAt: existing.confirmationVideoSentAt,
      rescheduleFinalPendingAt: new Date(),
    });

    const sent = await fireAttendanceConfirmationSequence({ appointmentId: "appt-1", clinicId: "clinic-1", conversationId: "conv-1" });

    expect(sent).toBe(true);
    expect(messageCreateMock).toHaveBeenCalledTimes(1);
    expect(messageCreateMock.mock.calls[0]![0].data.content).toBe("Perfeito, até amanhã.");
    vi.useRealTimers();
  });
});

describe("logAgendaCheck", () => {
  it("uma linha enxuta com o que a IA pediu e o que a agenda devolveu", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    logAgendaCheck("schedule_appointment", "conv-1", "2026-12-15T09:00", "livre");
    expect(spy).toHaveBeenCalledWith("[vexo:agenda] schedule_appointment conversa=conv-1 pediu=2026-12-15T09:00 -> livre");
    spy.mockRestore();
  });
});
