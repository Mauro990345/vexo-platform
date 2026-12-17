// Mensagem de endereço da clínica (📍 endereço + Google Maps + Waze), a
// ÚLTIMA mensagem do fluxo de confirmação de agendamento no Instagram —
// enviada pelo código, nunca pelo prompt da IA (pedido explícito).
//
// Links Maps/Waze (ver clinicMapLinks): o campo "Link do Google Maps" saiu
// da tela. Conta que já tem link/coordenadas salvos continua usando (mais
// preciso); as demais usam busca pelo endereço completo, com CEP — o CEP
// evita a busca cair em outra cidade/estado, como já aconteceu no Waze com
// endereço sem cidade.
//
// Onde é usada:
// - fireAttendanceConfirmationSequence/dispatch.ts: endereço como último
//   elo da sequência apresentação -> vídeo -> cafezinho -> final.
// - maybeSendInstagramAddressMessage (conversation-pipeline.ts): contas
//   sem nenhum item na sequência — logo depois da confirmação do
//   agendamento.

import type { Prisma } from "@prisma/client";
import { PUBLIC_APP_URL } from "@/lib/public-url";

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

export type LatLng = { lat: number; lng: number };

// ---------------------------------------------------------------------------
// Mensagem
// ---------------------------------------------------------------------------

// Formato pedido pro Waze — navegação direto pras coordenadas. 6 casas
// decimais (~10 cm) — mais que isso é ruído.
export function buildWazeUrl(coords: LatLng): string {
  const fmt = (n: number) => String(Number(n.toFixed(6)));
  return `https://waze.com/ul?ll=${fmt(coords.lat)},${fmt(coords.lng)}&navigate=yes`;
}

export function buildMapsSearchUrl(address: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address.trim())}`;
}

export function buildWazeSearchUrl(address: string): string {
  return `https://waze.com/ul?q=${encodeURIComponent(address.trim())}&navigate=yes`;
}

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

function clinicCoords(clinic: Pick<ClinicAddressFields, "googleMapsLat" | "googleMapsLng">): LatLng | null {
  return clinic.googleMapsLat != null && clinic.googleMapsLng != null
    ? { lat: clinic.googleMapsLat, lng: clinic.googleMapsLng }
    : null;
}

// Links dos botões Maps/Waze. Null sem endereço. Link do Maps salvo (contas
// antigas) e coordenadas salvas têm prioridade; senão, busca pelo endereço.
export function clinicMapLinks(
  clinic: Omit<ClinicAddressFields, "id">
): { maps: string; waze: string } | null {
  const address = clinic.address?.trim();
  if (!address) return null;
  const savedMaps = clinic.googleMapsUrl?.trim();
  const coords = clinicCoords(clinic);
  return {
    maps: savedMaps && isGoogleMapsUrl(savedMaps) ? savedMaps : buildMapsSearchUrl(address),
    waze: coords ? buildWazeUrl(coords) : buildWazeSearchUrl(address),
  };
}

// Texto do endereço — plano B do cartão (Instagram), com links curtos.
export function buildClinicAddressMessage(
  clinic: ClinicAddressFields,
  appUrl: string = PUBLIC_APP_URL
): string | null {
  const address = clinic.address?.trim();
  if (!address) return null;
  const links = clinicMapLinks(clinic)!;
  return [
    `📍 ${address}`,
    `Google Maps: ${shortLink(appUrl, "m", clinic.id, links.maps)}`,
    `Waze: ${shortLink(appUrl, "w", clinic.id, links.waze)}`,
  ].join("\n");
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

// Null sem endereço.
export function buildClinicAddressCard(clinic: ClinicAddressFields): AddressCard | null {
  const links = clinicMapLinks(clinic);
  if (!links) return null;
  return {
    ...splitAddressForCard(clinic.address!.trim()),
    buttons: [
      { title: ADDRESS_CARD_MAPS_BUTTON, url: links.maps },
      { title: ADDRESS_CARD_WAZE_BUTTON, url: links.waze },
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
