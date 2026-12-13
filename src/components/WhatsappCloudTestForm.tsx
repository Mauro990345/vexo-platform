"use client";

import { useState } from "react";
import { useFormState, useFormStatus } from "react-dom";
import type { WhatsappCloudActionResult } from "@/app/crm/clinicas/actions";

// Envio de teste pela API oficial (tela WhatsApp oficial). Dois tipos:
// - Texto livre: só funciona dentro de 24h desde a última mensagem que o
//   contato mandou pro número (regra da Meta).
// - Modelo (template) aprovado: funciona a qualquer momento.

const INPUT_CLASS =
  "w-full rounded-control border border-vexo-border bg-vexo-bg px-control-x py-control-y text-xs outline-none focus:border-vexo-accent";

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="rounded-control bg-vexo-accent px-control-x py-control-y text-xs font-medium text-vexo-accentFg shadow-button hover:opacity-90 disabled:opacity-50"
    >
      {pending ? "Enviando…" : "Enviar"}
    </button>
  );
}

export function WhatsappCloudTestForm({
  action,
  defaultTo,
}: {
  action: (prev: WhatsappCloudActionResult | null, formData: FormData) => Promise<WhatsappCloudActionResult>;
  defaultTo?: string;
}) {
  const [state, formAction] = useFormState(action, null);
  const [kind, setKind] = useState<"text" | "template">("text");

  return (
    <form action={formAction} className="space-y-2">
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <div>
          <label className="mb-1 block text-card text-vexo-muted" htmlFor="wa-cloud-to">
            Número de destino (com DDD)
          </label>
          <input id="wa-cloud-to" name="to" required defaultValue={defaultTo} placeholder="(11) 98765-4321" className={INPUT_CLASS} />
        </div>
        <div>
          <label className="mb-1 block text-card text-vexo-muted" htmlFor="wa-cloud-kind">
            Tipo
          </label>
          <select
            id="wa-cloud-kind"
            name="kind"
            value={kind}
            onChange={(e) => setKind(e.target.value === "template" ? "template" : "text")}
            className={INPUT_CLASS}
          >
            <option value="text">Texto</option>
            <option value="template">Modelo</option>
          </select>
        </div>
      </div>

      {kind === "text" ? (
        <div>
          <label className="mb-1 block text-card text-vexo-muted" htmlFor="wa-cloud-text">
            Mensagem
          </label>
          <textarea id="wa-cloud-text" name="text" rows={2} required className={INPUT_CLASS} />
          <p className="mt-1 text-caption text-vexo-muted">
            Texto livre só chega se o contato mandou mensagem pra este número nas últimas 24h.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-[1fr_6rem] gap-2">
          <div>
            <label className="mb-1 block text-card text-vexo-muted" htmlFor="wa-cloud-template">
              Nome do modelo aprovado
            </label>
            <input id="wa-cloud-template" name="templateName" required placeholder="ex.: hello_world" className={INPUT_CLASS} />
          </div>
          <div>
            <label className="mb-1 block text-card text-vexo-muted" htmlFor="wa-cloud-lang">
              Idioma
            </label>
            <input id="wa-cloud-lang" name="languageCode" defaultValue="pt_BR" className={INPUT_CLASS} />
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <p className={`min-w-0 text-card ${state?.ok === false ? "text-vexo-error" : "text-vexo-success"}`}>
          {state ? (state.ok ? state.message : state.error) : null}
        </p>
        <SubmitButton />
      </div>
    </form>
  );
}
