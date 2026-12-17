import type { AccountType, BriefingVexoGoal } from "@prisma/client";
import { formatBrazilianPhoneForDisplay, parseWhatsappNumberList } from "@/lib/whatsapp";

// Regras do formulário de briefing (/briefing/[token]) — duas versões,
// escolhidas pelo tipo da conta: Clínica (endereço e WhatsApp da clínica
// obrigatórios) e Loja (endereço opcional, WhatsApp do vendedor/dono
// obrigatório). Funções puras, usadas pela página, pela action e pela aba
// "Briefing" do admin.

export const BRAZIL_STATES = [
  "AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO", "MA", "MT", "MS", "MG", "PA",
  "PB", "PR", "PE", "PI", "RJ", "RN", "RS", "RO", "RR", "SC", "SP", "SE", "TO",
] as const;

export type BriefingAddressInput = {
  zip: string;
  street: string;
  number: string;
  complement: string;
  district: string;
  city: string;
  state: string;
};

export type BriefingAddress = {
  zip: string; // 00000-000
  street: string;
  number: string;
  complement: string | null;
  district: string;
  city: string;
  state: string; // UF
};

export function onlyDigits(value: string): string {
  return value.replace(/\D/g, "");
}

// Máscara do CEP enquanto digita: 00000-000.
export function formatZip(value: string): string {
  const d = onlyDigits(value).slice(0, 8);
  return d.length > 5 ? `${d.slice(0, 5)}-${d.slice(5)}` : d;
}

// Máscara do WhatsApp enquanto digita: (21) 99822-3038 / (21) 3822-3038.
export function formatPhoneInput(value: string): string {
  const d = onlyDigits(value).slice(0, 11);
  if (d.length <= 2) return d.length ? `(${d}` : "";
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

function isBlankAddress(a: BriefingAddressInput): boolean {
  return Object.values(a).every((v) => !v.trim());
}

// Valida o endereço. `required`: versão Clínica. Na Loja, endereço todo em
// branco é aceito (sem loja física); começou a preencher, precisa completar.
export function parseBriefingAddress(
  input: BriefingAddressInput,
  required: boolean
): { ok: true; address: BriefingAddress | null } | { ok: false; error: string } {
  if (!required && isBlankAddress(input)) return { ok: true, address: null };
  const zipDigits = onlyDigits(input.zip);
  const street = input.street.trim();
  const number = input.number.trim();
  const district = input.district.trim();
  const city = input.city.trim();
  const state = input.state.trim().toUpperCase();
  if (zipDigits.length !== 8) return { ok: false, error: "Informe um CEP válido (8 números)." };
  if (!street || !number || !district || !city) {
    return { ok: false, error: "Preencha rua, número, bairro e cidade do endereço." };
  }
  if (!(BRAZIL_STATES as readonly string[]).includes(state)) return { ok: false, error: "Escolha o estado (UF)." };
  return {
    ok: true,
    address: {
      zip: formatZip(zipDigits),
      street,
      number,
      complement: input.complement.trim() || null,
      district,
      city,
      state,
    },
  };
}

// Mesmo formato do endereço usado no cartão de Maps/Waze
// (Clinic.address): "Av. Paulista, 1578, Bela Vista, São Paulo - SP, 01310-200".
export function buildBriefingAddressLine(a: BriefingAddress): string {
  return [a.street, a.number, a.complement, a.district, `${a.city} - ${a.state}`, a.zip].filter(Boolean).join(", ");
}

// Clínica: um número (o da clínica). Loja: de 1 a 3 (quem recebe os
// orçamentos), sem repetir. Devolve no formato "(21) 99822-3038".
export function parseBriefingWhatsapps(
  raws: readonly string[],
  accountType: AccountType
): { ok: true; numbers: string[] } | { ok: false; error: string } {
  const parsed = parseWhatsappNumberList(accountType === "STORE" ? raws : raws.slice(0, 1));
  if (!parsed.ok) {
    return { ok: false, error: parsed.error.startsWith("No máximo") ? parsed.error : "Informe um WhatsApp válido, com DDD." };
  }
  if (parsed.numbers.length === 0) return { ok: false, error: "Informe um WhatsApp válido, com DDD." };
  return { ok: true, numbers: parsed.numbers.map(formatBrazilianPhoneForDisplay) };
}

// O que o envio do briefing grava na conta — nunca sobrescreve o que o
// admin já preencheu: endereço; na Clínica, o WhatsApp da clínica; na Loja,
// a lista de quem recebe os orçamentos.
export function buildClinicUpdatesFromBriefing(params: {
  accountType: AccountType;
  clinic: { address: string | null; clientWhatsappNumber: string | null; ownerWhatsappNumbers: readonly string[] };
  address: BriefingAddress | null;
  whatsapps: string[];
}): { address?: string; clientWhatsappNumber?: string; ownerWhatsappNumbers?: string[] } {
  const updates: { address?: string; clientWhatsappNumber?: string; ownerWhatsappNumbers?: string[] } = {};
  if (params.address && !params.clinic.address?.trim()) updates.address = buildBriefingAddressLine(params.address);
  if (params.accountType === "STORE") {
    if (params.clinic.ownerWhatsappNumbers.every((n) => !n.trim())) updates.ownerWhatsappNumbers = params.whatsapps;
  } else if (!params.clinic.clientWhatsappNumber?.trim() && params.whatsapps[0]) {
    updates.clientWhatsappNumber = params.whatsapps[0];
  }
  return updates;
}

// Textos que mudam entre as duas versões (formulário e aba do admin).
export type BriefingCopy = {
  intro: string;
  flagship: string;
  averageTicket: string;
  revenue: string;
  hasSecretary: string;
  addressTitle: string;
  whatsapp: string;
  goals: { value: BriefingVexoGoal; label: string }[];
};

export function getBriefingCopy(accountType: AccountType): BriefingCopy {
  if (accountType === "STORE") {
    return {
      intro: "Estas informações nos ajudam a configurar o atendimento da sua loja com precisão. Leva cerca de 2 minutos.",
      flagship: "Qual o principal produto ou serviço vendido pela loja?",
      averageTicket: "Qual o ticket médio das vendas?",
      revenue: "Qual a faixa de faturamento atual da loja/empresa?",
      hasSecretary: "Você tem vendedor ou atendente?",
      addressTitle: "Endereço da loja (se tiver loja física)",
      whatsapp: "WhatsApp de quem recebe os orçamentos (dono e/ou vendedor)",
      goals: [
        { value: "SELL_MORE", label: "Vender mais" },
        { value: "ANSWER_CUSTOMERS_FASTER", label: "Responder os clientes mais rápido" },
        { value: "STOP_DEPENDING_ON_PAID_ADS", label: "Parar de depender de anúncio pago" },
        { value: "OTHER", label: "Outro" },
      ],
    };
  }
  return {
    intro: "Estas informações nos ajudam a configurar o atendimento da sua clínica com precisão. Leva cerca de 2 minutos.",
    flagship: "Qual o principal procedimento/serviço oferecido pela clínica?",
    averageTicket: "Qual o ticket médio dos procedimentos?",
    revenue: "Qual a faixa de faturamento atual da clínica/empresa?",
    hasSecretary: "Você tem secretária?",
    addressTitle: "Endereço da clínica",
    whatsapp: "WhatsApp da clínica (com DDD)",
    goals: [
      { value: "SCHEDULE_MORE_EVALUATIONS", label: "Agendar mais avaliações" },
      { value: "REDUCE_NO_SHOW", label: "Reduzir falta em consulta" },
      { value: "STOP_DEPENDING_ON_PAID_ADS", label: "Parar de depender de anúncio pago" },
      { value: "OTHER", label: "Outro" },
    ],
  };
}

// Rótulo de qualquer objetivo, inclusive de uma resposta enviada antes de a
// conta mudar de tipo.
export const BRIEFING_GOAL_LABELS: Record<BriefingVexoGoal, string> = {
  SCHEDULE_MORE_EVALUATIONS: "Agendar mais avaliações",
  REDUCE_NO_SHOW: "Reduzir falta em consulta",
  STOP_DEPENDING_ON_PAID_ADS: "Parar de depender de anúncio pago",
  OTHER: "Outro",
  SELL_MORE: "Vender mais",
  ANSWER_CUSTOMERS_FASTER: "Responder os clientes mais rápido",
};

// ViaCEP (consulta pública de CEP, chamada do navegador do cliente). Nunca
// lança: qualquer falha devolve null e o cliente preenche à mão.
export async function lookupZip(
  zip: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ street: string; district: string; city: string; state: string } | null> {
  const digits = onlyDigits(zip);
  if (digits.length !== 8) return null;
  try {
    const res = await fetchImpl(`https://viacep.com.br/ws/${digits}/json/`);
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || data.erro) return null;
    return {
      street: String(data.logradouro ?? ""),
      district: String(data.bairro ?? ""),
      city: String(data.localidade ?? ""),
      state: String(data.uf ?? ""),
    };
  } catch {
    return null;
  }
}
