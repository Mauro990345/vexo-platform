import { describe, expect, it } from "vitest";
import { CLOUD_TEMPLATES, buildCloudTemplateBody, buildLeadAlertSummary, LEAD_ALERT_SUMMARY_MAX, buildTemplateCreationBody, decodeCloudTemplateMessage, encodeCloudTemplateMessage, formatAppointmentDateParts, formatReminderWhen, renderCloudTemplate, sanitizeTemplateParam, templateEdgeError } from "./whatsapp-cloud-templates";

describe("sanitizeTemplateParam", () => {
  it("tira quebra de linha/tab e espaços repetidos (a Meta recusa)", () => {
    expect(sanitizeTemplateParam("a\nb\t c     d")).toBe("a b c d");
  });
  it("vazio vira o texto padrão (parâmetro vazio é recusado)", () => {
    expect(sanitizeTemplateParam("  ")).toBe("não informado");
  });
  it("corta texto longo", () => {
    expect(sanitizeTemplateParam("x".repeat(50), 10)).toHaveLength(10);
  });
});

describe("modelos", () => {
  it("cada variável do texto tem exemplo, e nenhum texto começa ou termina com variável", () => {
    for (const t of CLOUD_TEMPLATES) {
      const vars = Array.from(t.body.matchAll(/\{\{(\w+)\}\}/g), (m) => m[1]);
      expect(new Set(vars)).toEqual(new Set(Object.keys(t.examples)));
      expect(t.body.trim().startsWith("{{")).toBe(false);
      expect(t.body.trim().endsWith("}}")).toBe(false);
    }
  });
  it("criação vai como UTILITY, pt_BR, parâmetros nomeados", () => {
    const body = buildTemplateCreationBody(CLOUD_TEMPLATES[0]!) as { category: string; language: string; parameter_format: string };
    expect(body).toMatchObject({ category: "UTILITY", language: "pt_BR", parameter_format: "NAMED" });
  });
  it("envio leva cada parâmetro pelo nome, já limpo", () => {
    const body = buildCloudTemplateBody("5511999999999", { name: "vexo_aviso_lead", params: { nome: "Ana\nLima", telefone: "1", resumo: "" } });
    expect(body).toMatchObject({
      to: "5511999999999",
      template: {
        name: "vexo_aviso_lead",
        language: { code: "pt_BR" },
        components: [
          {
            type: "body",
            parameters: [
              { type: "text", parameter_name: "nome", text: "Ana Lima" },
              { type: "text", parameter_name: "telefone", text: "1" },
              { type: "text", parameter_name: "resumo", text: "não informado" },
            ],
          },
        ],
      },
    });
  });
  it("texto preenchido (histórico/Status) igual ao que o lead lê", () => {
    expect(
      renderCloudTemplate({ name: "vexo_aviso_lead", params: { nome: "Ana", telefone: "+55 11 9", resumo: "Cozinha" } })
    ).toContain("Cliente: Ana\nWhatsApp: +55 11 9\nResumo: Cozinha");
  });
  it("encode/decode e JSON inválido", () => {
    const m = { name: "vexo_lembrete_consulta" as const, params: { nome: "Ana" }, to: "55" };
    expect(decodeCloudTemplateMessage(encodeCloudTemplateMessage(m))).toEqual(m);
    expect(decodeCloudTemplateMessage("{")).toBeNull();
    expect(decodeCloudTemplateMessage(JSON.stringify({ name: "outro", params: {} }))).toBeNull();
  });
});

describe("datas (Brasília)", () => {
  const now = new Date("2026-09-04T12:00:00-03:00");
  it("hoje / amanhã / dia", () => {
    expect(formatReminderWhen(new Date("2026-09-04T18:00:00-03:00"), now)).toBe("hoje (04/09)");
    expect(formatReminderWhen(new Date("2026-09-05T09:00:00-03:00"), now)).toBe("amanhã (05/09)");
    expect(formatReminderWhen(new Date("2026-09-07T09:00:00-03:00"), now)).toBe("dia 07/09");
  });
  it("data e hora", () => {
    expect(formatAppointmentDateParts(new Date("2026-09-04T15:00:00-03:00"))).toEqual({ data: "sexta-feira, 04/09", hora: "15h" });
    expect(formatAppointmentDateParts(new Date("2026-09-04T09:30:00-03:00")).hora).toBe("9h30");
  });
});

describe("buildLeadAlertSummary ({{resumo}} do aviso ao vendedor)", () => {
  it("uma linha só: sem quebra de linha, tab ou espaços repetidos", () => {
    expect(buildLeadAlertSummary("Quer cozinha\n\tde   3 metros", [])).toBe("Quer cozinha de 3 metros");
  });
  it("sem motivo, usa as últimas 3 mensagens do lead", () => {
    const msgs = ["a", "b", "c", "d"].map((content) => ({ sender: "LEAD", content }));
    expect(buildLeadAlertSummary(null, [...msgs, { sender: "IA", content: "x" }])).toBe("b / c / d");
  });
  it("passou do limite: corta no fim", () => {
    const out = buildLeadAlertSummary("palavra ".repeat(100), []);
    expect(out.length).toBeLessThanOrEqual(LEAD_ALERT_SUMMARY_MAX);
    expect(out.startsWith("palavra palavra")).toBe(true);
    expect(out.endsWith("…")).toBe(true);
  });
});

describe("templateEdgeError", () => {
  it("recusa variável no começo ou no fim, mesmo com pontuação", () => {
    expect(templateEdgeError("Endereço: {{endereco}}.")).not.toBeNull();
    expect(templateEdgeError("{{nome}}, tudo bem?")).not.toBeNull();
  });
  it("aceita todos os modelos atuais", () => {
    for (const t of CLOUD_TEMPLATES) expect(templateEdgeError(t.body)).toBeNull();
  });
});
