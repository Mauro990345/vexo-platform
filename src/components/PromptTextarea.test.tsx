import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PromptTextarea } from "./PromptTextarea";

describe("PromptTextarea", () => {
  it("numeração de linha (gutter) tem exatamente uma entrada por linha do defaultValue, 1 a N", () => {
    const markup = renderToStaticMarkup(
      <PromptTextarea id="aiSystemPrompt" name="aiSystemPrompt" defaultValue={"Linha 1\nLinha 2\nLinha 3"} placeholder="" />
    );
    // aria-hidden (gutter é só visual) com um <div> por linha — 1, 2 e 3,
    // sem nenhum número extra (ex: 4, que só apareceria se um "\n" sobrasse).
    expect(markup).toMatch(/aria-hidden="true"[^>]*>(?:(?!<\/div><textarea).)*<div>1<\/div><div>2<\/div><div>3<\/div>/);
    expect(markup).not.toContain("<div>4</div>");
  });

  it("o valor salvo/enviado pelo form (textarea) continua o texto puro — a numeração NUNCA entra nele", () => {
    const prompt = "PROMPT DE CONVERSA:\n\n# CONTEXTO";
    const markup = renderToStaticMarkup(
      <PromptTextarea id="aiSystemPrompt" name="aiSystemPrompt" defaultValue={prompt} placeholder="" />
    );
    // React renderiza o valor controlado de <textarea> como texto filho, não
    // atributo value — basta confirmar que o texto puro está lá, sem "1: "/"2:"
    // na frente dele, e que o name/id certos continuam no elemento real.
    expect(markup).toContain("PROMPT DE CONVERSA:");
    expect(markup).not.toContain("1: PROMPT DE CONVERSA:");
    expect(markup).toContain('name="aiSystemPrompt"');
    expect(markup).toContain('id="aiSystemPrompt"');
  });

  it("botão 'Copiar com números' está presente, próximo ao textarea", () => {
    const markup = renderToStaticMarkup(
      <PromptTextarea id="aiSystemPrompt" name="aiSystemPrompt" defaultValue="Oi" placeholder="" />
    );
    expect(markup).toContain("Copiar com números");
  });

  it("textarea NÃO tem classe de rolagem horizontal/sem-wrap — quebra linha automaticamente (pedido explícito)", () => {
    const markup = renderToStaticMarkup(
      <PromptTextarea id="aiSystemPrompt" name="aiSystemPrompt" defaultValue="Oi" placeholder="" />
    );
    const textareaTag = markup.match(/<textarea[^>]*>/)?.[0] ?? "";
    expect(textareaTag).not.toContain("overflow-x-auto");
    expect(textareaTag).not.toContain("whitespace-pre\"");
  });

  it("espelho de medição (whitespace-pre-wrap) existe invisível, uma linha por entrada, pra manter a numeração alinhada mesmo com linha quebrando", () => {
    const markup = renderToStaticMarkup(
      <PromptTextarea id="aiSystemPrompt" name="aiSystemPrompt" defaultValue={"Linha 1\nLinha 2"} placeholder="" />
    );
    expect(markup).toContain("whitespace-pre-wrap");
    expect(markup).toContain('<div aria-hidden="true" class="h-0 overflow-hidden">'); // espelho cortado: não estica a página
  });
});
