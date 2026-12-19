"use client";

import { useEffect, useState } from "react";
import { createConnectionLink, cancelConnectionLink, type ConnectionLinkChannel } from "@/app/crm/clinicas/actions";
import { copyText, generateAndCopyLink } from "@/lib/generate-and-copy-link";

// Substitui o botão "Conectar" padrão nos cards de Google Calendar e
// Instagram (WhatsApp fica de fora — já tem fluxo de QR code próprio, ver
// conexoes/page.tsx) — em vez de abrir o OAuth direto pra mim, gera o link
// público de auto-conexão daquele canal, copia pra área de transferência e
// abre numa aba nova, tudo de uma vez, sem expandir o card. Enquanto o
// link estiver pendente (não usado, não expirado), o botão vira "Cancelar"
// na mesma posição.
export function ConnectionLinkButton({
  clinicId,
  channel,
  pendingToken,
  publicUrl,
}: {
  clinicId: string;
  channel: ConnectionLinkChannel;
  pendingToken: string | null;
  // Base do endereço público (PUBLIC_APP_URL), pro "Copiar" do link pendente.
  publicUrl: string;
}) {
  const [token, setToken] = useState(pendingToken);
  const [pending, setPending] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // Resincroniza se a página revalidar por fora (ex: RefreshOnFocus depois
  // de o cliente conectar, ou o link expirar naturalmente).
  useEffect(() => setToken(pendingToken), [pendingToken]);

  function showToast(message: string, ms = 2800) {
    setToast(message);
    setTimeout(() => setToast(null), ms);
  }

  async function handleConnect() {
    setPending(true);

    // window.open PRECISA ser chamado sincronamente dentro do gesto de
    // clique, senão o navegador bloqueia como pop-up (mesma regra do
    // clipboard abaixo) — por isso abre em branco JÁ aqui, antes de
    // qualquer await, e só preenche o endereço quando o link terminar de
    // ser gerado no servidor.
    const newTab = window.open("", "_blank");
    const { created, copied } = await generateAndCopyLink(() => createConnectionLink(clinicId, channel));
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
    const url = `${publicUrl}/conectar/${token}`;
    // Sem onde mostrar o link no card estreito: se a cópia falhar, o aviso traz o endereço.
    if (await copyText(url)) showToast("Link copiado!");
    else showToast(url, 15000);
  }

  async function handleCancel() {
    if (!token) return;
    setPending(true);
    try {
      await cancelConnectionLink(clinicId, token);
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
        <div className="flex shrink-0 gap-1">
          <button
            type="button"
            onClick={handleCopy}
            className="rounded-control border border-vexo-accent px-1.5 py-1 text-card font-medium text-vexo-accent hover:bg-vexo-accent/10"
          >
            Copiar
          </button>
          <button
            type="button"
            onClick={handleCancel}
            disabled={pending}
            className="rounded-control border border-vexo-error/40 px-1.5 py-1 text-card font-medium text-vexo-error hover:bg-vexo-error/10 disabled:opacity-50"
          >
            Cancelar
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={handleConnect}
          disabled={pending}
          className="shrink-0 rounded-control border border-vexo-accent px-1.5 py-1 text-card font-medium text-vexo-accent hover:bg-vexo-accent/10 disabled:opacity-50"
        >
          Conectar
        </button>
      )}

      {toast && (
        <div className="fixed bottom-4 right-4 z-50 max-w-xs select-all break-all rounded-lg border border-vexo-border bg-vexo-surface px-3 py-2 text-xs shadow-xl">
          {toast}
        </div>
      )}
    </>
  );
}
