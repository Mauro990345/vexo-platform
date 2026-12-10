import { describe, it, expect, vi } from "vitest";
import type { CompleteRequest, ConverseRequest, LLMProvider } from "@/lib/llm/types";
import {
  classifyConversation,
  classifyAttendanceReply,
  classifySellerTransferReply,
  summarizeOlderTurns,
  generateLeadReply,
  TOOL_DEFINITIONS_STORE,
  type AgentTools,
} from "@/lib/anthropic";

// Testa a camada de NEGÓCIO (prompts, parsing, dispatch de ferramenta) com
// um LLMProvider falso injetado — sem tocar rede nem @anthropic-ai/sdk.
// Isso é o que garante que trocar de provedor (a implementação real, ver
// AnthropicProvider) nunca muda o comportamento que essas funções
// prometem aos seus call sites (conversation-pipeline.ts, follow-up.ts).

function fakeProvider(overrides: Partial<LLMProvider> = {}): LLMProvider {
  return {
    complete: vi.fn(async (_request: CompleteRequest): Promise<{ text: string }> => ({ text: "" })),
    converse: vi.fn(async (_request: ConverseRequest): Promise<{ text: string }> => ({ text: "" })),
    modelForTier: vi.fn(() => "modelo-fake"),
    ...overrides,
  };
}

describe("classifyConversation", () => {
  it("manda o histórico formatado como transcript e usa o tier backstage", async () => {
    const complete = vi.fn(
      async (_request: CompleteRequest): Promise<{ text: string }> => ({
        text:
          '{"needsHuman": false, "summary": "lead perguntando preço", "suggestedFollowUp": true, ' +
          '"suggestedFollowUpReason": "perguntou preço e sumiu sem concluir"}',
      })
    );
    const provider = fakeProvider({ complete });

    const signal = await classifyConversation(
      [
        { role: "user", content: "Quanto custa?" },
        { role: "assistant", content: "Depende do procedimento." },
      ],
      "CLINIC",
      provider
    );

    expect(signal).toEqual({
      needsHuman: false,
      needsHumanReason: undefined,
      summary: "lead perguntando preço",
      suggestedFollowUp: true,
      suggestedFollowUpReason: "perguntou preço e sumiu sem concluir",
    });

    expect(complete).toHaveBeenCalledTimes(1);
    const request = complete.mock.calls.at(0)?.[0] as unknown as CompleteRequest;
    expect(request.tier).toBe("backstage");
    expect(request.userMessage).toBe("LEAD: Quanto custa?\nIA: Depende do procedimento.");
  });

  it("extrai o JSON mesmo com texto extra ao redor (o modelo às vezes não responde só o JSON)", async () => {
    const provider = fakeProvider({
      complete: vi.fn(async () => ({
        text: 'Aqui está: {"needsHuman": true, "needsHumanReason": "pediu humano", "summary": "x", "suggestedFollowUp": false} — fim.',
      })),
    });

    const signal = await classifyConversation([], "CLINIC", provider);

    expect(signal.needsHuman).toBe(true);
    expect(signal.needsHumanReason).toBe("pediu humano");
  });

  // Critério invertido (relato real: 5 conversas silenciosas travadas — Lucas
  // Barbosa, Dra. Juliana Neves, Revest Floor, Mauro, Mauro Silva — nenhuma
  // com recusa explícita do lead, só silêncio ou saudação sem resposta, e
  // mesmo assim o classificador recusava reengajamento). O padrão agora é
  // reengajar; só uma mensagem negativa explícita do PRÓPRIO lead justifica
  // suggestedFollowUp=false (ver CLASSIFIER_SYSTEM_PROMPT). Este teste só
  // documenta o contrato de parsing com essas respostas — não prova o
  // comportamento do prompt num modelo real, que exige uma chamada de LLM
  // de verdade pra validar.
  it("expõe o motivo do reengajamento (suggestedFollowUpReason) mesmo quando o lead só sumiu após uma saudação, sem recusa explícita", async () => {
    const provider = fakeProvider({
      complete: vi.fn(async () => ({
        text:
          '{"needsHuman": false, "summary": "troca de saudação, lead sumiu sem responder", "suggestedFollowUp": true, ' +
          '"suggestedFollowUpReason": "lead só cumprimentou e parou de responder, sem nenhum sinal negativo explícito — silêncio sozinho não é recusa"}',
      })),
    });

    const signal = await classifyConversation([{ role: "user", content: "Oi, tudo bem?" }], "CLINIC", provider);

    expect(signal.suggestedFollowUp).toBe(true);
    expect(signal.suggestedFollowUpReason).toBe(
      "lead só cumprimentou e parou de responder, sem nenhum sinal negativo explícito — silêncio sozinho não é recusa"
    );
  });

  it("não reengaja quando o lead deixou um sinal negativo explícito (pediu pra parar de mandar mensagem)", async () => {
    const provider = fakeProvider({
      complete: vi.fn(async () => ({
        text:
          '{"needsHuman": false, "summary": "lead pediu pra não receber mais mensagens", "suggestedFollowUp": false, ' +
          '"suggestedFollowUpReason": "lead disse \\"para de mandar mensagem\\" — sinal negativo explícito"}',
      })),
    });

    const signal = await classifyConversation(
      [{ role: "user", content: "para de mandar mensagem, não tenho interesse" }],
      "CLINIC",
      provider
    );

    expect(signal.suggestedFollowUp).toBe(false);
    expect(signal.suggestedFollowUpReason).toContain("sinal negativo explícito");
  });

  it("não escalona (needsHuman: false) se a resposta não for JSON válido, e marca o motivo como erro de parsing (distinguível de uma recusa genuína do modelo)", async () => {
    const provider = fakeProvider({ complete: vi.fn(async () => ({ text: "não sei o que responder aqui" })) });

    const signal = await classifyConversation([{ role: "user", content: "oi" }], "CLINIC", provider);

    expect(signal.needsHuman).toBe(false);
    expect(signal.summary).toBe("");
    expect(signal.suggestedFollowUp).toBe(false);
    expect(signal.suggestedFollowUpReason).toContain("[ERRO DE PARSING]");
    expect(signal.suggestedFollowUpReason).toContain("não sei o que responder aqui");
  });

  it("usa o prompt padrão (clínica) quando accountType não é passado — compatibilidade com o único call site que não passa esse argumento (follow-up.ts)", async () => {
    const complete = vi.fn(async (_request: CompleteRequest): Promise<{ text: string }> => ({
      text: '{"needsHuman": false, "summary": "x", "suggestedFollowUp": true, "suggestedFollowUpReason": "y"}',
    }));
    const provider = fakeProvider({ complete });

    await classifyConversation([{ role: "user", content: "oi" }], undefined, provider);

    const request = complete.mock.calls.at(0)?.[0] as unknown as CompleteRequest;
    expect(request.systemPrompt).toContain("clínica de saúde estética/odontológica");
  });

  it("usa o prompt de loja (CLASSIFIER_SYSTEM_PROMPT_STORE) quando accountType é STORE — needsHuman só pra pedido explícito de humano/mensagem hostil", async () => {
    const complete = vi.fn(async (_request: CompleteRequest): Promise<{ text: string }> => ({
      text: '{"needsHuman": true, "needsHumanReason": "pediu pra falar com atendente", "summary": "x", "suggestedFollowUp": false, "suggestedFollowUpReason": "y"}',
    }));
    const provider = fakeProvider({ complete });

    const signal = await classifyConversation(
      [{ role: "user", content: "quero falar com um atendente de verdade" }],
      "STORE",
      provider
    );

    const request = complete.mock.calls.at(0)?.[0] as unknown as CompleteRequest;
    expect(request.systemPrompt).toContain("loja");
    expect(request.systemPrompt).not.toContain("clínica de saúde estética/odontológica");
    expect(signal.needsHuman).toBe(true);
    expect(signal.needsHumanReason).toBe("pediu pra falar com atendente");
  });

  // Furo real corrigido: o prompt de loja chegou a qualificar lead por
  // inferência (ambiente citado + sinal indireto de intenção — prazo,
  // preço, oferta de foto), o que escalonava por engano um lead que citava
  // o ambiente e até perguntava preço mas dizia explicitamente que não
  // queria falar com o vendedor agora. Esse critério foi removido — a
  // qualificação agora é só via confirmação explícita (offer_seller_transfer/
  // classifySellerTransferReply, conversation-pipeline.ts). Este teste
  // garante que o texto do prompt não tem mais esse critério de inferência.
  it("o prompt de loja NÃO tenta mais inferir qualificação por ambiente/sinal indireto (ver classifySellerTransferReply)", async () => {
    const complete = vi.fn(async (_request: CompleteRequest): Promise<{ text: string }> => ({
      text: '{"needsHuman": false, "summary": "x", "suggestedFollowUp": true, "suggestedFollowUpReason": "y"}',
    }));
    const provider = fakeProvider({ complete });

    await classifyConversation([{ role: "user", content: "oi" }], "STORE", provider);

    const request = complete.mock.calls.at(0)?.[0] as unknown as CompleteRequest;
    expect(request.systemPrompt).not.toContain("ambiente/produto/necessidade");
    expect(request.systemPrompt).not.toContain("sinal claro de intenção de compra");
    expect(request.systemPrompt).toContain("EXPLICITAMENTE");
  });
});

// Substitui a antiga tool confirm_attendance — classifica a resposta do
// lead à pergunta "posso contar com sua presença?" em REMARCA/NAO_REMARCA/
// DUVIDA. DUVIDA (inclusive em erro de chamada/parsing) é o valor seguro:
// o chamador (conversation-pipeline.ts) não dispara nada nem cancela o
// timer de 1h quando recebe DUVIDA.
describe("classifyAttendanceReply", () => {
  it("usa o tier backstage e manda o histórico formatado como transcript", async () => {
    const complete = vi.fn(async (_request: CompleteRequest) => ({ text: '{"decision": "NAO_REMARCA"}' }));
    const provider = fakeProvider({ complete });

    const decision = await classifyAttendanceReply(
      [
        { role: "assistant", content: "Posso contar com a sua presença?" },
        { role: "user", content: "sim, pode contar comigo" },
      ],
      provider
    );

    expect(decision).toBe("NAO_REMARCA");
    const request = complete.mock.calls.at(0)?.[0] as unknown as CompleteRequest;
    expect(request.tier).toBe("backstage");
    expect(request.userMessage).toBe("IA: Posso contar com a sua presença?\nLEAD: sim, pode contar comigo");
  });

  it('"essa hora não posso, remarca pra amanhã 10h" -> REMARCA', async () => {
    const provider = fakeProvider({
      complete: vi.fn(async () => ({ text: '{"decision": "REMARCA"}' })),
    });

    const decision = await classifyAttendanceReply(
      [{ role: "user", content: "essa hora não posso, remarca pra amanhã 10h" }],
      provider
    );

    expect(decision).toBe("REMARCA");
  });

  it.each(["sim", "ok obrigado", "espera um minutinho", "vou com certeza"])(
    '"%s" -> NAO_REMARCA (nenhum sinal de remarcação)',
    async (leadMessage) => {
      const provider = fakeProvider({
        complete: vi.fn(async () => ({ text: '{"decision": "NAO_REMARCA"}' })),
      });

      const decision = await classifyAttendanceReply([{ role: "user", content: leadMessage }], provider);

      expect(decision).toBe("NAO_REMARCA");
    }
  );

  it("extrai o JSON mesmo com texto extra ao redor", async () => {
    const provider = fakeProvider({
      complete: vi.fn(async () => ({ text: 'Claro: {"decision": "REMARCA"} — essa é minha resposta.' })),
    });

    const decision = await classifyAttendanceReply([], provider);

    expect(decision).toBe("REMARCA");
  });

  it("resposta sem JSON válido -> DUVIDA (nunca lança, nunca assume REMARCA/NAO_REMARCA)", async () => {
    const provider = fakeProvider({ complete: vi.fn(async () => ({ text: "não sei classificar isso" })) });

    const decision = await classifyAttendanceReply([{ role: "user", content: "??" }], provider);

    expect(decision).toBe("DUVIDA");
  });

  it("decision fora do enum esperado -> DUVIDA", async () => {
    const provider = fakeProvider({
      complete: vi.fn(async () => ({ text: '{"decision": "TALVEZ"}' })),
    });

    const decision = await classifyAttendanceReply([], provider);

    expect(decision).toBe("DUVIDA");
  });

  it("erro de chamada ao provider (rede/API) -> DUVIDA, não lança", async () => {
    const provider = fakeProvider({
      complete: vi.fn(async () => {
        throw new Error("rede fora do ar");
      }),
    });

    const decision = await classifyAttendanceReply([{ role: "user", content: "sim" }], provider);

    expect(decision).toBe("DUVIDA");
  });
});

// Classificador estreito da resposta do lead à oferta de transferência pro
// vendedor, contas STORE (ver offer_seller_transfer, conversation-pipeline.ts)
// — substitui a qualificação de lead por inferência de conteúdo (ver
// comentário grande em CLASSIFIER_SYSTEM_PROMPT_STORE pro furo real que
// motivou essa troca). Mesmo contrato seguro de classifyAttendanceReply:
// nunca lança, qualquer ambiguidade ou falha cai em DUVIDA.
describe("classifySellerTransferReply", () => {
  it("usa o tier backstage e manda o histórico formatado como transcript", async () => {
    const complete = vi.fn(async (_request: CompleteRequest) => ({ text: '{"decision": "CONFIRMA"}' }));
    const provider = fakeProvider({ complete });

    const decision = await classifySellerTransferReply(
      [
        { role: "assistant", content: "Quer que eu já te passe pro José, pra ele te mandar um orçamento?" },
        { role: "user", content: "sim, pode passar" },
      ],
      provider
    );

    expect(decision).toBe("CONFIRMA");
    const request = complete.mock.calls.at(0)?.[0] as unknown as CompleteRequest;
    expect(request.tier).toBe("backstage");
    expect(request.userMessage).toContain("sim, pode passar");
  });

  it.each(["vou deixar mais pra frente", "só pesquisando por enquanto", "não, obrigado", "ainda não, depois eu vejo"])(
    '"%s" -> RECUSA (furo real que motivou este classificador: não é qualificação por inferência)',
    async (leadMessage) => {
      const provider = fakeProvider({
        complete: vi.fn(async () => ({ text: '{"decision": "RECUSA"}' })),
      });

      const decision = await classifySellerTransferReply([{ role: "user", content: leadMessage }], provider);

      expect(decision).toBe("RECUSA");
    }
  );

  it("resposta que muda de assunto sem responder à oferta -> DUVIDA", async () => {
    const provider = fakeProvider({
      complete: vi.fn(async () => ({ text: '{"decision": "DUVIDA"}' })),
    });

    const decision = await classifySellerTransferReply(
      [{ role: "user", content: "vocês tem esse modelo em outra cor?" }],
      provider
    );

    expect(decision).toBe("DUVIDA");
  });

  it("extrai o JSON mesmo com texto extra ao redor", async () => {
    const provider = fakeProvider({
      complete: vi.fn(async () => ({ text: 'Claro: {"decision": "CONFIRMA"} — essa é minha resposta.' })),
    });

    const decision = await classifySellerTransferReply([], provider);

    expect(decision).toBe("CONFIRMA");
  });

  it("resposta sem JSON válido -> DUVIDA (nunca lança, nunca assume CONFIRMA/RECUSA)", async () => {
    const provider = fakeProvider({ complete: vi.fn(async () => ({ text: "não sei classificar isso" })) });

    const decision = await classifySellerTransferReply([{ role: "user", content: "??" }], provider);

    expect(decision).toBe("DUVIDA");
  });

  it("decision fora do enum esperado -> DUVIDA", async () => {
    const provider = fakeProvider({
      complete: vi.fn(async () => ({ text: '{"decision": "TALVEZ"}' })),
    });

    const decision = await classifySellerTransferReply([], provider);

    expect(decision).toBe("DUVIDA");
  });

  it("erro de chamada ao provider (rede/API) -> DUVIDA, não lança", async () => {
    const provider = fakeProvider({
      complete: vi.fn(async () => {
        throw new Error("rede fora do ar");
      }),
    });

    const decision = await classifySellerTransferReply([{ role: "user", content: "sim" }], provider);

    expect(decision).toBe("DUVIDA");
  });
});

describe("summarizeOlderTurns", () => {
  it("não chama o provider quando não há turnos (evita chamada de API desnecessária)", async () => {
    const complete = vi.fn(async () => ({ text: "não deveria ser chamado" }));
    const provider = fakeProvider({ complete });

    const summary = await summarizeOlderTurns([], provider);

    expect(summary).toBe("");
    expect(complete).not.toHaveBeenCalled();
  });

  it("usa o tier backstage e retorna o texto sem espaços nas pontas", async () => {
    const complete = vi.fn(async (_request: CompleteRequest) => ({ text: "  resumo do início da conversa  " }));
    const provider = fakeProvider({ complete });

    const summary = await summarizeOlderTurns([{ role: "user", content: "Quero botox" }], provider);

    expect(summary).toBe("resumo do início da conversa");
    const request = complete.mock.calls.at(0)?.[0] as unknown as CompleteRequest;
    expect(request.tier).toBe("backstage");
  });
});

describe("generateLeadReply", () => {
  function noopTools(overrides: Partial<AgentTools> = {}): AgentTools {
    return {
      checkAvailability: vi.fn(async () => ({ slots: [] })),
      scheduleAppointment: vi.fn(async () => ({ error: "não implementado no fake" })),
      checkCurrentAppointment: vi.fn(async () => ({ none: true as const })),
      saveLeadPhone: vi.fn(async () => ({ saved: true as const })),
      saveLeadName: vi.fn(async () => ({ saved: true as const })),
      sendResultPhoto: vi.fn(async () => ({ sent: true as const })),
      ...overrides,
    };
  }

  it("passa o system prompt cacheável e o contexto volátil separados, com tier conversation", async () => {
    const converse = vi.fn(async (_request: ConverseRequest) => ({ text: "Oi! Como posso ajudar?" }));
    const provider = fakeProvider({ converse });

    const reply = await generateLeadReply(
      {
        systemPrompt: "Você é a IA da Clínica X.",
        contextNote: "[Data/hora atual: 2026-09-17T12:00:00Z]",
        history: [{ role: "user", content: "Oi" }],
        tools: noopTools(),
      },
      provider
    );

    expect(reply.text).toBe("Oi! Como posso ajudar?");
    expect(reply.scheduled).toBeUndefined();

    const request = converse.mock.calls.at(0)?.[0] as unknown as ConverseRequest;
    expect(request.tier).toBe("conversation");
    expect(request.cacheableSystemPrompt).toBe("Você é a IA da Clínica X.");
    expect(request.volatileContext).toBe("[Data/hora atual: 2026-09-17T12:00:00Z]");
    // As 6 ferramentas de negócio do VEXO, sempre as mesmas — não muda por
    // conta de tools passado (que são as implementações, não a lista).
    // confirm_attendance foi removida — a decisão de disparar a sequência
    // de confirmação de presença passou a ser de um classificador de
    // bastidor (classifyAttendanceReply), não mais de uma tool que a IA
    // escolhia chamar.
    expect(request.tools.map((t) => t.name)).toEqual([
      "check_availability",
      "schedule_appointment",
      "save_lead_phone",
      "save_lead_name",
      "check_current_appointment",
      "send_result_photo",
    ]);
  });

  it("despacha check_availability pra AgentTools.checkAvailability via executeTool", async () => {
    const checkAvailability = vi.fn(async () => ({ slots: ["2026-09-18T09:00"] }));
    const provider = fakeProvider({
      converse: vi.fn(async (request: ConverseRequest) => {
        const result = await request.executeTool("check_availability", { dateFromLocal: "a", dateToLocal: "b" });
        expect(result).toEqual({ slots: ["2026-09-18T09:00"] });
        return { text: "ok" };
      }),
    });

    await generateLeadReply(
      {
        systemPrompt: "prompt",
        contextNote: "contexto",
        history: [],
        tools: noopTools({ checkAvailability }),
      },
      provider
    );

    expect(checkAvailability).toHaveBeenCalledWith({ dateFromLocal: "a", dateToLocal: "b" });
  });

  it("captura `scheduled` quando schedule_appointment confirma, via o mesmo executeTool", async () => {
    const scheduleAppointment = vi.fn(async () => ({ confirmed: true as const, startTimeLocal: "2026-09-18T09:00" }));
    const provider = fakeProvider({
      converse: vi.fn(async (request: ConverseRequest) => {
        await request.executeTool("schedule_appointment", {
          startTimeLocal: "2026-09-18T09:00",
          leadConfirmationQuote: "pode ser esse horário",
        });
        return { text: "Agendado!" };
      }),
    });

    const reply = await generateLeadReply(
      {
        systemPrompt: "prompt",
        contextNote: "contexto",
        history: [],
        tools: noopTools({ scheduleAppointment }),
      },
      provider
    );

    expect(reply.scheduled).toEqual({ startTimeLocal: "2026-09-18T09:00" });
  });

  it("não captura `scheduled` se schedule_appointment retornar erro", async () => {
    const scheduleAppointment = vi.fn(async () => ({ error: "horário não está mais livre" }));
    const provider = fakeProvider({
      converse: vi.fn(async (request: ConverseRequest) => {
        await request.executeTool("schedule_appointment", { startTimeLocal: "x", leadConfirmationQuote: "y" });
        return { text: "esse horário não está mais disponível" };
      }),
    });

    const reply = await generateLeadReply(
      {
        systemPrompt: "prompt",
        contextNote: "contexto",
        history: [],
        tools: noopTools({ scheduleAppointment }),
      },
      provider
    );

    expect(reply.scheduled).toBeUndefined();
  });

  it("retorna erro pro provider quando o nome da ferramenta é desconhecido", async () => {
    const provider = fakeProvider({
      converse: vi.fn(async (request: ConverseRequest) => {
        const result = await request.executeTool("ferramenta_que_nao_existe", {});
        expect(result).toEqual({ error: "Ferramenta desconhecida: ferramenta_que_nao_existe" });
        return { text: "ok" };
      }),
    });

    await generateLeadReply(
      { systemPrompt: "prompt", contextNote: "contexto", history: [], tools: noopTools() },
      provider
    );
  });

  it("passa um maxToolIterations generoso (não confia no default de cada provedor) — bug real: 4 iterações " +
    "não bastavam pra sequências com várias ferramentas no mesmo turno", async () => {
    const converse = vi.fn(async (_request: ConverseRequest) => ({ text: "ok" }));
    const provider = fakeProvider({ converse });

    await generateLeadReply(
      { systemPrompt: "prompt", contextNote: "contexto", history: [], tools: noopTools() },
      provider
    );

    const request = converse.mock.calls.at(0)?.[0] as unknown as ConverseRequest;
    expect(request.maxToolIterations).toBeGreaterThanOrEqual(8);
  });

  it("propaga `truncated: true` do provider — bug real: a mensagem de espera genérica saía pro lead " +
    "como se fosse a resposta final, travando a conversa até o lead mandar outra mensagem", async () => {
    const provider = fakeProvider({
      converse: vi.fn(async () => ({ text: "Só um momento, já te retorno com os detalhes.", truncated: true })),
    });

    const reply = await generateLeadReply(
      { systemPrompt: "prompt", contextNote: "contexto", history: [], tools: noopTools() },
      provider
    );

    expect(reply.truncated).toBe(true);
  });

  it("não marca `truncated` numa resposta normal (provider não devolve esse campo)", async () => {
    const provider = fakeProvider({
      converse: vi.fn(async () => ({ text: "Resposta normal" })),
    });

    const reply = await generateLeadReply(
      { systemPrompt: "prompt", contextNote: "contexto", history: [], tools: noopTools() },
      provider
    );

    expect(reply.truncated).toBeUndefined();
  });

  it("usa TOOL_DEFINITIONS_STORE (sem ferramentas de agenda) quando toolDefinitions é passado explicitamente — contas STORE (ver AccountType)", async () => {
    const converse = vi.fn(async (_request: ConverseRequest) => ({ text: "ok" }));
    const provider = fakeProvider({ converse });

    await generateLeadReply(
      {
        systemPrompt: "prompt",
        contextNote: "contexto",
        history: [],
        tools: noopTools(),
        toolDefinitions: TOOL_DEFINITIONS_STORE,
      },
      provider
    );

    const request = converse.mock.calls.at(0)?.[0] as unknown as ConverseRequest;
    expect(request.tools.map((t) => t.name)).toEqual([
      "save_lead_phone",
      "save_lead_name",
      "send_catalog_photo",
      "offer_seller_transfer",
    ]);
  });

  it("despacha send_catalog_photo pra AgentTools.sendCatalogPhoto via executeTool", async () => {
    const sendCatalogPhoto = vi.fn(async () => ({ sent: true as const }));
    const provider = fakeProvider({
      converse: vi.fn(async (request: ConverseRequest) => {
        const result = await request.executeTool("send_catalog_photo", { category: "sofá" });
        expect(result).toEqual({ sent: true });
        return { text: "ok" };
      }),
    });

    await generateLeadReply(
      {
        systemPrompt: "prompt",
        contextNote: "contexto",
        history: [],
        tools: noopTools({ sendCatalogPhoto }),
        toolDefinitions: TOOL_DEFINITIONS_STORE,
      },
      provider
    );

    expect(sendCatalogPhoto).toHaveBeenCalledWith({ category: "sofá" });
  });

  it("retorna erro ao chamar send_catalog_photo sem AgentTools.sendCatalogPhoto configurado (ex.: tools montado só pra CLINIC)", async () => {
    const provider = fakeProvider({
      converse: vi.fn(async (request: ConverseRequest) => {
        const result = await request.executeTool("send_catalog_photo", { category: "sofá" });
        expect(result).toEqual({ error: "Ferramenta não disponível: send_catalog_photo" });
        return { text: "ok" };
      }),
    });

    await generateLeadReply(
      { systemPrompt: "prompt", contextNote: "contexto", history: [], tools: noopTools() },
      provider
    );
  });

  it("despacha offer_seller_transfer pra AgentTools.offerSellerTransfer via executeTool", async () => {
    const offerSellerTransfer = vi.fn(async () => ({ offered: true as const }));
    const provider = fakeProvider({
      converse: vi.fn(async (request: ConverseRequest) => {
        const result = await request.executeTool("offer_seller_transfer", {});
        expect(result).toEqual({ offered: true });
        return { text: "ok" };
      }),
    });

    await generateLeadReply(
      {
        systemPrompt: "prompt",
        contextNote: "contexto",
        history: [],
        tools: noopTools({ offerSellerTransfer }),
        toolDefinitions: TOOL_DEFINITIONS_STORE,
      },
      provider
    );

    expect(offerSellerTransfer).toHaveBeenCalledWith();
  });

  it("retorna erro ao chamar offer_seller_transfer sem AgentTools.offerSellerTransfer configurado", async () => {
    const provider = fakeProvider({
      converse: vi.fn(async (request: ConverseRequest) => {
        const result = await request.executeTool("offer_seller_transfer", {});
        expect(result).toEqual({ error: "Ferramenta não disponível: offer_seller_transfer" });
        return { text: "ok" };
      }),
    });

    await generateLeadReply(
      { systemPrompt: "prompt", contextNote: "contexto", history: [], tools: noopTools() },
      provider
    );
  });
});
