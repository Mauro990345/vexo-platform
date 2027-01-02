"use client";

import { useRef, useState, useTransition } from "react";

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

export function CopyClinicConfigButton({
  clinics,
  action,
}: {
  clinics: { id: string; name: string }[];
  action: (formData: FormData) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    if (!PARTS.some(([name]) => formData.get(name))) return setError("Marque o que copiar.");
    setError(null);
    startTransition(async () => {
      try {
        await action(formData);
        // Recarrega: os formulários da tela guardam os valores antigos e salvar desfaria a cópia.
        window.location.reload();
      } catch {
        setError("Não foi possível copiar.");
      }
    });
  }

  return (
    <>
      <button
        type="button"
        onClick={() => dialog.current?.showModal()}
        className="shrink-0 rounded-control border border-vexo-border px-2.5 py-1 text-meta font-medium text-vexo-muted hover:text-vexo-fg"
      >
        Copiar de outra conta
      </button>
      <dialog
        ref={dialog}
        aria-label="Copiar de outra conta"
        className="m-auto w-80 max-w-[90vw] rounded-block border border-vexo-border bg-vexo-surface p-block text-vexo-fg shadow-xl backdrop:bg-black/60"
      >
        <form onSubmit={submit} className="space-y-3">
          <p className="text-meta font-semibold">Copiar de outra conta</p>
          <select
            name="copyFromClinicId"
            required
            defaultValue=""
            aria-label="Conta de origem"
            className="w-full rounded-lg border border-vexo-border bg-vexo-bg px-2.5 py-1.5 text-meta outline-none focus:border-vexo-accent"
          >
            <option value="" disabled>
              Conta de origem
            </option>
            {clinics.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <CopyPartsCheckboxes />
          <p className="text-meta text-vexo-muted">O que estiver nas partes marcadas será substituído.</p>
          {error && <p className="text-meta text-vexo-error">{error}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => dialog.current?.close()}
              className="rounded-control border border-vexo-border px-2.5 py-1 text-meta font-medium text-vexo-muted hover:text-vexo-fg"
            >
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
      </dialog>
    </>
  );
}
