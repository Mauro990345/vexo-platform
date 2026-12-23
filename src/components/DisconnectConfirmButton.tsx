"use client";

import { useRef } from "react";

// Botão "Desconectar" com janelinha de confirmação. Fica dentro de um <form>:
// só o "Desconectar" da janelinha envia.
export function DisconnectConfirmButton({ question, className }: { question: string; className: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button type="button" className={className} onClick={() => dialog.current?.showModal()}>
        Desconectar
      </button>
      <dialog
        ref={dialog}
        aria-label={question}
        className="m-auto w-72 max-w-[90vw] rounded-block border border-vexo-border bg-vexo-surface p-block text-vexo-fg shadow-xl backdrop:bg-black/60"
      >
        <p className="text-meta font-semibold">{question}</p>
        <div className="mt-3 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => dialog.current?.close()}
            className="rounded-control border border-vexo-border px-2.5 py-1 text-meta font-medium text-vexo-muted hover:text-vexo-fg"
          >
            Cancelar
          </button>
          <button type="submit" onClick={() => dialog.current?.close()} className={className}>
            Desconectar
          </button>
        </div>
      </dialog>
    </>
  );
}
