"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/Button";
import { promptLines, buildNumberedPromptText } from "@/lib/prompt-line-numbers";

// Textarea do prompt de conversação com contador de caracteres ao vivo —
// só por isso é client component; quem lê o valor de verdade no submit
// continua sendo o form (Server Action) via o próprio name="aiSystemPrompt".
//
// Pedido explícito: o prompt fica longo e difícil de referenciar trecho por
// trecho ao discutir ajustes — ganhou numeração de linha (só visual, estilo
// editor de código) e um botão que copia o texto com os números na frente.
// A numeração NUNCA entra no valor salvo/enviado à IA: `value` (o que o
// form manda) continua sendo exatamente o texto puro digitado; os números
// existem só no gutter (um <div> separado, aria-hidden) e no texto que vai
// pro clipboard quando a pessoa clica em "Copiar com números" — dois
// lugares que leem `value`, nenhum que o modifica.
//
// Sem wrap de propósito (whiteSpace: "pre" + rolagem horizontal, nunca
// quebra de linha automática): cada "\n" do texto é exatamente UMA linha
// visual, senão uma linha longa que quebrasse em 2+ linhas na tela
// desalinharia a numeração (o gutter conta só por "\n", não por linha
// visual). Mesma fonte/tamanho/padding-top no gutter e no textarea (sem
// nenhum line-height escrito à mão) garante que as duas colunas nunca
// desalinhem — se algum dia divergirem, é porque alguém mudou uma classe
// só de um dos dois.
export function PromptTextarea({ id, name, defaultValue, placeholder }: {
  id: string;
  name: string;
  defaultValue: string;
  placeholder: string;
}) {
  const [value, setValue] = useState(defaultValue);
  const [copied, setCopied] = useState(false);
  const [gutterHeight, setGutterHeight] = useState<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const copiedTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const lines = promptLines(value);

  // O gutter (numeração) precisa da MESMA altura visível do textarea, nunca
  // da altura do seu próprio conteúdo (que pode ter dezenas de linhas) —
  // senão ele infla a altura da caixa inteira em vez de rolar por dentro.
  // O container usa items-start (NUNCA o padrão align-items: stretch) por
  // isso mesmo: com stretch, o gutter (conteúdo alto, auto) dita a altura
  // da LINHA inteira do flex e PUXA o textarea junto — inclusive pra
  // medição abaixo, que mediria um valor já inflado. Com items-start, o
  // textarea fica isolado, do tamanho que `rows` realmente pede, e é só
  // esse valor que a gente mede e aplica no gutter como altura explícita
  // (ResizeObserver, inclusive quando a pessoa arrasta a alça de
  // redimensionar — resize-y) — useLayoutEffect, não useEffect, pra medir
  // ANTES da primeira pintura e nunca piscar com a altura errada.
  useLayoutEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    // getBoundingClientRect (nunca entry.contentRect) nos dois lugares —
    // ResizeObserverEntry.contentRect mede a CAIXA DE CONTEÚDO (sem
    // padding), diferente de getBoundingClientRect (caixa do elemento
    // inteiro, como o textarea realmente ocupa); misturar as duas fazia o
    // gutter ficar sistematicamente mais baixo do que o textarea, pela
    // exata altura do padding vertical (py-2).
    const measure = () => setGutterHeight(ta.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(ta);
    return () => observer.disconnect();
  }, []);

  function syncGutterScroll(e: React.UIEvent<HTMLTextAreaElement>) {
    if (gutterRef.current) {
      gutterRef.current.scrollTop = e.currentTarget.scrollTop;
    }
  }

  async function handleCopyWithNumbers() {
    try {
      await navigator.clipboard.writeText(buildNumberedPromptText(value));
      setCopied(true);
      if (copiedTimeoutRef.current) clearTimeout(copiedTimeoutRef.current);
      copiedTimeoutRef.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard pode falhar (permissão negada, contexto não seguro) —
      // sem crash, só não mostra "Copiado!".
    }
  }

  return (
    <div>
      <div className="flex items-start overflow-hidden rounded-lg border-2 border-vexo-accent/40 bg-vexo-bg focus-within:border-vexo-accent">
        <div
          ref={gutterRef}
          aria-hidden="true"
          style={gutterHeight !== null ? { height: gutterHeight } : undefined}
          className="select-none overflow-hidden whitespace-pre bg-vexo-surface py-2 pl-2 pr-2 text-right font-mono text-card text-vexo-muted"
        >
          {lines.map((_, i) => (
            <div key={i}>{i + 1}</div>
          ))}
        </div>
        <textarea
          ref={textareaRef}
          id={id}
          name={name}
          rows={28}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onScroll={syncGutterScroll}
          placeholder={placeholder}
          spellCheck={false}
          className="min-w-0 flex-1 resize-y overflow-x-auto whitespace-pre bg-transparent px-3 py-2 font-mono text-card outline-none"
        />
      </div>
      <div className="mt-1 flex items-center justify-between gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={handleCopyWithNumbers}>
          {copied ? "Copiado!" : "Copiar com números"}
        </Button>
        <p className="text-right text-caption text-vexo-muted">{value.length.toLocaleString("pt-BR")} caracteres</p>
      </div>
    </div>
  );
}
