"use client";

import { useEffect, useState } from "react";
import { createConnectionBundle, cancelConnectionBundle } from "@/app/crm/clinicas/actions";
import { copyText, generateAndCopyLink } from "@/lib/generate-and-copy-link";

// Igual a ConnectionLinkButton (mesmo padrão de clipboard-dentro-do-gesto-
// de-clique, mesmo toast, mesmo botão vira "Cancelar" com link pendente),
// só que gera o link COMBINADO (Instagram + Google Calendar numa página só
// — ver createConnectionBundle e /conectar/[token]/page.tsx) em vez de um
// link por canal. Pensado pro onboarding de cliente real que nunca acessa
// o CRM: um link só pra mandar, em vez de dois.
export function ConnectionBundleButton({
  clinicId,
  pendingToken,
  publicUrl,
  isStore = false,
}: {
  clinicId: string;
  pendingToken: string | null;
  // Base do endereço público (PUBLIC_APP_URL), pra mostrar o link pendente na tela.
  publicUrl: string;
  // Loja não usa Google Calendar — o link combinado só tem Instagram + WhatsApp.
  isStore?: boolean;
}) {
  const [token, setToken] = useState(pendingToken);
  const [pending, setPending] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => setToken(pendingToken), [pendingToken]);
  const url = `${publicUrl}/conectar/${token}`;

  function showToast(message: string) {
    setToast(message);
    setTimeout(() => setToast(null), 2800);
  }

  async function handleConnect() {
    setPending(true);
    const newTab = window.open("", "_blank");
    const { created, copied } = await generateAndCopyLink(() => createConnectionBundle(clinicId));
    if (created) {
      setToken(created.token);
      if (newTab) newTab.location.href = created.url;
      showToast(copied ? "Link copiado! Envie para o cliente." : "Link gerado. Use \"Copiar\" para enviar.");
    } else {
      newTab?.close();
      showToast("Falha ao gerar o link. Tente de novo.");
    }
    setPending(false);
  }

  async function handleCopy() {
    if (!token) return;
    showToast((await copyText(url)) ? "Link copiado!" : "Não deu pra copiar. Selecione o link e copie.");
  }

  async function handleCancel() {
    if (!token) return;
    setPending(true);
    try {
      await cancelConnectionBundle(clinicId, token);
      setToken(null);
    } catch {
      showToast("Falha ao cancelar o link. Tente de novo.");
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      {token ? (
        <div className="flex w-full items-center gap-2">
          <span className="min-w-0 flex-1 select-all truncate rounded-lg border border-vexo-border px-2.5 py-1.5 text-xs text-vexo-muted">
            {url}
          </span>
          <button
            type="button"
            onClick={handleCopy}
            className="shrink-0 rounded-lg border border-vexo-accent px-2.5 py-1.5 text-xs font-medium text-vexo-accent hover:bg-vexo-accent/10"
          >
            Copiar
          </button>
          <button
            type="button"
            onClick={handleCancel}
            disabled={pending}
            className="shrink-0 rounded-lg border border-vexo-error/40 px-2.5 py-1.5 text-xs font-medium text-vexo-error hover:bg-vexo-error/10 disabled:opacity-50"
          >
            Cancelar
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={handleConnect}
          disabled={pending}
          className="rounded-lg bg-vexo-accent px-2.5 py-1.5 text-xs font-medium text-vexo-accentFg hover:opacity-90 disabled:opacity-50"
        >
          {isStore ? "Gerar link combinado (Instagram + WhatsApp)" : "Gerar link combinado (Instagram + Google Calendar + WhatsApp)"}
        </button>
      )}

      {toast && (
        <div className="fixed bottom-4 right-4 z-50 rounded-lg border border-vexo-border bg-vexo-surface px-3 py-2 text-xs shadow-xl">
          {toast}
        </div>
      )}
    </>
  );
}
