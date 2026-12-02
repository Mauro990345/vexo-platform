import { describe, it, expect } from "vitest";
import { promptLines, buildNumberedPromptText } from "./prompt-line-numbers";

describe("promptLines", () => {
  it("divide por \\n, uma entrada por linha", () => {
    expect(promptLines("a\nb\nc")).toEqual(["a", "b", "c"]);
  });

  it("texto vazio: uma única linha vazia (nunca lista vazia)", () => {
    expect(promptLines("")).toEqual([""]);
  });
});

describe("buildNumberedPromptText", () => {
  it("formato pedido: 'N: conteúdo', linha vazia vira só 'N:' (sem espaço sobrando)", () => {
    const prompt = "PROMPT DE CONVERSA:\n\n# CONTEXTO\nVocê é a atendente virtual da Aura Clinic.";
    expect(buildNumberedPromptText(prompt)).toBe(
      "1: PROMPT DE CONVERSA:\n2:\n3: # CONTEXTO\n4: Você é a atendente virtual da Aura Clinic."
    );
  });

  it("texto de uma linha só: '1: <texto>'", () => {
    expect(buildNumberedPromptText("Oi")).toBe("1: Oi");
  });

  it("texto vazio: '1:' sozinho", () => {
    expect(buildNumberedPromptText("")).toBe("1:");
  });

  it("nunca modifica o texto original — só prefixa, cada linha de volta exatamente como veio", () => {
    const prompt = "Linha A\nLinha B\nLinha C";
    const numbered = buildNumberedPromptText(prompt);
    expect(numbered.split("\n").map((l) => l.replace(/^\d+:\s?/, ""))).toEqual(["Linha A", "Linha B", "Linha C"]);
  });
});
