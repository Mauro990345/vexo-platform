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

// Agendamento daqui a exatamente 12h — bate o gatilho do 1º lembrete
// (fixo em 12h, ver reminders.ts) no instante em que
// "agora" é NOW, sem precisar avançar relógio dentro do teste.
function buildAppointment(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "appt-1",
    scheduledAt: new Date(NOW.getTime() + 12 * 60 * 60 * 1000),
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
      data: { appointmentId: "appt-1", hoursBefore: 12, channel: "instagram" },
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

// Um lembrete só sai se faltarem pelo menos 6h entre marcar (ou remarcar) e o
// horário em que ele sairia. Exemplos do pedido.
describe("processReminders — intervalo mínimo de 6h depois de marcar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    sendInstagramMessageMock.mockResolvedValue({ messageId: "ig-msg-1" });
    reminderLogCreateMock.mockResolvedValue({});
    conversationFindFirstMock.mockResolvedValue(null);
    ensureLeadFirstNameFromInstagramMock.mockResolvedValue(undefined);
  });
  afterEach(() => vi.useRealTimers());

  async function run(confirmed: string, scheduled: string, now: string, overrides: Record<string, unknown> = {}) {
    reminderLogCreateMock.mockClear();
    vi.setSystemTime(parseBrazilLocalDateTime(now));
    appointmentFindManyMock.mockResolvedValue([
      buildAppointment({
        scheduledAt: parseBrazilLocalDateTime(scheduled),
        scheduleConfirmedAt: parseBrazilLocalDateTime(confirmed),
        ...overrides,
      }),
    ]);
    await processReminders();
    return reminderLogCreateMock.mock.calls.map((c) => c[0].data.hoursBefore);
  }

  it("marcou às 20h pra 9h: o de 12h (21h, 1h depois) não sai; o de 3h sai", async () => {
    expect(await run("2026-10-09T20:00", "2026-10-10T09:00", "2026-10-09T21:00")).toEqual([]);
    expect(await run("2026-10-09T20:00", "2026-10-10T09:00", "2026-10-10T07:00")).toEqual([3]);
  });

  it("marcou com 3 dias de antecedência: saem os dois", async () => {
    expect(await run("2026-10-07T09:00", "2026-10-10T15:00", "2026-10-10T12:00")).toEqual([12, 3]);
  });

  it("vale pra remarcação (scheduleConfirmedAt recente) e usa createdAt quando ele não existe", async () => {
    expect(await run("2026-10-10T10:00", "2026-10-10T15:00", "2026-10-10T12:00")).toEqual([]);
    expect(
      await run("2026-10-07T09:00", "2026-10-10T15:00", "2026-10-10T12:00", {
        scheduleConfirmedAt: null,
        createdAt: parseBrazilLocalDateTime("2026-10-10T10:00"),
      })
    ).toEqual([]);
  });

  it("log antigo de 24h conta como o de 12h (não repete na troca)", async () => {
    expect(await run("2026-10-07T09:00", "2026-10-10T15:00", "2026-10-10T07:00", { reminderLogs: [{ hoursBefore: 24 }] })).toEqual([]);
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
      reminderLogs: [{ hoursBefore: 12 }],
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
      name: "vexo_lembrete_12h_v2",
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
