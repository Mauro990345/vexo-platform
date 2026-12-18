"use client";

import { useState } from "react";
import type { WhatsappCloudActionResult } from "@/app/crm/clinicas/actions";

// "Enviar modelos para aprovação" (tela WhatsApp oficial) — cria na conta de
// WhatsApp da cliente os modelos que ainda faltam e mostra o resultado.
export function WhatsappCloudTemplatesButton({ action }: { action: () => Promise<WhatsappCloudActionResult> }) {
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<WhatsappCloudActionResult | null>(null);

  async function onClick() {
    if (!window.confirm("Enviar os modelos que faltam para a Meta aprovar nesta conta?")) return;
    setBusy(true);
    setState(null);
    setState(await action());
    setBusy(false);
  }

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <button
        type="button"
        onClick={onClick}
        disabled={busy}
        className="shrink-0 rounded-control border border-vexo-accent px-1.5 py-0.5 text-meta font-medium text-vexo-accent hover:bg-vexo-accent/10 disabled:opacity-50"
      >
        {busy ? "Enviando…" : "Enviar modelos para aprovação"}
      </button>
      {state && (
        <span className={`min-w-0 text-meta ${state.ok ? "text-vexo-success" : "text-vexo-error"}`}>
          {state.ok ? state.message : state.error}
        </span>
      )}
    </div>
  );
}
