// Modelos (templates) "utility" do WhatsApp oficial usados pelos envios
// automáticos: confirmação de agendamento e lembretes (clínica) e aviso de
// lead ao vendedor (loja). Modelo é ativo de CADA conta de WhatsApp da Meta
// (WABA) — não existe compartilhamento entre contas de clientes —, então
// cada cliente precisa ter os 4 criados e aprovados na própria conta (ver
// submitWhatsappCloudTemplates).
//
// Parâmetros NOMEADOS (parameter_format NAMED): o envio passa cada valor
// pelo nome, sem depender da ordem.

import { prisma } from "@/lib/prisma";
import { decryptToken } from "@/lib/crypto";
import { graphRequest } from "@/lib/whatsapp-cloud";
import { startOfBrazilDay } from "@/lib/timezone";
import { PUBLIC_APP_URL } from "@/lib/public-url";
import { ADDRESS_CARD_MAPS_BUTTON, ADDRESS_CARD_WAZE_BUTTON } from "@/lib/clinic-location";

export const CLOUD_TEMPLATE_LANGUAGE = "pt_BR";

export type CloudTemplateName =
  | "vexo_confirmacao_botoes_v2"
  | "vexo_lembrete_12h_v2"
  | "vexo_lembrete_3h_v2"
  | "vexo_aviso_lead"
  | `vexo_faltou_${1 | 2 | 3 | 4 | 5}`
  // Antigos (não são mais criados): seguem enviados enquanto o novo não for aprovado.
  | "vexo_confirmacao_agendamento"
  | "vexo_lembrete_consulta";

type TemplateDefinition = {
  name: CloudTemplateName;
  label: string;
  body: string;
  // Exemplo de cada parâmetro do corpo (a Meta exige na criação).
  examples: Record<string, string>;
  // Botões de link: <domínio público>/<path>/<id da conta> (rotas /m e /w).
  buttons?: { text: string; path: "m" | "w" }[];
  // Modelo antigo que este substitui.
  replaces?: CloudTemplateName;
};

const ADDRESS_EXAMPLE = "Rua das Flores, 100 - Centro, São Paulo - SP";
const EXAMPLES = { nome: "Ana", clinica: "Clínica Exemplo", data: "sexta-feira, 05/09", quando: "amanhã (05/09)", hora: "15h", endereco: ADDRESS_EXAMPLE };

// Sequência "Não compareceu" (follow-up.ts): textos e prazos fixos, porque cada
// passo é um modelo aprovado pela Meta. O prazo do 1º conta do clique em "Não
// compareceu"; os demais, do envio anterior.
export const NO_SHOW_SEQUENCE: readonly { offsetHours: number; name: CloudTemplateName; body: string }[] = [
  { offsetHours: 3, name: "vexo_faltou_1", body: "Oi, {{nome}}! Sentimos sua falta na avaliação. Está tudo bem por aí?" },
  { offsetHours: 24, name: "vexo_faltou_2", body: "Oi, {{nome}}! Imprevistos acontecem, sem problema. Quer que eu veja um novo horário para a sua avaliação?" },
  { offsetHours: 72, name: "vexo_faltou_3", body: "Oi, {{nome}}! Sua avaliação ainda está sem data. Fica melhor para você de manhã ou à tarde?" },
  { offsetHours: 96, name: "vexo_faltou_4", body: "Oi, {{nome}}! Você ainda quer fazer a sua avaliação? Se sim, me responde por aqui que eu cuido do horário." },
  { offsetHours: 168, name: "vexo_faltou_5", body: "Oi, {{nome}}! Vou parar por aqui para não te incomodar 😊 Quando quiser remarcar a sua avaliação, é só me responder. Vai ser um prazer te receber." },
];

export const CLOUD_TEMPLATES: readonly TemplateDefinition[] = [
  {
    name: "vexo_confirmacao_botoes_v2",
    label: "Confirmação do agendamento",
    body:
      "Oi, {{nome}}! Seu horário está confirmado 😊\n" +
      "Esperamos você na {{clinica}} no dia {{data}}, às {{hora}}.\n" +
      "Endereço: {{endereco}}\n" +
      "Até lá!",
    examples: { nome: EXAMPLES.nome, clinica: EXAMPLES.clinica, data: EXAMPLES.data, hora: EXAMPLES.hora, endereco: EXAMPLES.endereco },
    buttons: [
      { text: ADDRESS_CARD_MAPS_BUTTON, path: "m" },
      { text: ADDRESS_CARD_WAZE_BUTTON, path: "w" },
    ],
    replaces: "vexo_confirmacao_agendamento",
  },
  {
    name: "vexo_lembrete_12h_v2",
    label: "Lembrete 12h antes",
    body:
      "Oi, {{nome}}! Passando para lembrar da sua consulta na {{clinica}}, {{quando}}, às {{hora}}.\n" +
      "Endereço: {{endereco}}\n" +
      "Vai ser um prazer receber você!",
    examples: { nome: EXAMPLES.nome, clinica: EXAMPLES.clinica, quando: EXAMPLES.quando, hora: EXAMPLES.hora, endereco: EXAMPLES.endereco },
    replaces: "vexo_lembrete_consulta",
  },
  {
    name: "vexo_lembrete_3h_v2",
    label: "Lembrete 3h antes",
    body:
      "Oi, {{nome}}! Daqui a pouco é a sua consulta na {{clinica}}, hoje às {{hora}}.\n" +
      "Endereço: {{endereco}}\n" +
      "Já estamos te esperando!",
    examples: { nome: EXAMPLES.nome, clinica: EXAMPLES.clinica, hora: EXAMPLES.hora, endereco: EXAMPLES.endereco },
    replaces: "vexo_lembrete_consulta",
  },
  {
    name: "vexo_aviso_lead",
    label: "Aviso de lead ao vendedor",
    body:
      "Novo pedido de orçamento recebido pelo VEXO.\n" +
      "Cliente: {{nome}}\n" +
      "WhatsApp: {{telefone}}\n" +
      "Resumo: {{resumo}}\n" +
      "Entre em contato com o cliente pelo número acima.",
    examples: {
      nome: "Carlos Souza",
      telefone: "+55 11 98765-4321",
      resumo: "Quer orçamento de cozinha planejada de 3 metros, para entrega em março.",
    },
  },
  ...NO_SHOW_SEQUENCE.map((step, i) => ({
    name: step.name,
    label: `Não compareceu, passo ${i + 1}`,
    body: step.body,
    examples: { nome: EXAMPLES.nome },
  })),
];

const LEGACY_TEMPLATES: readonly TemplateDefinition[] = [
  {
    name: "vexo_confirmacao_agendamento",
    label: "Confirmação do agendamento (antigo)",
    body:
      "Olá, {{nome}}. Seu agendamento na {{clinica}} está confirmado para {{data}}, às {{hora}}.\n" +
      "Endereço: {{endereco}}.\n" +
      "Se precisar remarcar, responda esta mensagem.",
    examples: {},
  },
  {
    name: "vexo_lembrete_consulta",
    label: "Lembrete da consulta (antigo)",
    body:
      "Olá, {{nome}}. Lembrete: sua consulta na {{clinica}} é {{quando}}, às {{hora}}.\n" +
      "Endereço: {{endereco}}.\n" +
      "Se precisar remarcar, responda esta mensagem.",
    examples: {},
  },
];

function findTemplate(name: string): TemplateDefinition | undefined {
  return [...CLOUD_TEMPLATES, ...LEGACY_TEMPLATES].find((t) => t.name === name);
}

// A Meta recusa (subcódigo 2388299) modelo que começa ou termina com variável
// — pontuação ou emoji antes/depois dela não contam como texto.
export function templateEdgeError(body: string): string | null {
  return /^[^\p{L}\p{N}{]*\{\{|\}\}[^\p{L}\p{N}}]*$/u.test(body)
    ? "o texto começa ou termina com variável, a Meta não aceita."
    : null;
}

// Envio já pronto pra fila (Message.whatsappTemplate, ver dispatch.ts):
// modelo + valores + destino opcional (sem destino = telefone do lead) + id da
// conta pros botões de link.
export type CloudTemplateMessage = { name: CloudTemplateName; params: Record<string, string>; to?: string; linkId?: string };

export function encodeCloudTemplateMessage(message: CloudTemplateMessage): string {
  return JSON.stringify(message);
}

export function decodeCloudTemplateMessage(raw: string | null | undefined): CloudTemplateMessage | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CloudTemplateMessage;
    if (!findTemplate(parsed?.name) || typeof parsed.params !== "object" || !parsed.params) return null;
    return parsed;
  } catch {
    return null;
  }
}

// A Meta recusa parâmetro com quebra de linha, tab ou mais de 4 espaços
// seguidos, e parâmetro vazio. Também corta textos longos (corpo inteiro
// tem limite de 1024 caracteres).
export function sanitizeTemplateParam(value: string | null | undefined, maxLength = 300, fallback = "não informado"): string {
  const clean = (value ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
  if (!clean) return fallback;
  return clean.length > maxLength ? `${clean.slice(0, maxLength - 1).trimEnd()}…` : clean;
}

// {{resumo}} do aviso ao vendedor: o motivo registrado pela IA ou, sem ele,
// as últimas 3 mensagens do lead — numa linha só, limpo e cortado no fim.
export const LEAD_ALERT_SUMMARY_MAX = 300;
export function buildLeadAlertSummary(reason: string | null | undefined, recentMessages: { sender: string; content: string }[]): string {
  const leadLines = recentMessages.filter((m) => m.sender === "LEAD").slice(-3).map((m) => m.content);
  return sanitizeTemplateParam(reason?.trim() || leadLines.join(" / "), LEAD_ALERT_SUMMARY_MAX);
}

// Corpo da requisição de envio de um modelo com parâmetros nomeados. Só vão
// os parâmetros que o texto do modelo usa (a Meta recusa sobra).
export function buildCloudTemplateBody(to: string, message: CloudTemplateMessage): Record<string, unknown> {
  const definition = findTemplate(message.name)!;
  const buttons = message.linkId ? (definition.buttons ?? []) : [];
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "template",
    template: {
      name: message.name,
      language: { code: CLOUD_TEMPLATE_LANGUAGE },
      components: [
        {
          type: "body",
          parameters: Array.from(definition.body.matchAll(/\{\{(\w+)\}\}/g), ([, name]) => ({
            type: "text",
            parameter_name: name,
            text: sanitizeTemplateParam(message.params[name!]),
          })),
        },
        ...buttons.map((_, index) => ({
          type: "button",
          sub_type: "url",
          index: String(index),
          parameters: [{ type: "text", text: message.linkId }],
        })),
      ],
    },
  };
}

// "hoje (05/09)", "amanhã (05/09)" ou "dia 05/09", no fuso de Brasília.
export function formatReminderWhen(scheduledAt: Date, now: Date): string {
  const dayMs = 24 * 60 * 60 * 1000;
  const diffDays = Math.round((startOfBrazilDay(scheduledAt).getTime() - startOfBrazilDay(now).getTime()) / dayMs);
  const date = scheduledAt.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" });
  if (diffDays === 0) return `hoje (${date})`;
  if (diffDays === 1) return `amanhã (${date})`;
  return `dia ${date}`;
}

// "sexta-feira, 05/09" e "15h" / "15h30", no fuso de Brasília.
export function formatAppointmentDateParts(scheduledAt: Date): { data: string; hora: string } {
  const tz = "America/Sao_Paulo";
  const weekday = scheduledAt.toLocaleDateString("pt-BR", { weekday: "long", timeZone: tz });
  const date = scheduledAt.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: tz });
  const [h, m] = scheduledAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: tz }).split(":");
  return { data: `${weekday}, ${date}`, hora: m === "00" ? `${Number(h)}h` : `${Number(h)}h${m}` };
}

// ---------------------------------------------------------------------------
// Criação na conta da cliente e status
// ---------------------------------------------------------------------------

export function buildTemplateCreationBody(t: TemplateDefinition): Record<string, unknown> {
  return {
    name: t.name,
    language: CLOUD_TEMPLATE_LANGUAGE,
    category: "UTILITY",
    parameter_format: "NAMED",
    components: [
      {
        type: "BODY",
        text: t.body,
        example: {
          body_text_named_params: Object.entries(t.examples).map(([param_name, example]) => ({ param_name, example })),
        },
      },
      ...(t.buttons
        ? [
            {
              type: "BUTTONS",
              buttons: t.buttons.map((b) => ({
                type: "URL",
                text: b.text,
                url: `${PUBLIC_APP_URL}/${b.path}/{{1}}`,
                example: ["exemplo"],
              })),
            },
          ]
        : []),
    ],
  };
}

export type CloudTemplateStatus = {
  name: CloudTemplateName;
  label: string;
  // null = ainda não criado nesta conta.
  status: string | null;
  category: string | null;
  rejectedReason: string | null;
};

type RemoteTemplate = { name: string; language?: string; status?: string; category?: string; rejected_reason?: string };

async function fetchRemoteTemplates(wabaId: string, token: string): Promise<RemoteTemplate[]> {
  const data = await graphRequest<{ data?: RemoteTemplate[] }>(`${wabaId}/message_templates`, {
    token,
    query: { fields: "name,language,status,category,rejected_reason", limit: "200" },
  });
  return (data.data ?? []).filter((t) => t.language === CLOUD_TEMPLATE_LANGUAGE);
}

export async function getWhatsappCloudTemplateStatuses(clinicId: string): Promise<CloudTemplateStatus[]> {
  const account = await prisma.whatsappCloudAccount.findUnique({ where: { clinicId } });
  if (!account) return [];
  const remote = await fetchRemoteTemplates(account.wabaId, decryptToken(account.accessTokenEnc));
  return CLOUD_TEMPLATES.map((t) => {
    const found = remote.find((r) => r.name === t.name);
    return {
      name: t.name,
      label: t.label,
      status: found?.status ?? null,
      category: found?.category ?? null,
      rejectedReason: found?.rejected_reason && found.rejected_reason !== "NONE" ? found.rejected_reason : null,
    };
  });
}

// Cria na conta da cliente os modelos que ainda não existem lá (os já
// criados, em qualquer status, ficam como estão). Devolve o erro de cada
// modelo que a Meta recusou criar.
export async function submitWhatsappCloudTemplates(clinicId: string): Promise<{ created: string[]; errors: string[] }> {
  const account = await prisma.whatsappCloudAccount.findUnique({ where: { clinicId } });
  if (!account) throw new Error("Nenhum WhatsApp oficial conectado nesta conta.");
  const token = decryptToken(account.accessTokenEnc);
  const existing = new Set((await fetchRemoteTemplates(account.wabaId, token)).map((t) => t.name));
  const created: string[] = [];
  const errors: string[] = [];
  for (const t of CLOUD_TEMPLATES) {
    if (existing.has(t.name)) continue;
    const edgeError = templateEdgeError(t.body);
    if (edgeError) {
      errors.push(`${t.label}: ${edgeError}`);
      continue;
    }
    try {
      await graphRequest(`${account.wabaId}/message_templates`, { method: "POST", token, body: buildTemplateCreationBody(t) });
      created.push(t.label);
    } catch (err) {
      errors.push(`${t.label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  await prisma.whatsappCloudAccount.update({
    where: { id: account.id },
    data: { templatesSubmittedAt: new Date(), templatesError: errors.length ? errors.join("\n") : null },
  });
  return { created, errors };
}

// Data do conjunto atual de modelos: conta que enviou antes disso recebe os
// novos pelo worker, uma vez. Mudou CLOUD_TEMPLATES, avance a data (nunca no
// futuro, senão repete a cada minuto).
const TEMPLATE_SET_SINCE = new Date("2026-12-31T22:06:52Z");

// Worker (a cada minuto): cria os modelos nas contas recém-conectadas (ou
// reconectadas). Uma tentativa por conexão — erro fica na tela WhatsApp
// oficial e o botão "Enviar modelos para aprovação" tenta de novo; nunca em loop.
export async function submitPendingWhatsappCloudTemplates(): Promise<{ accounts: number }> {
  const pending = await prisma.whatsappCloudAccount.findMany({
    where: { OR: [{ templatesSubmittedAt: null }, { templatesSubmittedAt: { lt: TEMPLATE_SET_SINCE } }] },
    select: { id: true, clinicId: true },
  });
  for (const account of pending) {
    try {
      await submitWhatsappCloudTemplates(account.clinicId);
    } catch (err) {
      // Falhou antes de chegar à Meta (ex.: token ilegível): marca mesmo assim, pra não repetir a cada minuto.
      await prisma.whatsappCloudAccount
        .update({
          where: { id: account.id },
          data: { templatesSubmittedAt: new Date(), templatesError: err instanceof Error ? err.message : String(err) },
        })
        .catch((updateErr) => console.error("[vexo:whatsapp-cloud] Falha ao gravar erro dos modelos:", updateErr));
    }
  }
  return { accounts: pending.length };
}

// ---------------------------------------------------------------------------
// Envio
// ---------------------------------------------------------------------------

// Modelo novo ainda não aprovado (ou aprovado como marketing) e o antigo
// aprovado na conta: vai o antigo. Sem conseguir consultar a Meta, vai o
// antigo (o já aprovado nas contas conectadas antes).
async function resolveTemplate(wabaId: string, token: string, message: CloudTemplateMessage): Promise<CloudTemplateMessage> {
  const replaces = findTemplate(message.name)?.replaces;
  if (!replaces) return message;
  const remote = await fetchRemoteTemplates(wabaId, token).catch(() => null);
  // shortcut: consulta a Meta a cada envio; guardar o status no banco se o volume pesar.
  if (!remote) return { ...message, name: replaces };
  const approved = (name: string) => remote.find((r) => r.name === name && r.status === "APPROVED");
  const next = approved(message.name);
  if (next && next.category !== "MARKETING") return message;
  return approved(replaces) ? { ...message, name: replaces } : message;
}

// Uma tentativa só (sem retry): quem chama grava "não enviou" + motivo.
export async function sendCloudTemplateMessage(
  account: { wabaId: string; phoneNumberId: string; accessTokenEnc: string },
  to: string,
  message: CloudTemplateMessage
): Promise<{ waMessageId: string | null; content: string }> {
  const token = decryptToken(account.accessTokenEnc);
  const resolved = await resolveTemplate(account.wabaId, token, message);
  const data = await graphRequest<{ messages?: { id: string }[] }>(`${account.phoneNumberId}/messages`, {
    method: "POST",
    token,
    body: buildCloudTemplateBody(to, resolved),
  });
  return { waMessageId: data.messages?.[0]?.id ?? null, content: renderCloudTemplate(resolved) };
}

// Texto do modelo já preenchido — vai no `content` da Message (histórico da
// conversa e tela Status), igual ao que o lead lê.
export function renderCloudTemplate(message: CloudTemplateMessage): string {
  const body = findTemplate(message.name)?.body ?? "";
  return body.replace(/\{\{(\w+)\}\}/g, (_, key: string) => sanitizeTemplateParam(message.params[key]));
}
