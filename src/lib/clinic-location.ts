// Mensagem de endereço da clínica (📍 endereço + Google Maps + Waze), a
// ÚLTIMA mensagem do fluxo de confirmação de agendamento no Instagram —
// enviada pelo código, nunca pelo prompt da IA (pedido explícito).
//
// Regra principal (bug real relatado): o Waze já levou lead pra outro
// estado quando a busca era só pelo texto do endereço. Por isso o link do
// Waze é montado SÓ a partir das coordenadas (latitude/longitude) extraídas
// do link do Google Maps que o admin colou — nunca do texto. Sem
// coordenadas, a mensagem sai sem Waze.
//
// Onde é usada:
// - updateClinicSettings (clinicas/actions.ts): valida o link e extrai as
//   coordenadas UMA vez, ao salvar (seguindo o redirecionamento do link
//   curto) — nada de chamada ao Google na hora do envio.
// - fireAttendanceConfirmationSequence/dispatch.ts: endereço como último
//   elo da sequência apresentação -> vídeo -> cafezinho -> final.
// - maybeSendInstagramAddressMessage (conversation-pipeline.ts): contas
//   sem nenhum item na sequência — logo depois da confirmação do
//   agendamento.

import type { Prisma } from "@prisma/client";

// ---------------------------------------------------------------------------
// Validação do link
// ---------------------------------------------------------------------------

// Aceita só links do Google Maps: google.com/maps (qualquer domínio do
// Google, ex.: google.com.br/maps), maps.google.com, maps.app.goo.gl e
// goo.gl/maps.
export function isGoogleMapsUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  const host = url.hostname.toLowerCase();
  const path = url.pathname.toLowerCase();

  if (host === "maps.app.goo.gl") return url.pathname.length > 1;
  if (host === "goo.gl" || host === "www.goo.gl") return path.startsWith("/maps/") && path.length > "/maps/".length;
  // google.com, google.com.br, google.co.uk... (com ou sem www.)
  const googleHost = /^(www\.)?google\.[a-z.]{2,8}$/.test(host);
  if (googleHost) return path === "/maps" || path.startsWith("/maps/");
  if (/^maps\.google\.[a-z.]{2,8}$/.test(host)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Extração de coordenadas
// ---------------------------------------------------------------------------

export type LatLng = { lat: number; lng: number };

function toLatLng(latRaw: string, lngRaw: string): LatLng | null {
  const lat = Number(latRaw);
  const lng = Number(lngRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (lat === 0 && lng === 0) return null;
  return { lat, lng };
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const NUM = "(-?\\d{1,3}(?:\\.\\d+)?)";
const PAIR = new RegExp(`^\\s*${NUM}\\s*,\\s*${NUM}\\s*$`);

// Extrai as coordenadas de um link LONGO do Google Maps, na ordem do mais
// confiável pro menos confiável:
// 1. "!3d<lat>!4d<lng>" (no trecho "data=" de /maps/place/...): o pino
//    EXATO do local — é o que o link curto de "Compartilhar" normalmente
//    vira depois do redirecionamento.
// 2. Parâmetro com "lat,lng" (query=, q=, ll=, destination=, daddr=...):
//    formato de link montado com coordenadas.
// 3. Trecho do caminho que já é "lat,lng" (/maps/place/-23.5,-46.6).
// 4. "@lat,lng" — SÓ em /maps/place/: ali é o centro do mapa aberto no
//    próprio local. Em outros caminhos (ex.: /maps/@...) é só onde o mapa
//    estava, não o endereço — recusado.
// null = não deu pra extrair com segurança.
export function extractCoordinatesFromMapsUrl(raw: string): LatLng | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  const full = safeDecode(url.href);

  const pin = full.match(/!3d(-?\d{1,3}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/);
  if (pin) {
    const c = toLatLng(pin[1]!, pin[2]!);
    if (c) return c;
  }

  for (const key of ["query", "q", "ll", "destination", "daddr", "center", "sll"]) {
    const value = url.searchParams.get(key);
    const m = value?.match(PAIR);
    if (m) {
      const c = toLatLng(m[1]!, m[2]!);
      if (c) return c;
    }
  }

  for (const segment of safeDecode(url.pathname).split("/")) {
    const m = segment.replace(/\+/g, "").match(PAIR);
    if (m) {
      const c = toLatLng(m[1]!, m[2]!);
      if (c) return c;
    }
  }

  if (/\/maps\/place\//i.test(url.pathname)) {
    const at = safeDecode(url.pathname).match(new RegExp(`@${NUM},${NUM}`));
    if (at) {
      const c = toLatLng(at[1]!, at[2]!);
      if (c) return c;
    }
  }
  return null;
}

// Página de consentimento de cookies do Google (aparece pra alguns IPs)
// carrega o destino real no parâmetro "continue".
function unwrapConsentUrl(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.hostname.startsWith("consent.")) {
      return url.searchParams.get("continue") ?? raw;
    }
  } catch {
    // ignora
  }
  return raw;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const MAX_REDIRECTS = 6;
const RESOLVE_TIMEOUT_MS = 8_000;

// Resolve as coordenadas de qualquer link aceito por isGoogleMapsUrl:
// tenta o próprio link; se não tiver coordenadas (link curto, ou longo só
// com o nome do lugar), segue os redirecionamentos um a um, testando cada
// destino; no fim, procura o pino exato (!3d/!4d) no HTML da página
// final. Nunca lança — falha de rede/timeout = null (mensagem sai sem
// Waze, admin vê o aviso).
export async function resolveGoogleMapsCoordinates(rawUrl: string, fetchImpl: FetchLike = fetch): Promise<LatLng | null> {
  let current = unwrapConsentUrl(rawUrl.trim());
  const direct = extractCoordinatesFromMapsUrl(current);
  if (direct) return direct;

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const res = await fetchImpl(current, {
        redirect: "manual",
        signal: AbortSignal.timeout(RESOLVE_TIMEOUT_MS),
        headers: { "User-Agent": "Mozilla/5.0 (compatible; VEXO/1.0)", "Accept-Language": "pt-BR,pt;q=0.9" },
      });
      const location = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && location) {
        current = unwrapConsentUrl(new URL(location, current).href);
        const fromRedirect = extractCoordinatesFromMapsUrl(current);
        if (fromRedirect) return fromRedirect;
        continue;
      }
      if (!res.ok) return null;
      const html = await res.text();
      const pin = html.match(/!3d(-?\d{1,3}\.\d+)!4d(-?\d{1,3}\.\d+)/);
      return pin ? toLatLng(pin[1]!, pin[2]!) : null;
    }
  } catch (err) {
    console.warn("[vexo:clinic-location] Falha ao resolver link do Google Maps:", err instanceof Error ? err.message : err);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Mensagem
// ---------------------------------------------------------------------------

// Formato pedido pro Waze — navegação direto pras coordenadas. 6 casas
// decimais (~10 cm) — mais que isso é ruído.
export function buildWazeUrl(coords: LatLng): string {
  const fmt = (n: number) => String(Number(n.toFixed(6)));
  return `https://waze.com/ul?ll=${fmt(coords.lat)},${fmt(coords.lng)}&navigate=yes`;
}

// null = não enviar nada (sem endereço). Link do Maps vazio = só o
// endereço. Sem coordenadas = endereço + Maps, sem Waze.
type ClinicAddressFields = {
  id: string;
  address: string | null;
  googleMapsUrl: string | null;
  googleMapsLat: number | null;
  googleMapsLng: number | null;
};

// Links curtos do próprio VEXO (/m/<id> -> Google Maps, /w/<id> -> Waze,
// ver src/app/m e src/app/w) — só no plano B em texto. Sem APP_URL
// (ambiente mal configurado), cai pros links completos.
function shortLink(appUrl: string, prefix: "m" | "w", clinicId: string, fullUrl: string): string {
  return appUrl ? `${appUrl}/${prefix}/${clinicId}` : fullUrl;
}

function clinicCoords(clinic: ClinicAddressFields): LatLng | null {
  return clinic.googleMapsLat != null && clinic.googleMapsLng != null
    ? { lat: clinic.googleMapsLat, lng: clinic.googleMapsLng }
    : null;
}

// Texto do endereço — plano B do cartão (Instagram), com links curtos.
export function buildClinicAddressMessage(
  clinic: ClinicAddressFields,
  appUrl: string = process.env.APP_URL ?? ""
): string | null {
  const address = clinic.address?.trim();
  if (!address) return null;
  const lines = [`📍 ${address}`];
  const mapsUrl = clinic.googleMapsUrl?.trim();
  if (mapsUrl) {
    lines.push(`Google Maps: ${shortLink(appUrl, "m", clinic.id, mapsUrl)}`);
    const coords = clinicCoords(clinic);
    if (coords) lines.push(`Waze: ${shortLink(appUrl, "w", clinic.id, buildWazeUrl(coords))}`);
  }
  return lines.join("\n");
}

// Cartão do endereço no Instagram (Generic Template). imageUrl fica
// reservado pra etapa 2 (imagem do mapa) — nunca preenchido por enquanto.
export type AddressCard = {
  title: string;
  subtitle?: string;
  imageUrl?: string;
  buttons: { title: string; url: string }[];
};

export const ADDRESS_CARD_TEXT_MAX = 80;
export const ADDRESS_CARD_MAPS_BUTTON = "Abrir no Google Maps";
export const ADDRESS_CARD_WAZE_BUTTON = "Abrir no Waze";

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

// Até 80 caracteres o endereço inteiro vai no título. Acima disso, rua e
// número no título e o resto (bairro, cidade, CEP) no subtítulo.
export function splitAddressForCard(address: string): { title: string; subtitle?: string } {
  const full = address.trim();
  if (full.length <= ADDRESS_CARD_TEXT_MAX) return { title: full };
  const parts = full.split(/\s*,\s*/).filter(Boolean);
  const takesNumber = parts.length > 2 && /^(\d|n[º°o.]|s\/?n)/i.test(parts[1]!);
  const head = parts.slice(0, takesNumber ? 2 : 1).join(", ");
  const tail = parts.slice(takesNumber ? 2 : 1).join(", ");
  return {
    title: clip(head, ADDRESS_CARD_TEXT_MAX),
    ...(tail ? { subtitle: clip(tail, ADDRESS_CARD_TEXT_MAX) } : {}),
  };
}

// Null sem endereço ou sem link do Maps (aí vai só o texto, como antes).
export function buildClinicAddressCard(clinic: ClinicAddressFields): AddressCard | null {
  const address = clinic.address?.trim();
  const mapsUrl = clinic.googleMapsUrl?.trim();
  if (!address || !mapsUrl) return null;
  const coords = clinicCoords(clinic);
  return {
    ...splitAddressForCard(address),
    buttons: [
      { title: ADDRESS_CARD_MAPS_BUTTON, url: mapsUrl },
      ...(coords ? [{ title: ADDRESS_CARD_WAZE_BUTTON, url: buildWazeUrl(coords) }] : []),
    ],
  };
}

export function encodeAddressCard(card: AddressCard): string {
  return JSON.stringify(card);
}

export function decodeAddressCard(raw: string): AddressCard | null {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.title === "string" && Array.isArray(parsed.buttons)) return parsed as AddressCard;
  } catch {
    // JSON inválido — trata como sem cartão (vai o texto).
  }
  return null;
}

// ---------------------------------------------------------------------------
// Trava de "uma vez só" (usada pelos dois pontos de envio)
// ---------------------------------------------------------------------------

// Janela padrão da Meta: fora de 24h desde a última mensagem do lead, o
// Instagram recusa mensagem livre — nem tenta.
export const ADDRESS_MESSAGE_WINDOW_MS = 24 * 60 * 60 * 1000;

type Db = Prisma.TransactionClient;

// Decide e reivindica, de forma atômica, o envio da mensagem de endereço
// pra ESTE agendamento. true = quem chamou deve criar a Message agora.
// Regras:
// - Só uma vez por agendamento: Appointment.addressMessageSentAt. Única
//   exceção: o agendamento foi remarcado (scheduleConfirmedAt depois do
//   último envio) — aí volta a ser elegível, mas a regra abaixo ainda
//   segura o reenvio se o endereço for o mesmo.
// - Nunca repete a MESMA mensagem na conversa (remarcação sem mudança de
//   endereço, ou um agendamento novo na mesma conversa).
// - Lead precisa ter escrito nas últimas 24h (janela do Instagram).
export async function claimAddressMessage(
  db: Db,
  params: { appointmentId: string; conversationId: string; content: string; now?: Date }
): Promise<boolean> {
  const now = params.now ?? new Date();
  const appointment = await db.appointment.findUnique({
    where: { id: params.appointmentId },
    select: { addressMessageSentAt: true, scheduleConfirmedAt: true, status: true },
  });
  if (!appointment) return false;
  if (appointment.status !== "SCHEDULED" && appointment.status !== "CONFIRMED") return false;
  const sentAt = appointment.addressMessageSentAt;
  if (sentAt && !(appointment.scheduleConfirmedAt && appointment.scheduleConfirmedAt > sentAt)) return false;

  const lastInbound = await db.message.findFirst({
    where: { conversationId: params.conversationId, direction: "INBOUND" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  if (!lastInbound || now.getTime() - lastInbound.createdAt.getTime() > ADDRESS_MESSAGE_WINDOW_MS) return false;

  const sameAlready = await db.message.findFirst({
    where: {
      conversationId: params.conversationId,
      direction: "OUTBOUND",
      content: params.content,
      status: { in: ["PENDING", "SENDING", "SENT"] },
    },
    select: { id: true },
  });
  if (sameAlready) {
    // Já está na conversa — marca como enviado pra não reavaliar à toa.
    await db.appointment.updateMany({ where: { id: params.appointmentId, addressMessageSentAt: sentAt }, data: { addressMessageSentAt: now } });
    return false;
  }

  const claim = await db.appointment.updateMany({
    where: { id: params.appointmentId, addressMessageSentAt: sentAt },
    data: { addressMessageSentAt: now },
  });
  return claim.count === 1;
}
