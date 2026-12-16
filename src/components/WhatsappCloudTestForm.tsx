"use client";

import { useState } from "react";
import type { WhatsappCloudActionResult } from "@/app/crm/clinicas/actions";

// Envio de teste pela API oficial (tela WhatsApp oficial). Dois tipos:
// - Texto livre: só funciona dentro de 24h desde a última mensagem que o
//   contato mandou pro número (regra da Meta).
// - Modelo (template) aprovado: funciona a qualquer momento.
//
// Chama a action direto (sem useFormState) — mesmo padrão do
// WhatsappEmbeddedSignupButton/WhatsappCloudManualConnectForm; useFormState
// não roda em SSR puro (page.layout.test.ts renderiza a tela sem um app
// router de verdade).

// Sem w-full aqui de propósito: a linha "to + tipo + Enviar" usa flex-1/w-20
// pra dividir o espaço — w-full brigaria com isso pela mesma propriedade
// (mesma especificidade, quem ganha vira a ordem do CSS gerado, não a
// ordem das classes no elemento). Quem precisa de 100% da coluna (textarea,
// campos do modelo) usa `${INPUT_CLASS} w-full` explicitamente.
const INPUT_CLASS = "rounded-control border border-vexo-border bg-vexo-bg px-control-x py-control-y text-meta outline-none focus:border-vexo-accent";

export function WhatsappCloudTestForm({
  action,
  defaultTo,
}: {
  action: (prev: WhatsappCloudActionResult | null, formData: FormData) => Promise<WhatsappCloudActionResult>;
  defaultTo?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<WhatsappCloudActionResult | null>(null);
  const [kind, setKind] = useState<"text" | "template">("text");

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setState(null);
    const outcome = await action(null, new FormData(e.currentTarget));
    setBusy(false);
    setState(outcome);
  }

  return (
    <form onSubmit={onSubmit} className="space-y-1">
      <div className="flex items-center gap-1.5">
        <input
          aria-label="Número de destino (com DDD)"
          name="to"
          required
          defaultValue={defaultTo}
          placeholder="(11) 98765-4321"
          className={`${INPUT_CLASS} min-w-0 flex-1 py-1`}
        />
        <select
          aria-label="Tipo"
          name="kind"
          value={kind}
          onChange={(e) => setKind(e.target.value === "template" ? "template" : "text")}
          className={`${INPUT_CLASS} w-20 shrink-0 px-1 py-1`}
        >
          <option value="text">Texto</option>
          <option value="template">Modelo</option>
        </select>
        <button
          type="submit"
          disabled={busy}
          className="shrink-0 rounded-control bg-vexo-accent px-control-x py-1 text-meta font-medium text-vexo-accentFg shadow-button hover:opacity-90 disabled:opacity-50"
        >
          {busy ? "Enviando…" : "Enviar"}
        </button>
      </div>

      {kind === "text" ? (
        <textarea
          aria-label="Mensagem"
          name="text"
          rows={2}
          required
          placeholder="Mensagem"
          className={`${INPUT_CLASS} w-full py-1 leading-snug`}
        />
      ) : (
        <div className="grid grid-cols-[1fr_6rem] gap-1.5">
          <input
            aria-label="Nome do modelo aprovado"
            name="templateName"
            required
            placeholder="Modelo (ex.: hello_world)"
            className={`${INPUT_CLASS} w-full py-1`}
          />
          <input aria-label="Idioma" name="languageCode" defaultValue="pt_BR" className={`${INPUT_CLASS} w-full py-1`} />
        </div>
      )}

      <p className={`truncate text-meta ${state?.ok === false ? "text-vexo-error" : state?.ok ? "text-vexo-success" : "text-vexo-muted"}`}>
        {state
          ? state.ok
            ? state.message
            : state.error
          : kind === "text"
            ? "Texto livre só chega se o contato mandou mensagem pra este número nas últimas 24h."
            : "Modelo aprovado funciona a qualquer momento."}
      </p>
    </form>
  );
}
