import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const followUpStepFindManyMock = vi.fn();
const followUpSettingsFindUniqueMock = vi.fn();
const followUpLogFindManyMock = vi.fn();
const followUpLogFindFirstMock = vi.fn();
const followUpLogCreateMock = vi.fn();
const messageCreateMock = vi.fn();
const followUpLogUpdateMock = vi.fn();
const conversationFindManyMock = vi.fn();
const conversationUpdateMock = vi.fn();
const classifyConversationMock = vi.fn();
const cloudMessageFindFirstMock = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    followUpStep: { findMany: (...args: unknown[]) => followUpStepFindManyMock(...args) },
    followUpSettings: { findUnique: (...args: unknown[]) => followUpSettingsFindUniqueMock(...args) },
    followUpLog: {
      findMany: (...args: unknown[]) => followUpLogFindManyMock(...args),
      findFirst: (...args: unknown[]) => followUpLogFindFirstMock(...args),
      create: (...args: unknown[]) => followUpLogCreateMock(...args),
      update: (...args: unknown[]) => followUpLogUpdateMock(...args),
      updateMany: vi.fn(),
    },
    conversation: {
      findMany: (...args: unknown[]) => conversationFindManyMock(...args),
      update: (...args: unknown[]) => conversationUpdateMock(...args),
    },
    message: { create: (...args: unknown[]) => messageCreateMock(...args), deleteMany: vi.fn() },
    whatsappCloudMessage: { findFirst: (...args: unknown[]) => cloudMessageFindFirstMock(...args) },
    $transaction: (ops: unknown[]) => Promise.all(ops),
  },
}));

vi.mock("@/lib/anthropic", () => ({
  classifyConversation: (...args: unknown[]) => classifyConversationMock(...args),
}));

import {
  leadFirstName,
  applyTemplateVariables,
  renderFollowUpMessage,
  dispatchFollowUpSteps,
  processSilentConversations,
  isFollowUpMessage,
} from "@/lib/follow-up";

// Bug real corrigido: ao cair pro igUsername (Lead.name ausente), o nome
// saía com o @ inteiro sempre que ele tinha ponto (ex.: "mauro.iphone") —
// o split por espaço de antes não tinha efeito nenhum nesse caso, já que
// usernames do Instagram não têm espaço. Essa função alimenta
// {{primeiro_nome}} tanto nos templates de follow-up/lembrete quanto no
// prompt de conversação da IA (ver applyTemplateVariables em
// conversation-pipeline.ts).
describe("leadFirstName", () => {
  it("@ com ponto usa só a parte antes do primeiro ponto", () => {
    expect(leadFirstName({ name: null, igUsername: "mauro.iphone" })).toBe("mauro");
  });

  it("@ sem ponto usa ele inteiro", () => {
    expect(leadFirstName({ name: null, igUsername: "luiscarlos" })).toBe("luiscarlos");
  });

  it("@ com mais de um ponto usa só a parte antes do PRIMEIRO ponto", () => {
    expect(leadFirstName({ name: null, igUsername: "ana.paula.clinica" })).toBe("ana");
  });

  it("Lead.name tem prioridade sobre o @ — continua pegando o primeiro nome por espaço, sem aplicar a regra do ponto", () => {
    expect(leadFirstName({ name: "Maria Silva", igUsername: "maria.silva.oficial" })).toBe("Maria");
  });

  it("sem nome nem @, devolve string vazia", () => {
    expect(leadFirstName({ name: null, igUsername: null })).toBe("");
  });

  it("nome em branco (só espaços) cai pro @ normalmente", () => {
    expect(leadFirstName({ name: "   ", igUsername: "joao.pedro" })).toBe("joao");
  });
});

describe("applyTemplateVariables", () => {
  it("substitui {{primeiro_nome}} pelo nome derivado do @ quando não há Lead.name", () => {
    const result = applyTemplateVariables("Oi, {{primeiro_nome}}! Tudo bem?", { name: null, igUsername: "mauro.iphone" });
    expect(result).toBe("Oi, mauro! Tudo bem?");
  });
});

// Usada pelos PASSOS de follow-up (dispatchFollowUpSteps) — NÃO pelo
// prompt da IA (que continua em applyTemplateVariables, acima, intocado,
// mesmo teste/comportamento de sempre). Mesma fonte de nome (leadFirstName,
// com o fallback pro @ preservado), só a limpeza final muda: bug real
// corrigido aqui — nome vazio virava string vazia literal no lugar da
// variável ("Oi {{primeiro_nome}}, tudo bem?" -> "Oi , tudo bem?").
describe("renderFollowUpMessage", () => {
  it("nome conhecido: substitui normalmente, mesmo comportamento de applyTemplateVariables", () => {
    const result = renderFollowUpMessage("Oi, {{primeiro_nome}}! Tudo bem?", { name: null, igUsername: "mauro.iphone" });
    expect(result).toBe("Oi, mauro! Tudo bem?");
  });

  it('"Oi {{primeiro_nome}}, tudo bem?" sem Lead.name nem @ (nome vazio): remove a variável com limpeza, nunca deixa resíduo', () => {
    const result = renderFollowUpMessage("Oi {{primeiro_nome}}, tudo bem?", { name: null, igUsername: null });
    expect(result).not.toMatch(/\{\{/);
    expect(result).toBe("Oi, tudo bem?");
  });

  it("qualquer outra variável que a clínica digite por engano (ex.: {{data_horario}}) também é removida, nunca sai literal", () => {
    const result = renderFollowUpMessage("Combinamos para {{data_horario}}, certo?", { name: "Ana", igUsername: null });
    expect(result).not.toMatch(/\{\{/);
  });
});

// Usada pra rotular o histórico mandado à IA de conversação (ver
// toLabeledChatHistory, chat-history.ts, e o uso em
// conversation-pipeline.ts) — identifica uma Message de follow-up sem
// nenhuma coluna nova em Message (sem migration), só pelo intervalo
// [triggeredAt, respondedAt] de cada FollowUpLog da conversa.
describe("isFollowUpMessage", () => {
  it("createdAt dentro de [triggeredAt, respondedAt] conta como follow-up", () => {
    const windows = [{ triggeredAt: new Date("2026-10-17T10:00:00Z"), respondedAt: new Date("2026-10-20T18:00:00Z") }];
    expect(isFollowUpMessage(new Date("2026-10-18T12:00:00Z"), windows)).toBe(true);
  });

  it("createdAt fora de qualquer janela não conta como follow-up", () => {
    const windows = [{ triggeredAt: new Date("2026-10-17T10:00:00Z"), respondedAt: new Date("2026-10-20T18:00:00Z") }];
    expect(isFollowUpMessage(new Date("2026-10-14T12:00:00Z"), windows)).toBe(false);
  });

  it("respondedAt null (sequência ainda aberta) vale do triggeredAt até agora, sem limite superior", () => {
    const windows = [{ triggeredAt: new Date("2026-10-17T10:00:00Z"), respondedAt: null }];
    expect(isFollowUpMessage(new Date("2026-10-25T09:00:00Z"), windows)).toBe(true);
  });

  it("createdAt EXATAMENTE igual a triggeredAt ou respondedAt conta como follow-up (limites inclusivos)", () => {
    const triggeredAt = new Date("2026-10-17T10:00:00Z");
    const respondedAt = new Date("2026-10-20T18:00:00Z");
    const windows = [{ triggeredAt, respondedAt }];
    expect(isFollowUpMessage(triggeredAt, windows)).toBe(true);
    expect(isFollowUpMessage(respondedAt, windows)).toBe(true);
  });

  it("sem nenhuma janela (conversa nunca entrou em follow-up), nada conta como follow-up", () => {
    expect(isFollowUpMessage(new Date("2026-10-18T12:00:00Z"), [])).toBe(false);
  });
});

// Bug real corrigido: um passo de follow-up que vencia com a janela de
// envio fechada (ver FollowUpSettings.windowStart/EndMinute, /crm/follow-up)
// era ADIADO pro próximo horário válido — a mensagem saía mesmo assim, só
// mais tarde. Comportamento pedido: nesse caso o passo deve ser DESCARTADO
// (pulado), nunca enviado quando a janela abrir depois.
describe("dispatchFollowUpSteps", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    followUpSettingsFindUniqueMock.mockResolvedValue(null); // usa os defaults: seg-sex, 08:00-18:00 (Brasília)
    followUpLogUpdateMock.mockResolvedValue({});
    messageCreateMock.mockResolvedValue({});
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function mockOneSilenceStep(now: Date) {
    followUpStepFindManyMock.mockImplementation(({ where }: { where: { trigger: string } }) =>
      Promise.resolve(
        where.trigger === "SILENCE"
          ? [{ id: "step-1", order: 0, offsetHours: 0, content: "Oi {{primeiro_nome}}, tudo bem?", attachmentUrl: null, channel: "INSTAGRAM" }]
          : []
      )
    );
    followUpLogFindManyMock.mockResolvedValue([
      {
        id: "log-1",
        trigger: "SILENCE",
        lastStepIndex: null,
        lastStepSentAt: null,
        triggeredAt: new Date(now.getTime() - 60_000), // já venceu (offsetHours=0)
        conversationId: "conv-1",
        conversation: {
          lastLeadMessageAt: null,
          lead: { name: "Ana", igUsername: null, phone: null },
          appointments: [],
        },
      },
    ]);
  }

  it("passo vence com a janela de envio FECHADA: é descartado (sem mensagem), e a sequência avança mesmo assim", async () => {
    // 2026-01-06 é terça — 07:30 UTC = 04:30 em Brasília (UTC-3), antes da
    // janela padrão abrir (08:00).
    const now = new Date("2026-01-06T07:30:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(now);
    mockOneSilenceStep(now);

    const dispatched = await dispatchFollowUpSteps();

    expect(dispatched).toBe(0);
    expect(messageCreateMock).not.toHaveBeenCalled();
    // A sequência avança (lastStepIndex=0) mesmo sem enviar nada — o próximo
    // passo da sequência continua contado a partir de AGORA, não do horário
    // em que a janela eventualmente abriria.
    expect(followUpLogUpdateMock).toHaveBeenCalledWith({
      where: { id: "log-1" },
      data: { lastStepIndex: 0, lastStepSentAt: now },
    });
  });

  it("passo vence com a janela de envio ABERTA: é enviado normalmente", async () => {
    // Mesmo dia — 13:00 UTC = 10:00 em Brasília, dentro da janela 08:00-18:00.
    const now = new Date("2026-01-06T13:00:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(now);
    mockOneSilenceStep(now);

    const dispatched = await dispatchFollowUpSteps();

    expect(dispatched).toBe(1);
    expect(messageCreateMock).toHaveBeenCalledTimes(1);
    expect(messageCreateMock.mock.calls[0]![0]).toMatchObject({
      data: {
        conversationId: "conv-1",
        content: "Oi Ana, tudo bem?",
        status: "PENDING",
        scheduledFor: now,
      },
    });
    expect(followUpLogUpdateMock).toHaveBeenCalledWith({
      where: { id: "log-1" },
      data: { lastStepIndex: 0, lastStepSentAt: now },
    });
  });
});

describe("dispatchFollowUpSteps — Não compareceu (WhatsApp oficial)", () => {
  // Terça, 10h em Brasília.
  const now = new Date("2027-01-05T13:00:00.000Z");
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(now);
    followUpSettingsFindUniqueMock.mockResolvedValue(null);
    followUpStepFindManyMock.mockResolvedValue([]);
    cloudMessageFindFirstMock.mockResolvedValue(null);
  });
  afterEach(() => vi.useRealTimers());

  function mockLog(triggeredAt: Date) {
    followUpLogFindManyMock.mockResolvedValue([
      {
        id: "log-1",
        trigger: "NO_SHOW",
        lastStepIndex: null,
        lastStepSentAt: null,
        triggeredAt,
        conversationId: "conv-1",
        conversation: {
          lastLeadMessageAt: null,
          previousStatus: "SCHEDULED",
          clinic: { whatsappCloudAccount: { id: "cloud-1" } },
          lead: { name: "Ana Lima", igUsername: null, phone: "21998223038" },
          appointments: [],
        },
      },
    ]);
  }

  it("3h após o clique: enfileira o modelo do passo 1", async () => {
    mockLog(hoursAgo(3));
    expect(await dispatchFollowUpSteps()).toBe(1);
    const data = messageCreateMock.mock.calls[0]![0].data;
    expect(data).toMatchObject({ channel: "WHATSAPP", content: "Oi, Ana! Sentimos sua falta na avaliação. Está tudo bem por aí?" });
    expect(JSON.parse(data.whatsappTemplate)).toEqual({ name: "vexo_faltou_1", params: { nome: "Ana" } });
  });

  it("antes das 3h, ou falta marcada antes da sequência nova: nada", async () => {
    mockLog(hoursAgo(2));
    await dispatchFollowUpSteps();
    mockLog(new Date("2026-01-01T00:00:00.000Z"));
    await dispatchFollowUpSteps();
    expect(messageCreateMock).not.toHaveBeenCalled();
  });

  it("respondeu pelo WhatsApp: para, mesmo antes do passo vencer", async () => {
    mockLog(hoursAgo(1));
    cloudMessageFindFirstMock.mockResolvedValue({ id: "in-1" });
    await dispatchFollowUpSteps();
    expect(messageCreateMock).not.toHaveBeenCalled();
    expect(conversationUpdateMock).toHaveBeenCalledWith({ where: { id: "conv-1" }, data: { status: "SCHEDULED" } });
  });
});

// Bug real corrigido: a checagem de "já tem follow-up em andamento" só
// olhava logs ABERTOS (respondedAt: null). Um lead que já recebeu a
// sequência SILENCE, respondeu (fechando o log via cancelPendingFollowUp)
// e voltou a silenciar depois disparava a sequência inteira de novo,
// repetindo as mesmas 3 mensagens. Regra nova: a sequência SILENCE roda
// uma única vez por conversa, pra sempre — não importa se o lead
// respondeu no meio, nem quantos passos chegaram a sair antes disso.
describe("processSilentConversations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    followUpSettingsFindUniqueMock.mockResolvedValue(null); // silenceHours default = 24h
    conversationUpdateMock.mockResolvedValue({});
    followUpLogCreateMock.mockResolvedValue({});
  });

  function mockStaleConversation() {
    conversationFindManyMock.mockResolvedValue([
      {
        id: "conv-2",
        lastLeadMessageAt: new Date("2026-01-01T00:00:00.000Z"),
        messages: [],
      },
    ]);
  }

  it("lead que já recebeu a sequência, respondeu e silenciou de novo: não dispara outra vez", async () => {
    mockStaleConversation();
    // Já existe um log SILENCE antigo, respondido/fechado (reopeningFromFollowUp
    // chamou cancelPendingFollowUp quando o lead voltou a responder) — mas a
    // sequência SILENCE já rodou uma vez pra essa conversa.
    followUpLogFindFirstMock.mockImplementation(({ where }: { where: { trigger?: string; respondedAt?: null } }) =>
      Promise.resolve(
        where.trigger === "SILENCE"
          ? { id: "log-old", trigger: "SILENCE", respondedAt: new Date("2025-12-01T00:00:00.000Z") }
          : null // nenhum log ABERTO agora
      )
    );

    const triggered = await processSilentConversations();

    expect(triggered).toBe(0);
    expect(classifyConversationMock).not.toHaveBeenCalled();
    expect(followUpLogCreateMock).not.toHaveBeenCalled();
    expect(conversationUpdateMock).not.toHaveBeenCalled();
  });

  it("lead que nunca recebeu a sequência: dispara normalmente quando a IA sugere follow-up", async () => {
    mockStaleConversation();
    followUpLogFindFirstMock.mockResolvedValue(null); // nenhum log, nem aberto nem SILENCE antigo
    classifyConversationMock.mockResolvedValue({
      suggestedFollowUp: true,
      suggestedFollowUpReason: "lead sumiu no meio do atendimento",
      summary: "lead perguntou preço e não respondeu mais",
    });

    const triggered = await processSilentConversations();

    expect(triggered).toBe(1);
    expect(followUpLogCreateMock).toHaveBeenCalledWith({ data: { conversationId: "conv-2", trigger: "SILENCE" } });
  });
});
