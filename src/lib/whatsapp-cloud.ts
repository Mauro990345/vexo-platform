// WhatsApp oficial — Cloud API da Meta, conectado via Embedded Signup em
// modo Coexistência (o cliente continua usando o app WhatsApp Business no
// celular com o mesmo número e histórico; o VEXO passa a poder enviar pela
// API oficial em paralelo).
//
// Caminho NOVO e paralelo à Evolution API (src/lib/whatsapp.ts): nenhum
// envio de Reativação/Faltou usa este caminho. Confirmação de agendamento,
// lembretes e aviso ao vendedor saem por modelo (ver
// whatsapp-cloud-templates.ts) quando a conta tem o oficial conectado.
//
// Credenciais (mesmo app da Meta do Instagram):
// - META_APP_ID: App ID GERAL do app (tela principal do app no Meta for
//   Developers). NÃO é o META_INSTAGRAM_APP_ID — o produto do Instagram tem
//   um ID próprio, que o SDK do Facebook não aceita (ver comentário no topo
//   de src/lib/instagram.ts).
// - META_APP_SECRET: NÃO é o secret certo pra WhatsApp — causa real de um
//   bug em produção ("Error validating client secret" na troca do code do
//   Embedded Signup): essa variável guarda o App Secret de um app DIFERENTE
//   (o do produto Instagram), que nunca bateu com META_APP_ID (app
//   principal). Mantida só porque o Instagram (instagram.ts) continua
//   usando ela do jeito de sempre — nunca mexer nela por causa do WhatsApp.
// - META_WHATSAPP_APP_SECRET: o App Secret de verdade do app PRINCIPAL
//   (META_APP_ID) — é esta que vale pra WhatsApp. Ver resolveWhatsappAppSecret,
//   abaixo: cai pra META_APP_SECRET se esta não estiver configurada, só por
//   compatibilidade durante a transição — a intenção é sempre usar esta.
// - META_WHATSAPP_CONFIG_ID: ID da configuração "Login do Facebook para
//   Empresas" do tipo Embedded Signup do WhatsApp (criada no painel).
// - META_WEBHOOK_VERIFY_TOKEN: o mesmo token de verificação de webhook já
//   usado pelo Instagram (pode ser digitado igual no produto WhatsApp).

import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { decryptToken, encryptToken } from "@/lib/crypto";
import { validateBrazilianPhone } from "@/lib/whatsapp";

// Mesma versão já usada no resto da integração com a Meta (instagram.ts).
export const WHATSAPP_GRAPH_API_VERSION = "v24.0";
const GRAPH_BASE = `https://graph.facebook.com/${WHATSAPP_GRAPH_API_VERSION}`;

// App Secret certo pra WhatsApp — ver comentário grande no topo do arquivo
// pro motivo de META_APP_SECRET sozinha não servir (é o secret do app do
// Instagram, nunca bateu com META_APP_ID). Fallback pra META_APP_SECRET só
// durante a transição, caso META_WHATSAPP_APP_SECRET ainda não esteja
// configurada em alguma service — a intenção final é sempre usar a nova.
function resolveWhatsappAppSecret(): string | undefined {
  return process.env.META_WHATSAPP_APP_SECRET?.trim() || process.env.META_APP_SECRET;
}

export type WhatsappCloudPublicConfig = {
  appId: string | null;
  configId: string | null;
  graphApiVersion: string;
  // Variáveis faltando no Railway — a tela mostra a lista em vez do botão.
  missing: string[];
};

// Só o que pode ir pro navegador (App ID e config_id não são segredo — o
// próprio SDK do Facebook os expõe na página).
export function getWhatsappCloudPublicConfig(): WhatsappCloudPublicConfig {
  const appId = process.env.META_APP_ID?.trim() || null;
  const configId = process.env.META_WHATSAPP_CONFIG_ID?.trim() || null;
  const missing: string[] = [];
  if (!appId) missing.push("META_APP_ID");
  if (!configId) missing.push("META_WHATSAPP_CONFIG_ID");
  if (!resolveWhatsappAppSecret()) missing.push("META_WHATSAPP_APP_SECRET");
  if (!process.env.TOKEN_ENCRYPTION_KEY) missing.push("TOKEN_ENCRYPTION_KEY");
  return { appId, configId, graphApiVersion: WHATSAPP_GRAPH_API_VERSION, missing };
}

export class WhatsappCloudApiError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number,
    readonly metaCode: number | null,
    readonly metaSubcode: number | null,
    // fbtrace_id: identificador que o Suporte da Meta pede pra investigar um
    // caso específico (ex.: subcódigo 36008 do Embedded Signup, sem causa
    // documentada e com relatos abertos no fórum da própria Meta) — exposto
    // na mensagem (visível na tela) e no log, nunca descartado como antes.
    readonly fbtraceId: string | null = null,
    // Corpo cru da resposta de erro da Graph API — nunca contém secret
    // nenhum (é só {error: {message, code, error_subcode, fbtrace_id,
    // ...}}), só o que a própria Meta decidiu devolver no erro. Logado
    // inteiro por quem chama, pra nunca perder detalhe que `message` acima
    // não cobriu.
    readonly rawBody: string = ""
  ) {
    super(message);
    this.name = "WhatsappCloudApiError";
  }
}

// Formato de erro padrão da Graph API: { error: { message, code,
// error_subcode, error_user_msg, error_data: { details }, fbtrace_id } }.
// Monta uma frase com tudo que ajuda a entender a causa (a Meta coloca o
// motivo real às vezes em error_user_msg, às vezes em error_data.details) —
// sempre com fbtrace_id junto quando vier, pra citar num chamado de suporte
// da Meta sem precisar caçar no log do Railway.
export function describeGraphError(httpStatus: number, bodyText: string): WhatsappCloudApiError {
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: {
        message?: string;
        code?: number;
        error_subcode?: number;
        error_user_msg?: string;
        error_user_title?: string;
        error_data?: { details?: string };
        fbtrace_id?: string;
      };
    };
    const e = parsed.error;
    if (e) {
      const parts = [e.error_user_title, e.error_user_msg, e.message, e.error_data?.details].filter(
        (p): p is string => Boolean(p && p.trim())
      );
      const unique = parts.filter((p, i) => parts.indexOf(p) === i);
      const codeLabel = [
        e.code != null ? `código ${e.code}` : null,
        e.error_subcode != null ? `subcódigo ${e.error_subcode}` : null,
        e.fbtrace_id ? `fbtrace_id ${e.fbtrace_id}` : null,
      ]
        .filter(Boolean)
        .join(", ");
      return new WhatsappCloudApiError(
        `${unique.join(" — ") || "Erro sem descrição da Meta"}${codeLabel ? ` (${codeLabel})` : ""}`,
        httpStatus,
        e.code ?? null,
        e.error_subcode ?? null,
        e.fbtrace_id ?? null,
        bodyText
      );
    }
  } catch {
    // corpo não é JSON — cai no texto cru abaixo
  }
  return new WhatsappCloudApiError(`HTTP ${httpStatus}: ${bodyText.slice(0, 500)}`, httpStatus, null, null, null, bodyText);
}

export async function graphRequest<T>(
  path: string,
  init: { method?: "GET" | "POST" | "DELETE"; token?: string; body?: unknown; query?: Record<string, string> } = {}
): Promise<T> {
  const url = new URL(`${GRAPH_BASE}/${path.replace(/^\//, "")}`);
  for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v);
  // Mesmo diagnóstico do código 100/subcódigo 36008 (ver connectWhatsappCloudAccount)
  // — só o tamanho, nunca o code em si. Lido de volta do próprio URL (não
  // da variável original) pra pegar o valor exatamente como vai na
  // requisição, depois do URLSearchParams — descarta qualquer mutação
  // (corte, re-encode, espaço) entre "recebido pelo servidor" e "enviado à Meta".
  if (path === "oauth/access_token" && init.query?.code) {
    console.log(`[vexo:whatsapp-cloud] code enviado à Meta (oauth/access_token) — tamanho: ${url.searchParams.get("code")?.length}`);
  }
  const headers: Record<string, string> = {};
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(url, {
    method: init.method ?? "GET",
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
  });
  const text = await res.text();
  if (!res.ok) throw describeGraphError(res.status, text);
  return (text ? JSON.parse(text) : {}) as T;
}

// Troca o "code" devolvido pelo FB.login do Embedded Signup por um token.
// Fluxo pelo SDK JavaScript (janela popup) — sem redirect_uri.
export async function exchangeEmbeddedSignupCode(code: string): Promise<{ accessToken: string; expiresAt: Date | null }> {
  const appId = process.env.META_APP_ID?.trim();
  const appSecret = resolveWhatsappAppSecret();
  if (!appId || !appSecret) throw new Error("META_APP_ID / META_WHATSAPP_APP_SECRET não configurados no servidor.");
  const data = await graphRequest<{ access_token?: string; expires_in?: number }>("oauth/access_token", {
    query: { client_id: appId, client_secret: appSecret, code },
  });
  if (!data.access_token) throw new Error("A Meta não devolveu token na troca do código.");
  return {
    accessToken: data.access_token,
    // Token de usuário do sistema de integração normalmente NÃO expira
    // (sem expires_in); se vier, guarda.
    expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : null,
  };
}

// Plano B pra quando a janela não devolver o waba_id pelo postMessage
// (acontece se o navegador bloquear a mensagem, ou numa versão da janela
// que não manda os dados da sessão): os IDs das contas autorizadas vêm
// nos "granular_scopes" do próprio token.
export async function findWabaIdsFromToken(accessToken: string): Promise<string[]> {
  const appId = process.env.META_APP_ID?.trim();
  const appSecret = resolveWhatsappAppSecret();
  if (!appId || !appSecret) return [];
  const data = await graphRequest<{
    data?: { granular_scopes?: { scope: string; target_ids?: string[] }[] };
  }>("debug_token", { query: { input_token: accessToken, access_token: `${appId}|${appSecret}` } });
  const scopes = data.data?.granular_scopes ?? [];
  const ids = scopes
    .filter((s) => s.scope === "whatsapp_business_management" || s.scope === "whatsapp_business_messaging")
    .flatMap((s) => s.target_ids ?? []);
  return Array.from(new Set(ids));
}

export type WabaPhoneNumber = {
  id: string;
  display_phone_number?: string;
  verified_name?: string;
  platform_type?: string;
  quality_rating?: string;
  status?: string;
};

export async function listWabaPhoneNumbers(wabaId: string, accessToken: string): Promise<WabaPhoneNumber[]> {
  const data = await graphRequest<{ data?: WabaPhoneNumber[] }>(`${wabaId}/phone_numbers`, {
    token: accessToken,
    query: { fields: "id,display_phone_number,verified_name,platform_type,quality_rating,status" },
  });
  return data.data ?? [];
}

export async function fetchPhoneNumberInfo(phoneNumberId: string, accessToken: string): Promise<WabaPhoneNumber> {
  return graphRequest<WabaPhoneNumber>(phoneNumberId, {
    token: accessToken,
    query: { fields: "id,display_phone_number,verified_name,platform_type,quality_rating,status" },
  });
}

// Inscreve o app do VEXO nos webhooks desta WABA — sem isso a Meta não
// manda nada pra /api/webhooks/whatsapp (os campos assinados em si são
// configurados uma vez no painel do app, produto WhatsApp > Configuração).
export async function subscribeAppToWaba(wabaId: string, accessToken: string): Promise<void> {
  await graphRequest(`${wabaId}/subscribed_apps`, { method: "POST", token: accessToken });
}

export async function unsubscribeAppFromWaba(wabaId: string, accessToken: string): Promise<void> {
  await graphRequest(`${wabaId}/subscribed_apps`, { method: "DELETE", token: accessToken });
}

// Coexistência: pede à Meta pra mandar (pelo webhook) os contatos
// ("smb_app_state_sync") e o histórico de conversas ("history") do app do
// celular. Só pode ser pedido uma vez por conexão e dentro de 24h depois
// dela. Nesta versão mínima o VEXO só registra o que chegar no log do
// webhook — não importa histórico pra lugar nenhum ainda.
export type SmbSyncType = "smb_app_state_sync" | "history";
export async function requestSmbAppDataSync(phoneNumberId: string, accessToken: string, syncType: SmbSyncType): Promise<void> {
  await graphRequest(`${phoneNumberId}/smb_app_data`, {
    method: "POST",
    token: accessToken,
    body: { messaging_product: "whatsapp", sync_type: syncType },
  });
}

// Número de destino: formato brasileiro vira E.164 sem "+" ("5511987654321");
// número digitado com "+" e código de outro país vai como veio (só os
// dígitos) — sem isso, "+1 415 555 0100" (11 dígitos) seria lido como DDD 14.
export function normalizeCloudRecipient(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("+") && !trimmed.replace(/\D/g, "").startsWith("55")) {
    return trimmed.replace(/\D/g, "");
  }
  const br = validateBrazilianPhone(raw);
  return br.valid ? br.e164 : raw.replace(/\D/g, "");
}

export type CloudSendPayload =
  | { kind: "text"; text: string }
  | { kind: "template"; templateName: string; languageCode: string };

export function buildCloudMessageBody(to: string, payload: CloudSendPayload): Record<string, unknown> {
  if (payload.kind === "text") {
    return {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "text",
      text: { preview_url: false, body: payload.text },
    };
  }
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "template",
    template: { name: payload.templateName, language: { code: payload.languageCode } },
  };
}

export async function sendCloudMessage(
  phoneNumberId: string,
  accessToken: string,
  to: string,
  payload: CloudSendPayload
): Promise<{ waMessageId: string | null }> {
  const data = await graphRequest<{ messages?: { id: string }[] }>(`${phoneNumberId}/messages`, {
    method: "POST",
    token: accessToken,
    body: buildCloudMessageBody(to, payload),
  });
  return { waMessageId: data.messages?.[0]?.id ?? null };
}

// ---------------------------------------------------------------------------
// Conexão (chamado pela server action depois que a janela da Meta termina)
// ---------------------------------------------------------------------------

export type EmbeddedSignupResult = {
  code: string;
  wabaId?: string | null;
  phoneNumberId?: string | null;
  businessId?: string | null;
  // Nome do evento da janela: "FINISH" (número novo, Cloud API normal),
  // "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING" (Coexistência) etc.
  finishEvent?: string | null;
};

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function connectWhatsappCloudAccount(clinicId: string, input: EmbeddedSignupResult) {
  if (!input.code) throw new Error("A janela da Meta não devolveu o código de autorização.");

  // Diagnóstico do código 100/subcódigo 36008 ("Error validating
  // verification code") — NUNCA loga o code em si, só o tamanho, pra
  // descartar (ou confirmar) truncamento/corrupção entre o navegador e
  // aqui. Comparar com o tamanho logado no navegador (WhatsappEmbeddedSignupButton)
  // e o tamanho logado em exchangeEmbeddedSignupCode (o que de fato sai
  // pra Meta) — os 3 precisam bater.
  console.log(`[vexo:whatsapp-cloud] code recebido pelo servidor — tamanho: ${input.code.length}`);

  const { accessToken, expiresAt } = await exchangeEmbeddedSignupCode(input.code);

  let wabaId = input.wabaId || null;
  if (!wabaId) {
    const ids = await findWabaIdsFromToken(accessToken);
    wabaId = ids[0] ?? null;
  }
  if (!wabaId) {
    throw new Error("Não foi possível identificar a conta do WhatsApp Business autorizada (WABA). Tente conectar de novo.");
  }

  let phone: WabaPhoneNumber | null = null;
  if (input.phoneNumberId) {
    phone = await fetchPhoneNumberInfo(input.phoneNumberId, accessToken).catch(() => ({ id: input.phoneNumberId! }));
  } else {
    const numbers = await listWabaPhoneNumbers(wabaId, accessToken);
    phone = numbers[0] ?? null;
  }
  if (!phone?.id) {
    throw new Error("A conta do WhatsApp Business foi autorizada, mas nenhum número veio junto. Tente conectar de novo.");
  }

  const coexistence = input.finishEvent === "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING";
  const setupErrors: string[] = [];

  let webhookSubscribedAt: Date | null = null;
  try {
    await subscribeAppToWaba(wabaId, accessToken);
    webhookSubscribedAt = new Date();
  } catch (err) {
    setupErrors.push(`Inscrição do webhook: ${errorText(err)}`);
  }

  // Mesmo número conectado antes em OUTRA conta (ex.: teste na Clínica
  // Demo e depois na conta real) — phoneNumberId é único; a conexão nova
  // vence.
  await prisma.whatsappCloudAccount.deleteMany({ where: { phoneNumberId: phone.id, NOT: { clinicId } } });

  const data = {
    wabaId,
    phoneNumberId: phone.id,
    businessId: input.businessId || null,
    displayPhoneNumber: phone.display_phone_number ?? null,
    verifiedName: phone.verified_name ?? null,
    accessTokenEnc: encryptToken(accessToken),
    tokenExpiresAt: expiresAt,
    coexistence,
    webhookSubscribedAt,
    contactsSyncRequestedAt: null,
    historySyncRequestedAt: null,
    setupError: null as string | null,
    templatesSubmittedAt: null,
    templatesError: null,
    connectedAt: new Date(),
  };
  const account = await prisma.whatsappCloudAccount.upsert({
    where: { clinicId },
    create: { clinicId, ...data },
    update: data,
  });

  // Sincronização de contatos e histórico só existe na Coexistência, e só
  // depois do webhook inscrito (é por ele que os dados chegam). Ordem
  // recomendada: contatos primeiro, depois histórico.
  let contactsSyncRequestedAt: Date | null = null;
  let historySyncRequestedAt: Date | null = null;
  if (coexistence && webhookSubscribedAt) {
    try {
      await requestSmbAppDataSync(phone.id, accessToken, "smb_app_state_sync");
      contactsSyncRequestedAt = new Date();
    } catch (err) {
      setupErrors.push(`Sincronização de contatos: ${errorText(err)}`);
    }
    try {
      await requestSmbAppDataSync(phone.id, accessToken, "history");
      historySyncRequestedAt = new Date();
    } catch (err) {
      setupErrors.push(`Sincronização do histórico: ${errorText(err)}`);
    }
  }

  return prisma.whatsappCloudAccount.update({
    where: { id: account.id },
    data: {
      contactsSyncRequestedAt,
      historySyncRequestedAt,
      setupError: setupErrors.length ? setupErrors.join("\n") : null,
    },
  });
}

export type ManualConnectInput = { wabaId: string; phoneNumberId: string; accessToken: string };

// Conexão manual (teste) — só pra admin gravar o vídeo de revisão da Meta
// com o número de teste da Meta, sem passar pelo Embedded Signup (que a
// Meta só libera depois da aprovação). Os 3 campos vêm digitados pelo
// admin, não de uma janela da Meta. Nunca lança erro de chamada à Graph —
// cada chamada tem seu próprio try/catch e o motivo vai pro setupError,
// igual ao fluxo de cima; só lança se faltar algum dos 3 campos.
export async function connectWhatsappCloudAccountManually(clinicId: string, input: ManualConnectInput) {
  const wabaId = input.wabaId.trim();
  const phoneNumberId = input.phoneNumberId.trim();
  const accessToken = input.accessToken.trim();
  if (!wabaId || !phoneNumberId || !accessToken) {
    throw new Error("Preencha os 3 campos: ID da conta (WABA), ID do número e token de acesso.");
  }

  const setupErrors: string[] = [];

  let phone: WabaPhoneNumber | null = null;
  try {
    phone = await fetchPhoneNumberInfo(phoneNumberId, accessToken);
  } catch (err) {
    setupErrors.push(`Dados do número: ${errorText(err)}`);
  }

  try {
    const numbers = await listWabaPhoneNumbers(wabaId, accessToken);
    if (!phone) phone = numbers.find((n) => n.id === phoneNumberId) ?? numbers[0] ?? null;
  } catch (err) {
    setupErrors.push(`Lista de números da conta: ${errorText(err)}`);
  }

  let webhookSubscribedAt: Date | null = null;
  try {
    await subscribeAppToWaba(wabaId, accessToken);
    webhookSubscribedAt = new Date();
  } catch (err) {
    setupErrors.push(`Inscrição do webhook: ${errorText(err)}`);
  }

  // Mesmo número conectado antes em OUTRA conta — phoneNumberId é único; a
  // conexão nova vence (mesma regra do fluxo de Embedded Signup).
  await prisma.whatsappCloudAccount.deleteMany({ where: { phoneNumberId, NOT: { clinicId } } });

  const data = {
    wabaId,
    phoneNumberId,
    businessId: null,
    displayPhoneNumber: phone?.display_phone_number ?? null,
    verifiedName: phone?.verified_name ?? null,
    qualityRating: phone?.quality_rating ?? null,
    phoneStatus: phone?.status ?? null,
    accessTokenEnc: encryptToken(accessToken),
    tokenExpiresAt: null,
    coexistence: false,
    webhookSubscribedAt,
    contactsSyncRequestedAt: null,
    historySyncRequestedAt: null,
    setupError: setupErrors.length ? setupErrors.join("\n") : null,
    templatesSubmittedAt: null,
    templatesError: null,
    connectedAt: new Date(),
  };
  return prisma.whatsappCloudAccount.upsert({
    where: { clinicId },
    create: { clinicId, ...data },
    update: data,
  });
}

// Número em Coexistência não pode ser "desregistrado" pela API — continua
// funcionando no app do celular. Desconectar aqui = parar de receber
// webhooks desta conta e apagar o token do VEXO. Se a inscrição não puder
// ser desfeita (token já revogado pelo cliente, por exemplo), apaga mesmo
// assim.
export async function disconnectWhatsappCloudAccount(clinicId: string): Promise<void> {
  const account = await prisma.whatsappCloudAccount.findUnique({ where: { clinicId } });
  if (!account) return;
  try {
    await unsubscribeAppFromWaba(account.wabaId, decryptToken(account.accessTokenEnc));
  } catch (err) {
    console.warn("[vexo:whatsapp-cloud] Falha ao cancelar inscrição do webhook ao desconectar:", errorText(err));
  }
  await prisma.whatsappCloudAccount.delete({ where: { id: account.id } });
}

export async function sendWhatsappCloudTestMessage(clinicId: string, rawTo: string, payload: CloudSendPayload) {
  const account = await prisma.whatsappCloudAccount.findUnique({ where: { clinicId } });
  if (!account) throw new Error("Nenhum WhatsApp oficial conectado nesta conta.");
  const to = normalizeCloudRecipient(rawTo);
  if (to.length < 10) throw new Error("Número de destino inválido — inclua DDD (e o código do país, se não for do Brasil).");
  if (payload.kind === "text" && !payload.text.trim()) throw new Error("Escreva a mensagem.");
  if (payload.kind === "template" && !payload.templateName.trim()) throw new Error("Informe o nome do modelo.");

  const record = {
    accountId: account.id,
    direction: "OUTBOUND" as const,
    contactNumber: to,
    type: payload.kind,
    text: payload.kind === "text" ? payload.text : `[modelo] ${payload.templateName} (${payload.languageCode})`,
  };
  try {
    const { waMessageId } = await sendCloudMessage(account.phoneNumberId, decryptToken(account.accessTokenEnc), to, payload);
    await prisma.whatsappCloudMessage.create({ data: { ...record, waMessageId, status: "sent" } });
  } catch (err) {
    await prisma.whatsappCloudMessage.create({ data: { ...record, status: "failed", error: errorText(err) } });
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Webhook
// ---------------------------------------------------------------------------

// Assinatura do webhook: HMAC-SHA256 do corpo cru com o App Secret do app
// PRINCIPAL (META_WHATSAPP_APP_SECRET — ver resolveWhatsappAppSecret, acima),
// no header X-Hub-Signature-256 (mesmo esquema do Instagram, que usa o
// secret do app do Instagram em vez deste).
export function verifyWhatsappWebhookSignature(rawBody: string, signatureHeader: string | null): boolean {
  const appSecret = resolveWhatsappAppSecret();
  if (!appSecret || !signatureHeader) return false;
  const expected = "sha256=" + crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signatureHeader);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export type WhatsappCloudWebhookEvent =
  | {
      kind: "message";
      phoneNumberId: string;
      waMessageId: string;
      from: string;
      contactName: string | null;
      type: string;
      text: string | null;
      timestamp: Date | null;
    }
  | {
      kind: "echo";
      phoneNumberId: string;
      waMessageId: string;
      to: string;
      type: string;
      text: string | null;
      timestamp: Date | null;
    }
  | {
      kind: "status";
      phoneNumberId: string;
      waMessageId: string;
      status: string;
      recipient: string | null;
      error: string | null;
    }
  // history / smb_app_state_sync / account_update etc. — só ficam no log
  // cru nesta versão; o evento normalizado serve pra contar na tela.
  | { kind: "other"; field: string; phoneNumberId: string | null };

type RawMessage = {
  id?: string;
  from?: string;
  to?: string;
  type?: string;
  timestamp?: string;
  text?: { body?: string };
  button?: { text?: string };
  interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } };
  image?: { caption?: string };
  video?: { caption?: string };
  document?: { caption?: string; filename?: string };
  reaction?: { emoji?: string };
};

function messagePreview(m: RawMessage): string | null {
  return (
    m.text?.body ??
    m.button?.text ??
    m.interactive?.button_reply?.title ??
    m.interactive?.list_reply?.title ??
    m.image?.caption ??
    m.video?.caption ??
    m.document?.caption ??
    m.document?.filename ??
    m.reaction?.emoji ??
    null
  );
}

function parseTimestamp(ts: string | undefined): Date | null {
  if (!ts) return null;
  const n = Number(ts);
  return Number.isFinite(n) ? new Date(n * 1000) : null;
}

// Função pura (testada) — transforma o corpo do webhook numa lista simples
// de eventos. Formato da Meta: { object: "whatsapp_business_account",
// entry: [{ id: <waba>, changes: [{ field, value }] }] }.
export function parseWhatsappCloudWebhook(body: unknown): WhatsappCloudWebhookEvent[] {
  const events: WhatsappCloudWebhookEvent[] = [];
  const entries = (body as { entry?: unknown[] } | null)?.entry;
  if (!Array.isArray(entries)) return events;

  for (const entry of entries) {
    const changes = (entry as { changes?: unknown[] })?.changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      const { field, value } = (change ?? {}) as { field?: string; value?: Record<string, unknown> };
      if (!field || !value) continue;
      const phoneNumberId = ((value.metadata as { phone_number_id?: string } | undefined)?.phone_number_id ?? null) as string | null;

      if (field === "messages" && phoneNumberId) {
        const contacts = (value.contacts as { wa_id?: string; profile?: { name?: string } }[] | undefined) ?? [];
        for (const m of (value.messages as RawMessage[] | undefined) ?? []) {
          if (!m.id || !m.from) continue;
          const contact = contacts.find((c) => c.wa_id === m.from) ?? contacts[0];
          events.push({
            kind: "message",
            phoneNumberId,
            waMessageId: m.id,
            from: m.from,
            contactName: contact?.profile?.name ?? null,
            type: m.type ?? "unknown",
            text: messagePreview(m),
            timestamp: parseTimestamp(m.timestamp),
          });
        }
        for (const s of (value.statuses as
          | { id?: string; status?: string; recipient_id?: string; errors?: { title?: string; message?: string; code?: number }[] }[]
          | undefined) ?? []) {
          if (!s.id || !s.status) continue;
          const err = s.errors?.[0];
          events.push({
            kind: "status",
            phoneNumberId,
            waMessageId: s.id,
            status: s.status,
            recipient: s.recipient_id ?? null,
            error: err ? [err.title, err.message, err.code != null ? `código ${err.code}` : null].filter(Boolean).join(" — ") : null,
          });
        }
        continue;
      }

      if (field === "smb_message_echoes" && phoneNumberId) {
        for (const m of (value.message_echoes as RawMessage[] | undefined) ?? []) {
          if (!m.id || !m.to) continue;
          events.push({
            kind: "echo",
            phoneNumberId,
            waMessageId: m.id,
            to: m.to,
            type: m.type ?? "unknown",
            text: messagePreview(m),
            timestamp: parseTimestamp(m.timestamp),
          });
        }
        continue;
      }

      events.push({ kind: "other", field, phoneNumberId });
    }
  }
  return events;
}

// Grava os eventos de mensagem/status na tabela de teste. Eventos de um
// número que não está conectado em nenhuma conta são ignorados (ficam só no
// log cru).
export async function applyWhatsappCloudWebhookEvents(events: WhatsappCloudWebhookEvent[]): Promise<void> {
  const phoneIds = Array.from(new Set(events.map((e) => e.phoneNumberId).filter((id): id is string => Boolean(id))));
  if (!phoneIds.length) return;
  const accounts = await prisma.whatsappCloudAccount.findMany({
    where: { phoneNumberId: { in: phoneIds } },
    select: { id: true, phoneNumberId: true },
  });
  const accountByPhone = new Map(accounts.map((a) => [a.phoneNumberId, a.id]));

  for (const event of events) {
    if (event.kind === "other" || !event.phoneNumberId) continue;
    const accountId = accountByPhone.get(event.phoneNumberId);
    if (!accountId) continue;

    if (event.kind === "status") {
      // Status pode chegar de mensagem que não foi enviada pela tela de
      // teste (ex.: enviada por outro sistema) — aí não há linha pra
      // atualizar, e tudo bem.
      await prisma.whatsappCloudMessage.updateMany({
        where: { waMessageId: event.waMessageId },
        data: { status: event.status, ...(event.error ? { error: event.error } : {}) },
      });
      // Falha que a Meta só avisa depois (ex.: pagamento): a Message do VEXO
      // (confirmação, lembrete, aviso ao vendedor) passa a "não enviou" no Status.
      if (event.status === "failed") {
        await prisma.message.updateMany({
          where: { waMessageId: event.waMessageId },
          data: { status: "FAILED", failReason: `WhatsApp oficial: ${event.error ?? "a Meta recusou a entrega."}`.slice(0, 2000) },
        });
      }
      continue;
    }

    const isInbound = event.kind === "message";
    // upsert pelo waMessageId: a Meta pode reenviar o mesmo evento.
    await prisma.whatsappCloudMessage.upsert({
      where: { waMessageId: event.waMessageId },
      create: {
        accountId,
        direction: isInbound ? "INBOUND" : "ECHO",
        waMessageId: event.waMessageId,
        contactNumber: isInbound ? event.from : event.to,
        contactName: isInbound ? event.contactName : null,
        type: event.type,
        text: event.text,
        ...(event.timestamp ? { createdAt: event.timestamp } : {}),
      },
      update: {},
    });
  }
}
