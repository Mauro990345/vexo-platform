import crypto from "crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const whatsappCloudAccountUpsertMock = vi.fn();
const whatsappCloudAccountDeleteManyMock = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    whatsappCloudAccount: {
      upsert: (...args: unknown[]) => whatsappCloudAccountUpsertMock(...args),
      deleteMany: (...args: unknown[]) => whatsappCloudAccountDeleteManyMock(...args),
    },
  },
}));
vi.mock("@/lib/crypto", () => ({ encryptToken: (v: string) => `enc:${v}`, decryptToken: (v: string) => v.replace(/^enc:/, "") }));

import {
  buildCloudMessageBody,
  connectWhatsappCloudAccountManually,
  describeGraphError,
  exchangeEmbeddedSignupCode,
  getWhatsappCloudPublicConfig,
  normalizeCloudRecipient,
  parseWhatsappCloudWebhook,
  verifyWhatsappWebhookSignature,
} from "./whatsapp-cloud";

describe("parseWhatsappCloudWebhook", () => {
  it("mensagem recebida: número, nome do contato e texto", () => {
    const events = parseWhatsappCloudWebhook({
      object: "whatsapp_business_account",
      entry: [
        {
          id: "WABA1",
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: { display_phone_number: "5511999999999", phone_number_id: "PN1" },
                contacts: [{ wa_id: "5511987654321", profile: { name: "Ana" } }],
                messages: [{ id: "wamid.A", from: "5511987654321", timestamp: "1765600000", type: "text", text: { body: "oi" } }],
              },
            },
          ],
        },
      ],
    });
    expect(events).toEqual([
      {
        kind: "message",
        phoneNumberId: "PN1",
        waMessageId: "wamid.A",
        from: "5511987654321",
        contactName: "Ana",
        type: "text",
        text: "oi",
        timestamp: new Date(1765600000 * 1000),
      },
    ]);
  });

  it("status de envio, com erro da Meta quando falha", () => {
    const events = parseWhatsappCloudWebhook({
      entry: [
        {
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: "PN1" },
                statuses: [
                  { id: "wamid.B", status: "delivered", recipient_id: "5511" },
                  { id: "wamid.C", status: "failed", recipient_id: "5511", errors: [{ code: 131047, title: "Re-engagement message" }] },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(events).toEqual([
      { kind: "status", phoneNumberId: "PN1", waMessageId: "wamid.B", status: "delivered", recipient: "5511", error: null },
      {
        kind: "status",
        phoneNumberId: "PN1",
        waMessageId: "wamid.C",
        status: "failed",
        recipient: "5511",
        error: "Re-engagement message — código 131047",
      },
    ]);
  });

  it("Coexistência: mensagem enviada pelo app do celular vira 'echo'; history/contatos viram 'other'", () => {
    const events = parseWhatsappCloudWebhook({
      entry: [
        {
          changes: [
            {
              field: "smb_message_echoes",
              value: {
                metadata: { phone_number_id: "PN1" },
                message_echoes: [{ id: "wamid.E", from: "5511999999999", to: "5511987654321", type: "text", text: { body: "respondi do app" } }],
              },
            },
            { field: "history", value: { metadata: { phone_number_id: "PN1" }, history: [] } },
            { field: "smb_app_state_sync", value: { metadata: { phone_number_id: "PN1" }, state_sync: [] } },
          ],
        },
      ],
    });
    expect(events.map((e) => e.kind)).toEqual(["echo", "other", "other"]);
    expect(events[0]).toMatchObject({ to: "5511987654321", text: "respondi do app" });
    expect(events[1]).toEqual({ kind: "other", field: "history", phoneNumberId: "PN1" });
  });

  it("corpo inesperado não quebra", () => {
    expect(parseWhatsappCloudWebhook(null)).toEqual([]);
    expect(parseWhatsappCloudWebhook({ entry: "x" })).toEqual([]);
    expect(parseWhatsappCloudWebhook({ entry: [{ changes: [{ field: "messages" }] }] })).toEqual([]);
  });
});

// META_WHATSAPP_APP_SECRET é o secret CERTO pro WhatsApp (App Secret do app
// principal) — META_APP_SECRET sozinha é o secret do app do Instagram, que
// nunca bateu com META_APP_ID (causa real de "Error validating client
// secret" em produção). Fallback pra META_APP_SECRET só durante a
// transição (ver resolveWhatsappAppSecret, whatsapp-cloud.ts).
describe("verifyWhatsappWebhookSignature", () => {
  const originalWhatsappSecret = process.env.META_WHATSAPP_APP_SECRET;
  const originalAppSecret = process.env.META_APP_SECRET;
  afterEach(() => {
    process.env.META_WHATSAPP_APP_SECRET = originalWhatsappSecret;
    process.env.META_APP_SECRET = originalAppSecret;
  });

  it("aceita assinatura correta e recusa errada/ausente, usando META_WHATSAPP_APP_SECRET", () => {
    delete process.env.META_APP_SECRET;
    process.env.META_WHATSAPP_APP_SECRET = "segredo-whatsapp";
    const body = '{"a":1}';
    const sig = "sha256=" + crypto.createHmac("sha256", "segredo-whatsapp").update(body).digest("hex");
    expect(verifyWhatsappWebhookSignature(body, sig)).toBe(true);
    expect(verifyWhatsappWebhookSignature(body + " ", sig)).toBe(false);
    expect(verifyWhatsappWebhookSignature(body, null)).toBe(false);
  });

  it("sem META_WHATSAPP_APP_SECRET, cai pra META_APP_SECRET (fallback de transição)", () => {
    delete process.env.META_WHATSAPP_APP_SECRET;
    process.env.META_APP_SECRET = "segredo-antigo";
    const body = '{"a":1}';
    const sig = "sha256=" + crypto.createHmac("sha256", "segredo-antigo").update(body).digest("hex");
    expect(verifyWhatsappWebhookSignature(body, sig)).toBe(true);
  });

  it("META_WHATSAPP_APP_SECRET tem prioridade sobre META_APP_SECRET quando as duas existem", () => {
    process.env.META_WHATSAPP_APP_SECRET = "segredo-whatsapp";
    process.env.META_APP_SECRET = "segredo-instagram";
    const body = '{"a":1}';
    const sigComAntiga = "sha256=" + crypto.createHmac("sha256", "segredo-instagram").update(body).digest("hex");
    expect(verifyWhatsappWebhookSignature(body, sigComAntiga)).toBe(false);
  });
});

describe("envio", () => {
  it("normaliza número brasileiro pra E.164 sem '+'", () => {
    expect(normalizeCloudRecipient("(11) 98765-4321")).toBe("5511987654321");
    expect(normalizeCloudRecipient("+1 415 555 0100")).toBe("14155550100");
  });

  it("monta corpo de texto e de modelo", () => {
    expect(buildCloudMessageBody("5511", { kind: "text", text: "oi" })).toMatchObject({
      to: "5511",
      type: "text",
      text: { body: "oi" },
    });
    expect(buildCloudMessageBody("5511", { kind: "template", templateName: "hello_world", languageCode: "en_US" })).toMatchObject({
      type: "template",
      template: { name: "hello_world", language: { code: "en_US" } },
    });
  });

  it("erro da Graph API vira frase legível com código", () => {
    const err = describeGraphError(
      400,
      JSON.stringify({ error: { message: "(#131030) Recipient not in allowed list", code: 131030, error_data: { details: "x" } } })
    );
    expect(err.message).toBe("(#131030) Recipient not in allowed list — x (código 131030)");
    expect(err.metaCode).toBe(131030);
  });

  // fbtrace_id é o identificador que o Suporte da Meta pede pra investigar
  // um erro específico (ex.: subcódigo 36008 do Embedded Signup, sem causa
  // documentada) — precisa estar visível na mensagem (a mesma já mostrada
  // na tela) e acessível por fora dela (rawBody), sem precisar reproduzir
  // o erro de novo só pra conseguir citar isso num chamado.
  it("inclui fbtrace_id na mensagem e guarda o corpo cru da resposta (rawBody)", () => {
    const body = JSON.stringify({
      error: {
        message: "Error validating verification code.",
        error_user_msg: "Please make sure your redirect_uri is identical to the one you used in the OAuth dialog request.",
        code: 100,
        error_subcode: 36008,
        fbtrace_id: "AifJC3uPuExlPk6sv6s5cqB",
      },
    });
    const err = describeGraphError(400, body);
    expect(err.message).toContain("fbtrace_id AifJC3uPuExlPk6sv6s5cqB");
    expect(err.message).toContain("código 100");
    expect(err.message).toContain("subcódigo 36008");
    expect(err.metaSubcode).toBe(36008);
    expect(err.fbtraceId).toBe("AifJC3uPuExlPk6sv6s5cqB");
    expect(err.rawBody).toBe(body);
  });

  it("corpo que não é JSON: rawBody guarda o texto cru mesmo assim", () => {
    const err = describeGraphError(500, "upstream connect error");
    expect(err.rawBody).toBe("upstream connect error");
    expect(err.fbtraceId).toBeNull();
  });
});

describe("getWhatsappCloudPublicConfig", () => {
  it("lista o que falta configurar", () => {
    const saved = { ...process.env };
    delete process.env.META_APP_ID;
    delete process.env.META_WHATSAPP_CONFIG_ID;
    delete process.env.META_APP_SECRET;
    process.env.META_WHATSAPP_APP_SECRET = "s";
    process.env.TOKEN_ENCRYPTION_KEY = "k";
    expect(getWhatsappCloudPublicConfig().missing).toEqual(["META_APP_ID", "META_WHATSAPP_CONFIG_ID"]);
    process.env = saved;
  });

  it("sem META_WHATSAPP_APP_SECRET nem META_APP_SECRET (fallback), acusa META_WHATSAPP_APP_SECRET faltando", () => {
    const saved = { ...process.env };
    process.env.META_APP_ID = "app-id";
    process.env.META_WHATSAPP_CONFIG_ID = "config-id";
    delete process.env.META_WHATSAPP_APP_SECRET;
    delete process.env.META_APP_SECRET;
    process.env.TOKEN_ENCRYPTION_KEY = "k";
    expect(getWhatsappCloudPublicConfig().missing).toEqual(["META_WHATSAPP_APP_SECRET"]);
    process.env = saved;
  });

  it("com só META_APP_SECRET (sem a nova), NÃO acusa nada faltando — fallback de transição cobre", () => {
    const saved = { ...process.env };
    process.env.META_APP_ID = "app-id";
    process.env.META_WHATSAPP_CONFIG_ID = "config-id";
    delete process.env.META_WHATSAPP_APP_SECRET;
    process.env.META_APP_SECRET = "s";
    process.env.TOKEN_ENCRYPTION_KEY = "k";
    expect(getWhatsappCloudPublicConfig().missing).toEqual([]);
    process.env = saved;
  });
});

// Diagnóstico do código 100/subcódigo 36008 ("Error validating verification
// code") — hipótese investigada: o "code" sofre alguma mutação (corte,
// re-encode, espaço) entre o navegador e a chamada de verdade à Meta. Estes
// testes confirmam que o tamanho logado bate com o code de entrada, e que o
// code em si NUNCA aparece no log (só o tamanho) — ver comentário grande em
// connectWhatsappCloudAccount/graphRequest, whatsapp-cloud.ts.
describe("exchangeEmbeddedSignupCode — diagnóstico de tamanho do code (nunca loga o code em si)", () => {
  const originalEnv = { ...process.env };
  beforeEach(() => {
    process.env.META_APP_ID = "app-id";
    process.env.META_WHATSAPP_APP_SECRET = "app-secret";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ access_token: "token-fake" }), { status: 200 }))
    );
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
  });

  it("loga o tamanho do code enviado à Meta, igual ao tamanho do code recebido — nunca o code em si", async () => {
    const consoleLogSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = "A".repeat(430); // tamanho realista (ver exemplo da doc oficial)

    await exchangeEmbeddedSignupCode(code);

    const logs = consoleLogSpy.mock.calls.map((args) => args.join(" "));
    expect(logs.some((line) => line.includes("enviado à Meta") && line.includes("tamanho: 430"))).toBe(true);
    expect(logs.every((line) => !line.includes(code))).toBe(true);
    consoleLogSpy.mockRestore();
  });
});

// Conexão manual (teste) — número de teste da Meta digitado à mão pelo
// admin, sem passar pelo Embedded Signup. Cada chamada à Graph (dados do
// número, lista de números, inscrição do webhook) tem seu próprio
// try/catch: uma falhar não derruba as outras nem a conexão em si.
describe("connectWhatsappCloudAccountManually", () => {
  beforeEach(() => {
    whatsappCloudAccountUpsertMock.mockReset().mockImplementation(({ create }: { create: Record<string, unknown> }) => create);
    whatsappCloudAccountDeleteManyMock.mockReset().mockResolvedValue({ count: 0 });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("exige os 3 campos preenchidos", async () => {
    await expect(connectWhatsappCloudAccountManually("clinic-1", { wabaId: "", phoneNumberId: "x", accessToken: "y" })).rejects.toThrow(
      /3 campos/
    );
  });

  it("guarda número/qualidade/status quando as 3 chamadas à Meta funcionam, e nunca loga o token", async () => {
    const consoleLogSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: URL) => {
        const href = url.toString();
        if (href.includes("/subscribed_apps")) return new Response("{}", { status: 200 });
        if (href.includes("/phone_numbers")) {
          return new Response(JSON.stringify({ data: [{ id: "555", quality_rating: "GREEN", status: "CONNECTED" }] }), { status: 200 });
        }
        return new Response(
          JSON.stringify({ id: "555", display_phone_number: "+1 555 644 0720", verified_name: "Teste", quality_rating: "GREEN", status: "CONNECTED" }),
          { status: 200 }
        );
      })
    );

    const account = await connectWhatsappCloudAccountManually("clinic-1", {
      wabaId: "waba-1",
      phoneNumberId: "555",
      accessToken: "secret-token-123",
    });

    expect(account).toMatchObject({
      wabaId: "waba-1",
      phoneNumberId: "555",
      displayPhoneNumber: "+1 555 644 0720",
      qualityRating: "GREEN",
      phoneStatus: "CONNECTED",
      setupError: null,
      accessTokenEnc: "enc:secret-token-123",
    });
    const logs = consoleLogSpy.mock.calls.flat().join(" ");
    expect(logs).not.toContain("secret-token-123");
    consoleLogSpy.mockRestore();
  });

  it("uma chamada falhando não derruba as outras — motivo registrado no setupError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: URL) => {
        const href = url.toString();
        if (href.includes("/subscribed_apps")) return new Response(JSON.stringify({ error: { message: "token inválido" } }), { status: 401 });
        if (href.includes("/phone_numbers")) return new Response(JSON.stringify({ data: [{ id: "555", status: "CONNECTED" }] }), { status: 200 });
        return new Response(JSON.stringify({ error: { message: "sem permissão" } }), { status: 403 });
      })
    );

    const account = await connectWhatsappCloudAccountManually("clinic-1", {
      wabaId: "waba-1",
      phoneNumberId: "555",
      accessToken: "secret-token-123",
    });

    expect(account.phoneStatus).toBe("CONNECTED"); // veio do fallback (lista de números)
    expect(account.setupError).toMatch(/Dados do número/);
    expect(account.setupError).toMatch(/Inscrição do webhook/);
  });
});
