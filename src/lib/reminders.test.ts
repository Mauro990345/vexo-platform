import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { parseBrazilLocalDateTime } from "@/lib/timezone";

// Mocks minimalistas — mesmo padrão de dispatch.test.ts: só as peças que
// processReminders realmente usa recebem implementação de verdade.
const appointmentFindManyMock = vi.fn();
const reminderLogCreateMock = vi.fn();
const conversationFindFirstMock = vi.fn();
const messageCreateMock = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    appointment: { findMany: (...args: unknown[]) => appointmentFindManyMock(...args) },
    reminderLog: { create: (...args: unknown[]) => reminderLogCreateMock(...args) },
    conversation: { findFirst: (...args: unknown[]) => conversationFindFirstMock(...args) },
    message: { create: (...args: unknown[]) => messageCreateMock(...args) },
    $transaction: (ops: Promise<unknown>[]) => Promise.all(ops),
  },
}));

vi.mock("@/lib/whatsapp", async () => {
  const actual = await vi.importActual<typeof import("@/lib/whatsapp")>("@/lib/whatsapp");
  return {
    // formatReminderMessage/applyReminderTemplate são puras (sem I/O) —
    // mantidas reais, igual ao padrão já usado em dispatch.test.ts pras
    // constantes de delay de conversation-pipeline. sendWhatsappMessage
    // não é importada por reminders.ts (regra de produto: lembrete nunca
    // sai por WhatsApp) — nem precisa de mock aqui.
    formatReminderMessage: actual.formatReminderMessage,
    applyReminderTemplate: actual.applyReminderTemplate,
  };
});

const sendInstagramMessageMock = vi.fn();
const ensureLeadFirstNameFromInstagramMock = vi.fn();
vi.mock("@/lib/instagram", () => ({
  sendInstagramMessage: (...args: unknown[]) => sendInstagramMessageMock(...args),
  ensureLeadFirstNameFromInstagram: (...args: unknown[]) => ensureLeadFirstNameFromInstagramMock(...args),
}));

import { processReminders } from "@/lib/reminders";

const NOW = new Date("2026-10-09T12:00:00.000Z");

// Agendamento daqui a exatamente 24h — bate o gatilho do 1º lembrete
// padrão (hoursBefore=24, ver DEFAULT em reminders.ts) no instante em que
// "agora" é NOW, sem precisar avançar relógio dentro do teste.
function buildAppointment(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "appt-1",
    scheduledAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
    // Marcado bem antes (dias atrás) por padrão — mais de 24h de
    // antecedência, pra não disparar sozinha a nova regra de "marcado em
    // cima da hora" nos testes que não são sobre ela (ver describe
    // dedicado abaixo). createdAt cai no mesmo valor por padrão porque
    // scheduleConfirmedAt só existe a partir desta mudança.
    scheduleConfirmedAt: new Date(NOW.getTime() - 5 * 24 * 60 * 60 * 1000),
    createdAt: new Date(NOW.getTime() - 5 * 24 * 60 * 60 * 1000),
    lead: { id: "lead-1", name: "Maria Lima", phone: "21998223038", igScopedId: "ig-scoped-1" },
    clinic: {
      reminderConfig: null,
      instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
    },
    reminderLogs: [],
    ...overrides,
  };
}

// Regra de produto: o WhatsApp da clínica serve só pra confirmação de
// agendamento (ver maybeSendWhatsappConfirmation, conversation-pipeline.ts)
// — lembrete SEMPRE por Instagram, nunca por WhatsApp, mesmo com telefone
// do lead salvo.
describe("processReminders — sempre por Instagram, nunca por WhatsApp", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    sendInstagramMessageMock.mockResolvedValue({ messageId: "ig-msg-1" });
    reminderLogCreateMock.mockResolvedValue({});
    conversationFindFirstMock.mockResolvedValue(null);
    messageCreateMock.mockResolvedValue({});
    // undefined (nome desconhecido) por padrão — testes que precisam de um
    // nome resolvido configuram isto explicitamente.
    ensureLeadFirstNameFromInstagramMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("com telefone do lead salvo: ainda assim envia por Instagram, não por WhatsApp", async () => {
    const appt = buildAppointment();
    appointmentFindManyMock.mockResolvedValue([appt]);

    const result = await processReminders();

    expect(result.sent).toBe(1);
    expect(sendInstagramMessageMock).toHaveBeenCalledTimes(1);
    expect(reminderLogCreateMock).toHaveBeenCalledWith({
      data: { appointmentId: "appt-1", hoursBefore: 24, channel: "instagram" },
    });
  });

  it("sem Instagram conectado: não envia nada e não registra (tentado de novo no próximo ciclo, sem reminderLog)", async () => {
    const appt = buildAppointment({
      clinic: { ...buildAppointment().clinic, instagramAccount: null },
    });
    appointmentFindManyMock.mockResolvedValue([appt]);

    const result = await processReminders();

    expect(result.sent).toBe(0);
    expect(sendInstagramMessageMock).not.toHaveBeenCalled();
    expect(reminderLogCreateMock).not.toHaveBeenCalled();
  });

  it("sem telefone do lead: envia por Instagram mesmo assim (telefone nunca foi condição pro Instagram)", async () => {
    const appt = buildAppointment({
      lead: { ...buildAppointment().lead, phone: null },
    });
    appointmentFindManyMock.mockResolvedValue([appt]);

    const result = await processReminders();

    expect(result.sent).toBe(1);
    expect(sendInstagramMessageMock).toHaveBeenCalledTimes(1);
  });
});

// Bug real reportado (mesma causa do bug da Reativação): texto customizado
// de lembrete (ReminderConfig.firstMessageTemplate) com {{primeiro_nome}}
// saía literal quando o lead não tinha nome salvo.
describe("processReminders — template customizado com {{primeiro_nome}}/{{data_horario}}", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    sendInstagramMessageMock.mockResolvedValue({ messageId: "ig-msg-1" });
    reminderLogCreateMock.mockResolvedValue({});
    conversationFindFirstMock.mockResolvedValue(null);
    messageCreateMock.mockResolvedValue({});
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("nome resolvido ao vivo (ensureLeadFirstNameFromInstagram): renderiza o template customizado com o nome", async () => {
    ensureLeadFirstNameFromInstagramMock.mockResolvedValue("Maria Lima");
    const appt = buildAppointment({
      clinic: {
        reminderConfig: { firstMessageTemplate: "Oi, {{primeiro_nome}}! Nos vemos {{data_horario}}.", secondMessageTemplate: null, hoursBefore: [24, 3] },
        instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
      },
    });
    appointmentFindManyMock.mockResolvedValue([appt]);

    await processReminders();

    const [sentPayload] = sendInstagramMessageMock.mock.calls[0] as [{ text: string }];
    expect(sentPayload.text).toContain("Oi, Maria!");
    expect(sentPayload.text).not.toMatch(/\{\{/);
  });

  it("nome desconhecido (API não devolve nome): remove a variável do template customizado com limpeza, nunca literal", async () => {
    ensureLeadFirstNameFromInstagramMock.mockResolvedValue(undefined);
    const appt = buildAppointment({
      lead: { ...buildAppointment().lead, name: null },
      clinic: {
        reminderConfig: { firstMessageTemplate: "Oi, {{primeiro_nome}}! Passando para lembrar.", secondMessageTemplate: null, hoursBefore: [24, 3] },
        instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
      },
    });
    appointmentFindManyMock.mockResolvedValue([appt]);

    await processReminders();

    const [sentPayload] = sendInstagramMessageMock.mock.calls[0] as [{ text: string }];
    expect(sentPayload.text).toBe("Oi! Passando para lembrar.");
    expect(sentPayload.text).not.toMatch(/\{\{/);
  });

  it("resolve o nome no máximo uma vez por agendamento, mesmo com 1º e 2º lembrete devidos no mesmo ciclo", async () => {
    ensureLeadFirstNameFromInstagramMock.mockResolvedValue("Maria Lima");
    const appt = buildAppointment({
      // scheduledAt a 3h de NOW (bate o gatilho dos DOIS lembretes padrão
      // ao mesmo tempo: 24h já passou do trigger, 3h também).
      scheduledAt: new Date(NOW.getTime() + 3 * 60 * 60 * 1000),
      clinic: {
        reminderConfig: null,
        instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
      },
    });
    appointmentFindManyMock.mockResolvedValue([appt]);

    const result = await processReminders();

    expect(result.sent).toBe(2);
    expect(ensureLeadFirstNameFromInstagramMock).toHaveBeenCalledTimes(1);
  });
});

// Fix pedido pelo cliente: lembrete só gravava em ReminderLog, nunca em
// Message — a IA nunca via o lembrete no histórico da conversa. Agora
// também grava uma Message (sender "AI", nunca "SYSTEM" — toChatHistory
// exclui SYSTEM do contexto da IA de propósito, ver chat-history.ts), SÓ
// quando já existe uma Conversation pra este lead (nunca cria uma nova —
// regra de produto: não inflar o banco com conversa de quem nunca
// respondeu no Instagram).
describe("processReminders — lembrete também grava em Message (visível pra IA)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    sendInstagramMessageMock.mockResolvedValue({ messageId: "ig-msg-lembrete-1" });
    reminderLogCreateMock.mockResolvedValue({});
    messageCreateMock.mockResolvedValue({});
    ensureLeadFirstNameFromInstagramMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("conversa já existe pra este lead: grava Message com sender AI, direction OUTBOUND e o igMessageId do envio", async () => {
    conversationFindFirstMock.mockResolvedValue({ id: "conv-1" });
    const appt = buildAppointment();
    appointmentFindManyMock.mockResolvedValue([appt]);

    await processReminders();

    expect(conversationFindFirstMock).toHaveBeenCalledWith({
      where: { leadId: "lead-1" },
      orderBy: { createdAt: "desc" },
    });
    expect(messageCreateMock).toHaveBeenCalledTimes(1);
    const [{ data }] = messageCreateMock.mock.calls[0] as [{ data: Record<string, unknown> }];
    expect(data.conversationId).toBe("conv-1");
    expect(data.sender).toBe("AI");
    expect(data.direction).toBe("OUTBOUND");
    expect(data.channel).toBe("INSTAGRAM");
    expect(data.igMessageId).toBe("ig-msg-lembrete-1");
    expect(data.status).toBe("SENT");
  });

  it("lead nunca respondeu no Instagram (sem Conversation ainda): NÃO cria Conversation nem Message — só o ReminderLog de sempre", async () => {
    conversationFindFirstMock.mockResolvedValue(null);
    const appt = buildAppointment();
    appointmentFindManyMock.mockResolvedValue([appt]);

    const result = await processReminders();

    expect(result.sent).toBe(1); // lembrete foi enviado normalmente
    expect(messageCreateMock).not.toHaveBeenCalled();
    expect(reminderLogCreateMock).toHaveBeenCalledTimes(1); // comportamento de sempre, preservado
  });

  it("2º lembrete do mesmo agendamento também grava sua própria Message (uma por lembrete, não uma só pro agendamento)", async () => {
    conversationFindFirstMock.mockResolvedValue({ id: "conv-1" });
    const appt = buildAppointment({
      scheduledAt: new Date(NOW.getTime() + 3 * 60 * 60 * 1000), // bate 24h e 3h juntos
    });
    appointmentFindManyMock.mockResolvedValue([appt]);

    const result = await processReminders();

    expect(result.sent).toBe(2);
    expect(messageCreateMock).toHaveBeenCalledTimes(2);
  });
});

// Pedido explícito: lembrete mais longo (maior valor configurado) nunca sai
// quando o lead marcou com 24h ou menos de antecedência — senão ele chega
// poucas horas depois de marcar, deixando óbvio que é automático.
describe("processReminders — regra de antecedência (24h ou menos ao marcar)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    sendInstagramMessageMock.mockResolvedValue({ messageId: "ig-msg-1" });
    reminderLogCreateMock.mockResolvedValue({});
    conversationFindFirstMock.mockResolvedValue(null);
    messageCreateMock.mockResolvedValue({});
    ensureLeadFirstNameFromInstagramMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("marcado com 18h de antecedência (exemplo do pedido): só o lembrete de 3h sai, nunca o de 12h", async () => {
    const scheduledAt = new Date(NOW.getTime() + 3 * 60 * 60 * 1000); // bate o gatilho do lembrete de 3h agora
    const appt = buildAppointment({
      scheduledAt,
      scheduleConfirmedAt: new Date(scheduledAt.getTime() - 18 * 60 * 60 * 1000), // marcado 18h antes
      clinic: {
        reminderConfig: { firstMessageTemplate: null, secondMessageTemplate: null, hoursBefore: [12, 3] },
        instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
      },
    });
    appointmentFindManyMock.mockResolvedValue([appt]);

    const result = await processReminders();

    expect(result.sent).toBe(1);
    expect(reminderLogCreateMock).toHaveBeenCalledWith({
      data: { appointmentId: "appt-1", hoursBefore: 3, channel: "instagram" },
    });
  });

  it("marcado com 42h de antecedência (exemplo do pedido): os dois lembretes saem normalmente", async () => {
    const scheduledAt = new Date(NOW.getTime() + 3 * 60 * 60 * 1000); // bate o gatilho dos dois agora
    const appt = buildAppointment({
      scheduledAt,
      scheduleConfirmedAt: new Date(scheduledAt.getTime() - 42 * 60 * 60 * 1000),
      clinic: {
        reminderConfig: { firstMessageTemplate: null, secondMessageTemplate: null, hoursBefore: [12, 3] },
        instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
      },
    });
    appointmentFindManyMock.mockResolvedValue([appt]);

    const result = await processReminders();

    expect(result.sent).toBe(2);
  });

  it("marcado exatamente com 24h de antecedência: ainda conta como 'curto' — só o lembrete mais curto sai", async () => {
    const scheduledAt = new Date(NOW.getTime() + 2 * 60 * 60 * 1000);
    const appt = buildAppointment({
      scheduledAt,
      scheduleConfirmedAt: new Date(scheduledAt.getTime() - 24 * 60 * 60 * 1000),
      clinic: {
        reminderConfig: { firstMessageTemplate: null, secondMessageTemplate: null, hoursBefore: [12, 3] },
        instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
      },
    });
    appointmentFindManyMock.mockResolvedValue([appt]);

    const result = await processReminders();

    expect(result.sent).toBe(1);
    expect(reminderLogCreateMock).toHaveBeenCalledWith({
      data: { appointmentId: "appt-1", hoursBefore: 3, channel: "instagram" },
    });
  });

  it("lembrete cujo horário já tinha passado quando o agendamento foi marcado: não sai (mesmo sendo o lembrete curto)", async () => {
    // Marcado só 2h antes da avaliação: na hora de marcar, o horário do
    // lembrete de 3h antes já tinha passado (seria antes de marcar).
    const scheduledAt = new Date(NOW.getTime() + 1 * 60 * 60 * 1000); // avaliação em 1h
    const appt = buildAppointment({
      scheduledAt,
      scheduleConfirmedAt: new Date(scheduledAt.getTime() - 2 * 60 * 60 * 1000), // marcado 2h antes
      clinic: {
        reminderConfig: { firstMessageTemplate: null, secondMessageTemplate: null, hoursBefore: [12, 3] },
        instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
      },
    });
    appointmentFindManyMock.mockResolvedValue([appt]);

    const result = await processReminders();

    expect(result.sent).toBe(0);
    expect(sendInstagramMessageMock).not.toHaveBeenCalled();
  });

  it("sem scheduleConfirmedAt (agendamento antigo): usa createdAt como aproximação", async () => {
    const scheduledAt = new Date(NOW.getTime() + 3 * 60 * 60 * 1000); // bate o gatilho do lembrete de 3h agora
    const appt = buildAppointment({
      scheduledAt,
      scheduleConfirmedAt: null,
      createdAt: new Date(scheduledAt.getTime() - 18 * 60 * 60 * 1000),
      clinic: {
        reminderConfig: { firstMessageTemplate: null, secondMessageTemplate: null, hoursBefore: [12, 3] },
        instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
      },
    });
    appointmentFindManyMock.mockResolvedValue([appt]);

    const result = await processReminders();

    expect(result.sent).toBe(1);
    expect(reminderLogCreateMock).toHaveBeenCalledWith({
      data: { appointmentId: "appt-1", hoursBefore: 3, channel: "instagram" },
    });
  });

  it("só um lembrete configurado: a regra de 24h não se aplica (nada pra 'só mandar o mais curto')", async () => {
    const scheduledAt = new Date(NOW.getTime() + 3 * 60 * 60 * 1000); // bate o gatilho do lembrete de 3h agora
    const appt = buildAppointment({
      scheduledAt,
      scheduleConfirmedAt: new Date(scheduledAt.getTime() - 10 * 60 * 60 * 1000), // marcado 10h antes
      clinic: {
        reminderConfig: { firstMessageTemplate: null, secondMessageTemplate: null, hoursBefore: [3] },
        instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
      },
    });
    appointmentFindManyMock.mockResolvedValue([appt]);

    const result = await processReminders();

    expect(result.sent).toBe(1);
  });
});

// Pedido explícito: lembrete nunca de madrugada — se cair antes das 7h de
// Brasília, empurra pras 7h; se depois disso sobrar menos de 2h até a
// avaliação, não envia. Mesmos três exemplos do pedido do usuário.
describe("processReminders — nunca antes das 7h de Brasília", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    sendInstagramMessageMock.mockResolvedValue({ messageId: "ig-msg-1" });
    reminderLogCreateMock.mockResolvedValue({});
    conversationFindFirstMock.mockResolvedValue(null);
    messageCreateMock.mockResolvedValue({});
    ensureLeadFirstNameFromInstagramMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("exemplo 1: marcou às 15h pra amanhã às 9h (18h) — o lembrete de 3h cairia às 6h, sai às 7h (2h antes)", async () => {
    const scheduledAt = parseBrazilLocalDateTime("2026-10-10T09:00");
    const confirmedAt = parseBrazilLocalDateTime("2026-10-09T15:00");
    const appt = buildAppointment({
      scheduledAt,
      scheduleConfirmedAt: confirmedAt,
      clinic: {
        reminderConfig: { firstMessageTemplate: null, secondMessageTemplate: null, hoursBefore: [12, 3] },
        instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
      },
    });
    appointmentFindManyMock.mockResolvedValue([appt]);

    // Ainda não deu 7h — não sai às 6h (hora "crua" do lembrete).
    vi.setSystemTime(parseBrazilLocalDateTime("2026-10-10T06:00"));
    expect((await processReminders()).sent).toBe(0);

    // Deu 7h — sai agora, empurrado.
    vi.setSystemTime(parseBrazilLocalDateTime("2026-10-10T07:00"));
    const result = await processReminders();
    expect(result.sent).toBe(1);
    expect(reminderLogCreateMock).toHaveBeenCalledWith({
      data: { appointmentId: "appt-1", hoursBefore: 3, channel: "instagram" },
    });
  });

  it("exemplo 2: marcou às 15h pra amanhã às 8h — o lembrete de 3h cairia às 5h, empurraria pras 7h, mas sobraria só 1h: não envia", async () => {
    const scheduledAt = parseBrazilLocalDateTime("2026-10-10T08:00");
    const confirmedAt = parseBrazilLocalDateTime("2026-10-09T15:00");
    const appt = buildAppointment({
      scheduledAt,
      scheduleConfirmedAt: confirmedAt,
      clinic: {
        reminderConfig: { firstMessageTemplate: null, secondMessageTemplate: null, hoursBefore: [12, 3] },
        instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
      },
    });
    appointmentFindManyMock.mockResolvedValue([appt]);

    vi.setSystemTime(parseBrazilLocalDateTime("2026-10-10T07:00"));
    expect((await processReminders()).sent).toBe(0);

    // Nem em nenhum outro momento antes da avaliação.
    vi.setSystemTime(parseBrazilLocalDateTime("2026-10-10T07:59"));
    expect((await processReminders()).sent).toBe(0);
    expect(sendInstagramMessageMock).not.toHaveBeenCalled();
  });

  it("exemplo 3: marcou às 15h pra depois de amanhã às 9h (42h) — os dois saem; 12h às 21h do dia anterior (sem empurrar), 3h empurrado pras 7h", async () => {
    const scheduledAt = parseBrazilLocalDateTime("2026-10-11T09:00");
    const confirmedAt = parseBrazilLocalDateTime("2026-10-09T15:00");
    const appt = buildAppointment({
      scheduledAt,
      scheduleConfirmedAt: confirmedAt,
      clinic: {
        reminderConfig: { firstMessageTemplate: null, secondMessageTemplate: null, hoursBefore: [12, 3] },
        instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
      },
    });
    appointmentFindManyMock.mockResolvedValue([appt]);

    // 21h do dia anterior: horário do 1º lembrete (12h antes), já não é
    // madrugada, não precisa empurrar.
    vi.setSystemTime(parseBrazilLocalDateTime("2026-10-10T21:00"));
    expect((await processReminders()).sent).toBe(1);
    expect(reminderLogCreateMock).toHaveBeenCalledWith({
      data: { appointmentId: "appt-1", hoursBefore: 12, channel: "instagram" },
    });

    // Simula o 1º lembrete já registrado (ReminderLog real, não mockado,
    // teria essa linha) antes do 2º ciclo — senão o mock devolveria o mesmo
    // agendamento "virgem" e o 12h sairia de novo.
    appointmentFindManyMock.mockResolvedValue([{ ...appt, reminderLogs: [{ hoursBefore: 12 }] }]);

    // 7h do dia da avaliação: horário do 2º lembrete (3h antes, cairia às
    // 6h) empurrado pras 7h.
    vi.setSystemTime(parseBrazilLocalDateTime("2026-10-11T07:00"));
    const result = await processReminders();
    expect(result.sent).toBe(1);
    expect(reminderLogCreateMock).toHaveBeenCalledWith({
      data: { appointmentId: "appt-1", hoursBefore: 3, channel: "instagram" },
    });
  });

  it("lembrete que já cai às 7h ou depois: não é afetado (continua saindo no horário exato)", async () => {
    const scheduledAt = parseBrazilLocalDateTime("2026-10-10T20:00");
    const confirmedAt = parseBrazilLocalDateTime("2026-10-09T15:00"); // >24h de antecedência
    const appt = buildAppointment({
      scheduledAt,
      scheduleConfirmedAt: confirmedAt,
      clinic: {
        reminderConfig: { firstMessageTemplate: null, secondMessageTemplate: null, hoursBefore: [12, 3] },
        instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
      },
    });
    appointmentFindManyMock.mockResolvedValue([appt]);

    // 12h antes de 20h = 8h, já depois das 7h — sai no horário exato.
    vi.setSystemTime(parseBrazilLocalDateTime("2026-10-10T08:00"));
    const result = await processReminders();
    expect(result.sent).toBe(1);
    expect(reminderLogCreateMock).toHaveBeenCalledWith({
      data: { appointmentId: "appt-1", hoursBefore: 12, channel: "instagram" },
    });
  });
});

describe("processReminders — conta com WhatsApp oficial", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    reminderLogCreateMock.mockResolvedValue({});
    messageCreateMock.mockResolvedValue({});
    conversationFindFirstMock.mockResolvedValue({ id: "conv-1" });
  });
  afterEach(() => vi.useRealTimers());

  function cloudAppointment() {
    return buildAppointment({
      clinic: {
        name: "Clínica Bela Vida",
        address: "Rua A, 1",
        reminderConfig: { hoursBefore: [24], firstMessageTemplate: null, secondMessageTemplate: null },
        instagramAccount: { accessTokenEnc: "enc-token", igUserId: "ig-user-1" },
        whatsappCloudAccount: { id: "cloud-1" },
      },
    });
  }

  it("enfileira o modelo de lembrete pelo oficial, grava o ReminderLog e NÃO manda pelo Instagram", async () => {
    appointmentFindManyMock.mockResolvedValueOnce([cloudAppointment()]);

    await processReminders();

    expect(sendInstagramMessageMock).not.toHaveBeenCalled();
    expect(reminderLogCreateMock).toHaveBeenCalledWith({ data: expect.objectContaining({ channel: "whatsapp-oficial" }) });
    const data = messageCreateMock.mock.calls[0]![0].data;
    expect(data).toMatchObject({ channel: "WHATSAPP", status: "PENDING", conversationId: "conv-1" });
    expect(JSON.parse(data.whatsappTemplate)).toMatchObject({
      name: "vexo_lembrete_consulta",
      params: { nome: "Maria", clinica: "Clínica Bela Vida", endereco: "Rua A, 1" },
    });
  });

  it("lead sem telefone: continua pelo Instagram como hoje", async () => {
    const appt = cloudAppointment();
    (appt.lead as { phone: string | null }).phone = null;
    appointmentFindManyMock.mockResolvedValueOnce([appt]);
    sendInstagramMessageMock.mockResolvedValue({ messageId: "ig-msg-1" });
    ensureLeadFirstNameFromInstagramMock.mockResolvedValue("Maria");

    await processReminders();

    expect(sendInstagramMessageMock).toHaveBeenCalledTimes(1);
  });
});
