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
// Pedido explícito (correção): o textarea agora QUEBRA linha automaticamente
// (word-wrap) em vez de rolar pros lados — mas uma linha "lógica" (entre
// dois "\n") que vira 2+ linhas VISUAIS continua contando como UM número só,
// alinhado ao topo do bloco dela. Isso é o que o espelho invisível
// (mirrorRef) resolve: como o <textarea> nunca expõe "quantas linhas
// visuais isto virou" por API nenhuma, um <div> com a MESMA fonte/largura/
// quebra de linha (fora da tela, nunca visível) renderiza o texto LINHA A
// LINHA e cada <div> dele é medido de verdade (getBoundingClientRect) — essa
// altura real (1 linha ou várias, dependendo de ter quebrado) é aplicada
// como altura explícita no número correspondente do gutter. Sem isso, o
// gutter (uma entrada por "\n", altura fixa) desalinharia a cada linha que
// quebrasse visualmente.
export function PromptTextarea({ id, name, defaultValue, placeholder }: {
  id: string;
  name: string;
  defaultValue: string;
  placeholder: string;
}) {
  const [value, setValue] = useState(defaultValue);
  const [copied, setCopied] = useState(false);
  const [gutterHeight, setGutterHeight] = useState<number | null>(null);
  const [mirrorWidth, setMirrorWidth] = useState<number | null>(null);
  const [lineHeights, setLineHeights] = useState<number[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const mirrorRef = useRef<HTMLDivElement>(null);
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
  //
  // O MESMO ResizeObserver também captura a LARGURA (contentRect.width —
  // aqui sim é a caixa certa pra isso: a largura disponível pro texto
  // quebrar dentro, sem padding, exatamente o que o espelho precisa pra
  // quebrar do mesmo jeito que o textarea de verdade) — toda vez que o
  // container muda de largura (responsivo, redimensionar a janela), o
  // espelho é re-medido com a largura nova, senão a quebra de linha dele
  // dessincronizaria da quebra real do textarea.
  useLayoutEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    const measure = (entry?: ResizeObserverEntry) => {
      setGutterHeight(ta.getBoundingClientRect().height);
      setMirrorWidth(entry ? entry.contentRect.width : ta.clientWidth);
    };
    measure();
    const observer = new ResizeObserver((entries) => measure(entries[0]));
    observer.observe(ta);
    return () => observer.disconnect();
  }, []);

  // Depois que o espelho (abaixo, fora da tela) renderiza com o texto E a
  // largura atuais, mede a altura real de CADA linha — 1x a altura normal
  // pra uma linha que coube inteira, 2x+ pra uma que quebrou. Só roda depois
  // que mirrorWidth já foi medido (nunca antes, senão mediria quebrando na
  // largura errada, do primeiro render).
  useLayoutEffect(() => {
    if (mirrorWidth === null || !mirrorRef.current) return;
    const heights = Array.from(mirrorRef.current.children).map((child) => child.getBoundingClientRect().height);
    setLineHeights(heights);
  }, [value, mirrorWidth]);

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
    // relative de propósito: âncora local pro espelho (position: absolute,
    // mais abaixo) — sem isso ele se posicionaria contra o ancestral
    // posicionado mais próximo na página inteira (pode nem ser este
    // componente), arriscando alargar a rolagem horizontal da PÁGINA por
    // causa de um elemento que não deveria aparecer em lugar nenhum.
    <div className="relative">
      <div className="flex items-start overflow-hidden rounded-lg border-2 border-vexo-accent/40 bg-vexo-bg focus-within:border-vexo-accent">
        <div
          ref={gutterRef}
          aria-hidden="true"
          style={gutterHeight !== null ? { height: gutterHeight } : undefined}
          className="select-none overflow-hidden bg-vexo-surface py-2 pl-2 pr-2 text-right font-mono text-card leading-normal text-vexo-muted"
        >
          {lines.map((_, i) => (
            <div key={i} style={lineHeights[i] !== undefined ? { height: lineHeights[i] } : undefined}>
              {i + 1}
            </div>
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
          className="min-w-0 flex-1 resize-y bg-transparent px-3 py-2 font-mono text-card leading-normal outline-none"
        />
      </div>
      {/* Espelho de medição — nunca visível (fora da tela, aria-hidden),
          existe só pra medir a altura real de cada linha depois de quebrar.
          Mesma fonte/tamanho/padding horizontal/quebra de linha do
          textarea, largura igual à área de texto disponível (mirrorWidth,
          medida acima) — sem isso a quebra do espelho não bateria com a
          quebra de verdade. " " no lugar de linha vazia porque uma
          <div> vazia colapsa pra altura 0, o que descolaria o número dela. */}
      <div
        ref={mirrorRef}
        aria-hidden="true"
        className="pointer-events-none absolute left-[-9999px] top-0 whitespace-pre-wrap break-words font-mono text-card leading-normal"
        style={{ width: mirrorWidth ?? undefined }}
      >
        {lines.map((line, i) => (
          <div key={i}>{line.length > 0 ? line : " "}</div>
        ))}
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
