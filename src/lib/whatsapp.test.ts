import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  formatAppointmentConfirmationMessage,
  normalizeBrazilianWhatsappNumber,
  validateBrazilianPhone,
  formatBrazilianPhoneForDisplay,
  applyReminderTemplate,
  sendWhatsappMessage,
  isInstanceNotFoundResponse,
  EvolutionInstanceNotFoundError,
  formatQualifiedLeadAlert,
  sendWhatsappLocation,
  decodeWhatsappLocation,
  encodeWhatsappLocation,
} from "./whatsapp";

describe("normalizeBrazilianWhatsappNumber", () => {
  it("adiciona o código do país (55) num número local sem ele — bug real: lead digita sem o 55", () => {
    expect(normalizeBrazilianWhatsappNumber("11987654321")).toBe("5511987654321");
  });

  it("adiciona o 55 num número local formatado com parênteses/traço/espaços", () => {
    expect(normalizeBrazilianWhatsappNumber("(11) 98765-4321")).toBe("5511987654321");
  });

  it("adiciona o 55 num número local de telefone fixo (10 dígitos)", () => {
    expect(normalizeBrazilianWhatsappNumber("1132654321")).toBe("551132654321");
  });

  it("não mexe num número que já vem com o 55 (celular, 13 dígitos)", () => {
    expect(normalizeBrazilianWhatsappNumber("5511987654321")).toBe("5511987654321");
  });

  it("não mexe num número que já vem com o 55 (fixo, 12 dígitos)", () => {
    expect(normalizeBrazilianWhatsappNumber("551132654321")).toBe("551132654321");
  });

  it("não mexe num número já com 55, mesmo escrito com '+' e formatação", () => {
    expect(normalizeBrazilianWhatsappNumber("+55 (11) 98765-4321")).toBe("5511987654321");
  });

  it("devolve como veio (só os dígitos) quando o formato não bate com nenhum caso conhecido", () => {
    expect(normalizeBrazilianWhatsappNumber("123")).toBe("123");
  });

  // Ajuste: Lead.phone agora é salvo SEM o 55 (ver describe "localDigits"
  // mais abaixo) — este é o teste que prova que o envio de verdade
  // (sendWhatsappMessage, usado por confirmação de agendamento e pelos 3
  // passos de follow-up) continua funcionando: ele chama
  // normalizeBrazilianWhatsappNumber no telefone exatamente como está
  // salvo, que acrescenta o 55 aqui, só neste ponto, antes de mandar pra
  // Evolution API.
  it('telefone salvo como Lead.phone hoje ("21998223038", sem 55) ganha o 55 só na hora de enviar', () => {
    expect(normalizeBrazilianWhatsappNumber("21998223038")).toBe("5521998223038");
  });
});

// Bug real reportado: "998223038" (9 dígitos, sem DDD) era salvo direto em
// Lead.phone e na descrição do evento do Google Calendar — a normalização
// antiga só sabia ADICIONAR o 55 quando o número já tinha DDD (10/11
// dígitos); qualquer outro tamanho caía num fallback que devolvia o
// número como veio, sem avisar que faltava o DDD. DDD passa a ser sempre
// obrigatório — ver saveLeadPhone, conversation-pipeline.ts.
describe("validateBrazilianPhone", () => {
  it('"998223038" (9 dígitos, sem DDD) -> inválido', () => {
    const result = validateBrazilianPhone("998223038");
    expect(result.valid).toBe(false);
  });

  it('"98223038" (8 dígitos, sem DDD) -> inválido', () => {
    const result = validateBrazilianPhone("98223038");
    expect(result.valid).toBe(false);
  });

  it('"21998223038" (11 dígitos, DDD + celular) -> válido', () => {
    const result = validateBrazilianPhone("21998223038");
    expect(result).toEqual({ valid: true, localDigits: "21998223038", e164: "5521998223038" });
  });

  it('"(21) 99822-3038" (formatado, com DDD) -> válido', () => {
    const result = validateBrazilianPhone("(21) 99822-3038");
    expect(result).toEqual({ valid: true, localDigits: "21998223038", e164: "5521998223038" });
  });

  it('"+55 21 99822-3038" (com código do país e formatação) -> válido', () => {
    const result = validateBrazilianPhone("+55 21 99822-3038");
    expect(result).toEqual({ valid: true, localDigits: "21998223038", e164: "5521998223038" });
  });

  it('"2198223038" (10 dígitos, DDD + fixo) -> válido', () => {
    const result = validateBrazilianPhone("2198223038");
    expect(result).toEqual({ valid: true, localDigits: "2198223038", e164: "552198223038" });
  });

  it('"021998223038" (0 inicial + DDD, erro comum de digitação) -> válido, 0 removido', () => {
    const result = validateBrazilianPhone("021998223038");
    expect(result).toEqual({ valid: true, localDigits: "21998223038", e164: "5521998223038" });
  });

  it('"55998223038" (11 dígitos — "55" aqui é o DDD de Rio/Niterói, não o código do país) -> válido', () => {
    const result = validateBrazilianPhone("55998223038");
    expect(result).toEqual({ valid: true, localDigits: "55998223038", e164: "5555998223038" });
  });

  it("mensagem de erro cita DDD, pra IA pedir o número completo", () => {
    const result = validateBrazilianPhone("998223038");
    expect(result.valid).toBe(false);
    expect((result as { valid: false; reason: string }).reason).toContain("DDD");
  });
});

// Ajuste: Lead.phone passa a salvar localDigits (DDD + número, SEM o 55),
// não mais e164 — saveLeadPhone (conversation-pipeline.ts) usa
// validateBrazilianPhone(...).localDigits, nunca .e164. O 55 só entra na
// hora de ENVIAR de verdade (ver normalizeBrazilianWhatsappNumber, chamada
// por sendWhatsappMessage) — nunca no valor persistido. Estes testes
// isolam exatamente esse contrato (o campo que vira o valor salvo), com
// os mesmos casos de validateBrazilianPhone acima.
describe("localDigits — valor que agora é salvo em Lead.phone (sem o 55)", () => {
  it('"21998223038" -> salva "21998223038" (antes salvava "5521998223038")', () => {
    const result = validateBrazilianPhone("21998223038");
    expect(result.valid && result.localDigits).toBe("21998223038");
  });

  it('"+55 21 99822-3038" -> salva "21998223038" (55 do país removido, nunca salvo)', () => {
    const result = validateBrazilianPhone("+55 21 99822-3038");
    expect(result.valid && result.localDigits).toBe("21998223038");
  });

  it('"2198223038" (10 dígitos) -> salva "2198223038"', () => {
    const result = validateBrazilianPhone("2198223038");
    expect(result.valid && result.localDigits).toBe("2198223038");
  });

  it('"55998223038" (DDD 55, 11 dígitos) -> salva "55998223038" (o 55 aqui é DDD, não código do país — nunca removido)', () => {
    const result = validateBrazilianPhone("55998223038");
    expect(result.valid && result.localDigits).toBe("55998223038");
  });

  it('"998223038" (sem DDD) -> continua inválido, nada é salvo', () => {
    const result = validateBrazilianPhone("998223038");
    expect(result.valid).toBe(false);
  });
});

describe("formatBrazilianPhoneForDisplay", () => {
  it("celular (E.164, 13 dígitos) -> (DD) 9XXXX-XXXX", () => {
    expect(formatBrazilianPhoneForDisplay("5521998223038")).toBe("(21) 99822-3038");
  });

  it("fixo (E.164, 12 dígitos) -> (DD) XXXX-XXXX", () => {
    expect(formatBrazilianPhoneForDisplay("551132654321")).toBe("(11) 3265-4321");
  });

  it("formato inesperado devolve como veio, sem adivinhar", () => {
    expect(formatBrazilianPhoneForDisplay("123")).toBe("123");
  });
});

describe("formatAppointmentConfirmationMessage", () => {
  it("inclui o primeiro nome, o nome da clínica e a data/horário formatados", () => {
    const message = formatAppointmentConfirmationMessage({
      leadFirstName: "Maria",
      clinicName: "Clínica Bela Vida",
      scheduledAt: new Date("2026-09-19T12:00:00.000Z"), // 9h de Brasília
    });

    expect(message).toContain("Oi, Maria!");
    expect(message).toContain("Clínica Bela Vida");
    expect(message).toContain("confirmado para");
    expect(message).toContain("9h");
  });

  it("inclui o endereço da clínica quando informado", () => {
    const message = formatAppointmentConfirmationMessage({
      leadFirstName: "João",
      clinicName: "Clínica Bela Vida",
      scheduledAt: new Date("2026-09-19T12:00:00.000Z"),
      clinicAddress: "Av. Paulista, 1000",
    });

    expect(message).toContain("📍 Av. Paulista, 1000");
  });

  it("não deixa linha de endereço vazia quando não informado (null, undefined ou string em branco)", () => {
    for (const clinicAddress of [null, undefined, "   "]) {
      const message = formatAppointmentConfirmationMessage({
        leadFirstName: "João",
        clinicName: "Clínica Bela Vida",
        scheduledAt: new Date("2026-09-19T12:00:00.000Z"),
        clinicAddress,
      });
      expect(message).not.toContain("📍");
    }
  });

  // Regra de produto: o WhatsApp da clínica serve SÓ pra esta confirmação
  // — nenhum link (wa.me do pedido de humano, ou qualquer outro) pode
  // vazar pra dentro dela. Trava explícita contra isso, com e sem
  // endereço (que também não deve nunca virar um link).
  it("nunca contém link nenhum (http ou wa.me) — nem com endereço, nem sem", () => {
    const withAddress = formatAppointmentConfirmationMessage({
      leadFirstName: "Maria",
      clinicName: "Clínica Bela Vida",
      scheduledAt: new Date("2026-09-19T12:00:00.000Z"),
      clinicAddress: "Av. Paulista, 1000",
    });
    const withoutAddress = formatAppointmentConfirmationMessage({
      leadFirstName: "Maria",
      clinicName: "Clínica Bela Vida",
      scheduledAt: new Date("2026-09-19T12:00:00.000Z"),
    });

    for (const message of [withAddress, withoutAddress]) {
      expect(message.toLowerCase()).not.toContain("http");
      expect(message.toLowerCase()).not.toContain("wa.me");
    }
  });
});

// Texto customizado de lembrete (ReminderConfig.firstMessageTemplate/
// secondMessageTemplate) — bug real corrigido: antes fazia replaceAll cru,
// nome desconhecido virava string vazia literal ("Oi, , tudo bem?"). Agora
// usa renderMessageTemplate (message-template.ts) por baixo.
describe("applyReminderTemplate", () => {
  it("nome e data conhecidos: substitui as duas variáveis", () => {
    const result = applyReminderTemplate("Oi, {{primeiro_nome}}! Nos vemos {{data_horario}}.", {
      leadFirstName: "Maria",
      scheduledAt: new Date("2026-09-19T12:00:00.000Z"),
    });
    expect(result).toContain("Oi, Maria!");
    expect(result).toContain("9h");
  });

  it("nome desconhecido (string vazia): remove a variável com limpeza, nunca deixa vírgula/espaço sobrando", () => {
    const result = applyReminderTemplate("Oi, {{primeiro_nome}}! Passando para lembrar.", {
      leadFirstName: "",
      scheduledAt: new Date("2026-09-19T12:00:00.000Z"),
    });
    expect(result).toBe("Oi! Passando para lembrar.");
    expect(result).not.toMatch(/\{\{/);
  });
});

// Aviso ao dono/vendedor de uma conta STORE (ver AccountType) quando a IA
// qualifica um lead — mecanismo NOVO, independente de formatEscalationAlert
// (sem call site, não reativada). Pedido explícito: resumo SIMPLES, últimas
// mensagens BRUTAS, sem síntese gerada por IA — por isso este teste só
// confere concatenação/formatação, nunca nenhuma chamada de LLM.
describe("formatQualifiedLeadAlert", () => {
  it("monta contato por telefone (prioridade sobre @ do Instagram) e lista as mensagens recentes cruas, na ordem recebida", () => {
    const text = formatQualifiedLeadAlert({
      leadName: "Maria",
      leadPhone: "+5511999999999",
      leadIgUsername: "maria.ig",
      reason: "ambiente específico + pediu preço",
      recentMessages: [
        { sender: "LEAD", content: "quero um guarda-roupa pro quarto" },
        { sender: "IA", content: "Legal! Qual o tamanho do ambiente?" },
        { sender: "LEAD", content: "uns 3 metros, precisa pra semana que vem, quanto fica?" },
      ],
    });

    expect(text).toContain("*VEXO — lead qualificado*");
    expect(text).toContain("Lead: Maria");
    expect(text).toContain("Contato: +5511999999999");
    expect(text).not.toContain("@maria.ig");
    expect(text).toContain("Motivo: ambiente específico + pediu preço");

    const leadLineIndex = text.indexOf("Lead: quero um guarda-roupa pro quarto");
    const iaLineIndex = text.indexOf("IA: Legal! Qual o tamanho do ambiente?");
    const secondLeadLineIndex = text.indexOf("Lead: uns 3 metros, precisa pra semana que vem, quanto fica?");
    expect(leadLineIndex).toBeGreaterThan(-1);
    expect(iaLineIndex).toBeGreaterThan(leadLineIndex);
    expect(secondLeadLineIndex).toBeGreaterThan(iaLineIndex);
  });

  it("cai pro @ do Instagram quando não há telefone, e pra 'não informado' quando não há nenhum dos dois", () => {
    const withIg = formatQualifiedLeadAlert({
      leadName: null,
      leadPhone: null,
      leadIgUsername: "joao.ig",
      recentMessages: [],
    });
    expect(withIg).toContain("Contato: @joao.ig (Instagram)");
    expect(withIg).toContain("Lead: não informado");

    const withNeither = formatQualifiedLeadAlert({
      leadName: null,
      leadPhone: null,
      leadIgUsername: null,
      recentMessages: [],
    });
    expect(withNeither).toContain("Contato: não informado");
  });

  it("omite a linha de Motivo quando reason não é informado", () => {
    const text = formatQualifiedLeadAlert({
      leadName: "João",
      leadPhone: "+5511988888888",
      recentMessages: [],
    });
    expect(text).not.toContain("Motivo:");
  });
});

describe("sendWhatsappMessage", () => {
  beforeEach(() => {
    process.env.EVOLUTION_API_URL = "https://evolution.vexo.com.br";
    process.env.EVOLUTION_API_KEY = "fake-key-de-teste";
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.EVOLUTION_API_URL;
    delete process.env.EVOLUTION_API_KEY;
  });

  // Guarda final (pedido explícito, item 1) — mesma rede de segurança de
  // sendInstagramMessage (instagram.ts).
  it('guarda final: remove "{{...}}" que ainda esteja no texto antes de mandar de verdade', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ status: "PENDING" }), { status: 200 }));

    await sendWhatsappMessage("clinica-demo", "5511987654321", "Oi, {{primeiro_nome}}! Tudo bem?");

    const [, requestInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(requestInit.body as string);
    expect(body.text).toBe("Oi! Tudo bem?");
  });

  it("texto sem nenhuma variável: passa intacto", async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ status: "PENDING" }), { status: 200 }));

    await sendWhatsappMessage("clinica-demo", "5511987654321", "Oi! Tudo bem?");

    const [, requestInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(requestInit.body as string);
    expect(body.text).toBe("Oi! Tudo bem?");
  });

  // Causa raiz real investigada: envio falhando com 404 "Application not
  // found" (instância quebrada na Evolution) pra uma clínica cuja tela de
  // Conexões mostrava "Conectado" — porque o status da tela vem de
  // /instance/connectionState, um endpoint DIFERENTE do de envio
  // (/message/sendText), que pode responder "open" mesmo pra essa mesma
  // instância quebrada. Antes desta mudança, QUALQUER falha de envio virava
  // um Error genérico — sem nenhum jeito de o chamador (dispatch.ts)
  // distinguir "instância quebrada" (precisa corrigir o status mostrado) de
  // qualquer outro erro.
  it('404 "Application not found" (mesma classe de falha, formato novo): lança EvolutionInstanceNotFoundError, não um Error genérico', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ status: "error", code: 404, message: "Application not found" }), { status: 404 })
    );

    await expect(sendWhatsappMessage("clinica-demo", "5511987654321", "Oi!")).rejects.toThrow(EvolutionInstanceNotFoundError);
  });

  it("qualquer outra falha (ex.: 500 fora do ar): continua lançando Error genérico, nunca EvolutionInstanceNotFoundError", async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue(new Response("Internal Server Error", { status: 500 }));

    const promise = sendWhatsappMessage("clinica-demo", "5511987654321", "Oi!");
    await expect(promise).rejects.toThrow(/500/);
    await expect(promise).rejects.not.toBeInstanceOf(EvolutionInstanceNotFoundError);
  });
});

describe("isInstanceNotFoundResponse", () => {
  it("qualquer 404 conta — a Evolution não é consistente sobre o texto (já vimos 'does not exist' e 'Application not found')", () => {
    expect(isInstanceNotFoundResponse(404, "Application not found")).toBe(true);
    expect(isInstanceNotFoundResponse(404, "qualquer coisa")).toBe(true);
  });

  it('400 só conta quando o texto diz "does not exist"', () => {
    expect(isInstanceNotFoundResponse(400, 'The "foo" instance does not exist')).toBe(true);
    expect(isInstanceNotFoundResponse(400, "outro erro qualquer")).toBe(false);
  });

  it("outros status nunca contam", () => {
    expect(isInstanceNotFoundResponse(500, "does not exist")).toBe(false);
    expect(isInstanceNotFoundResponse(403, "")).toBe(false);
  });
});

describe("sendWhatsappLocation (localização nativa, Evolution v2)", () => {
  const LOCATION = { latitude: -23.561414, longitude: -46.655881, name: "Clínica Demo VEXO", address: "Av. Paulista, 1578" };

  beforeEach(() => {
    process.env.EVOLUTION_API_URL = "https://evolution.vexo.com.br/";
    process.env.EVOLUTION_API_KEY = "fake-key-de-teste";
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.EVOLUTION_API_URL;
    delete process.env.EVOLUTION_API_KEY;
  });

  it("POST /message/sendLocation/<instância> com número (55), nome, endereço e coordenadas", async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue(new Response("{}", { status: 201 }));

    await sendWhatsappLocation("demo-vexo", "21998223038", LOCATION);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://evolution.vexo.com.br/message/sendLocation/demo-vexo");
    expect(JSON.parse(init.body as string)).toEqual({
      number: "5521998223038",
      name: "Clínica Demo VEXO",
      address: "Av. Paulista, 1578",
      latitude: -23.561414,
      longitude: -46.655881,
    });
  });

  it("resposta de erro vira exceção (quem chama cai pro texto)", async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue(new Response("Bad Request", { status: 400 }));
    await expect(sendWhatsappLocation("demo-vexo", "21998223038", LOCATION)).rejects.toThrow(/localização/);
  });

  it("encode/decode ida e volta; dado inválido vira null", () => {
    expect(decodeWhatsappLocation(encodeWhatsappLocation(LOCATION))).toEqual(LOCATION);
    expect(decodeWhatsappLocation(JSON.stringify({ ...LOCATION, latitude: "x" }))).toBeNull();
    expect(decodeWhatsappLocation("x")).toBeNull();
  });
});
