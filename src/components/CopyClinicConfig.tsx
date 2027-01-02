"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { copyClinicConfigAction } from "@/app/crm/clinicas/actions";

const PARTS = [
  ["copyBriefing", "Briefing"],
  ["copyAgent", "Agente de IA"],
  ["copyAutomations", "Automações"],
] as const;

export function CopyPartsCheckboxes({ defaultChecked = false }: { defaultChecked?: boolean }) {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      {PARTS.map(([name, label]) => (
        <label key={name} className="flex items-center gap-1.5 text-meta">
          <input type="checkbox" name={name} defaultChecked={defaultChecked} className="rounded border-vexo-border accent-vexo-accent" />
          {label}
        </label>
      ))}
    </div>
  );
}

// Botão "Copiar" da linha em Contas: a conta da linha é a que RECEBE.
export function CopyClinicConfigButton({
  clinic,
  sources,
  className,
}: {
  clinic: { id: string; name: string };
  sources: { id: string; name: string }[];
  className: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [isPending, startTransition] = useTransition();

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    if (!PARTS.some(([name]) => formData.get(name))) return setError("Marque o que copiar.");
    setError(null);
    startTransition(async () => {
      try {
        await copyClinicConfigAction(clinic.id, formData);
        setDone(true);
      } catch {
        setError("Não foi possível copiar.");
      }
    });
  }

  function open() {
    setError(null);
    setDone(false);
    setIsOpen(true);
  }

  // O quadro só existe enquanto aberto (um por linha, com a lista de contas dentro).
  useEffect(() => {
    if (isOpen) dialog.current?.showModal();
  }, [isOpen]);

  const cancelClass =
    "rounded-control border border-vexo-border px-2.5 py-1 text-meta font-medium text-vexo-muted hover:text-vexo-fg";

  return (
    <>
      <button type="button" className={className} onClick={open}>
        Copiar
      </button>
      {isOpen && (
        <dialog
          ref={dialog}
          onClose={() => setIsOpen(false)}
          aria-label={`Copiar para ${clinic.name}`}
          className="m-auto w-80 max-w-[90vw] rounded-block border border-vexo-border bg-vexo-surface p-block text-vexo-fg shadow-xl backdrop:bg-black/60"
        >
          {done ? (
            <div className="space-y-3">
              <p role="status" className="text-meta font-semibold">
                Configuração copiada para {clinic.name}.
              </p>
              <div className="flex justify-end">
                <button type="button" onClick={() => dialog.current?.close()} className={cancelClass}>
                  Fechar
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-3">
              <p className="text-meta font-semibold">Copiar para {clinic.name}</p>
              <select
                name="copyFromClinicId"
                required
                defaultValue=""
                aria-label="Conta de origem"
                className="w-full rounded-lg border border-vexo-border bg-vexo-bg px-2.5 py-1.5 text-meta outline-none focus:border-vexo-accent"
              >
                <option value="" disabled>
                  Copiar de qual conta?
                </option>
                {sources.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <CopyPartsCheckboxes />
              <p className="text-meta text-vexo-muted">O que estiver nas partes marcadas será substituído.</p>
              {error && <p className="text-meta text-vexo-error">{error}</p>}
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => dialog.current?.close()} className={cancelClass}>
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isPending}
                  className="rounded-control bg-vexo-accent px-2.5 py-1 text-meta font-medium text-vexo-accentFg hover:opacity-90 disabled:opacity-50"
                >
                  {isPending ? "Copiando…" : "Copiar"}
                </button>
              </div>
            </form>
          )}
        </dialog>
      )}
    </>
  );
}
