"use client";

import { useState, type ReactNode } from "react";

// Ícone "?" com a explicação longa de um campo: abre ao passar o mouse
// (computador) ou ao tocar (celular — hover não existe lá). O balão abre ACIMA
// da linha (abaixo, o da última linha ficava atrás do rodapé fixo do "Salvar") e se
// posiciona contra o ancestral `relative` mais próximo (a linha do campo),
// ocupando a largura dela: nunca estoura a tela. Fechado é `hidden`, não
// `invisible`, pra não contar na largura da página.
export function HelpTip({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="group" onMouseLeave={() => setOpen(false)}>
      <button
        type="button"
        aria-label={`Ajuda: ${label}`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-vexo-border text-caption leading-none text-vexo-muted hover:border-vexo-accent hover:text-vexo-accent"
      >
        ?
      </button>
      <span
        role="tooltip"
        className={`${open ? "block" : "hidden"} absolute bottom-full left-0 right-0 z-20 mb-1 rounded-control border border-vexo-border bg-vexo-surface px-control-x py-control-y text-card whitespace-normal font-normal normal-case tracking-normal text-vexo-fg shadow-card group-hover:block`}
      >
        {children}
      </span>
    </span>
  );
}
