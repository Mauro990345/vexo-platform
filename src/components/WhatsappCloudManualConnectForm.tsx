"use client";

import { useState } from "react";
import type { WhatsappCloudActionResult } from "@/app/crm/clinicas/actions";

// "Conexão manual (teste)" — discreta, só admin, pra conectar o número de
// teste da Meta sem passar pelo Embedded Signup (ver whatsapp-cloud.ts,
// connectWhatsappCloudAccountManually). Fácil de remover depois: um
// <details> isolado, sem mexer no botão "Conectar WhatsApp oficial".
//
// Chama a action direto (sem useFormState) — mesmo padrão do
// WhatsappEmbeddedSignupButton; useFormState não roda em SSR puro
// (page.layout.test.ts renderiza a tela sem um app router de verdade).

const INPUT_CLASS =
  "w-full rounded-control border border-vexo-border bg-vexo-bg px-1.5 py-1 text-card outline-none focus:border-vexo-accent";

export function WhatsappCloudManualConnectForm({
  action,
}: {
  action: (prev: WhatsappCloudActionResult | null, formData: FormData) => Promise<WhatsappCloudActionResult>;
}) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<WhatsappCloudActionResult | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    const outcome = await action(null, new FormData(e.currentTarget));
    setBusy(false);
    setResult(outcome);
  }

  return (
    <details className="w-full text-card">
      <summary className="cursor-pointer list-none text-caption text-vexo-muted hover:text-vexo-accent">Modo teste</summary>
      <form onSubmit={onSubmit} className="mt-1.5 space-y-1.5 rounded-control border border-vexo-border bg-vexo-bg p-1.5">
        <input name="wabaId" required placeholder="ID da conta do WhatsApp (WABA ID)" className={INPUT_CLASS} />
        <input name="phoneNumberId" required placeholder="ID do número (Phone Number ID)" className={INPUT_CLASS} />
        <input name="accessToken" type="password" required placeholder="Token de acesso" className={INPUT_CLASS} />
        <div className="flex items-center justify-between gap-2">
          <p className={`min-w-0 text-caption ${result?.ok === false ? "text-vexo-error" : "text-vexo-success"}`}>
            {result ? (result.ok ? result.message : result.error) : null}
          </p>
          <button
            type="submit"
            disabled={busy}
            className="rounded-control border border-vexo-accent px-1.5 py-1 text-card font-medium text-vexo-accent hover:bg-vexo-accent/10 disabled:opacity-50"
          >
            {busy ? "Conectando…" : "Conectar"}
          </button>
        </div>
      </form>
    </details>
  );
}
