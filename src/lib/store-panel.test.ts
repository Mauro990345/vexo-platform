import { describe, it, expect } from "vitest";
import { formatTimeAgo, transferInterest } from "./store-panel";

describe("transferInterest", () => {
  it("motivo escrito pela IA vira o interesse", () => {
    expect(transferInterest("Quer orçamento de cozinha planejada")).toBe("Quer orçamento de cozinha planejada");
  });
  it("frases fixas da transferência e vazio viram 'sem detalhe'", () => {
    expect(transferInterest("Lead qualificado — confirmou querer falar com o vendedor e informou o WhatsApp.")).toBe("sem detalhe");
    expect(transferInterest("Não especificado")).toBe("sem detalhe");
    expect(transferInterest(null)).toBe("sem detalhe");
    expect(transferInterest("  ")).toBe("sem detalhe");
  });
});

describe("formatTimeAgo", () => {
  const now = new Date("2026-12-18T12:00:00Z");
  const ago = (ms: number) => formatTimeAgo(new Date(now.getTime() - ms), now);
  it("minutos, horas e dias", () => {
    expect(ago(30_000)).toBe("agora");
    expect(ago(5 * 60_000)).toBe("há 5 min");
    expect(ago(3 * 3_600_000)).toBe("há 3 h");
    expect(ago(26 * 3_600_000)).toBe("há 1 dia");
    expect(ago(5 * 86_400_000)).toBe("há 5 dias");
  });
});
