"use client";

import { forwardRef, type InputHTMLAttributes } from "react";

// Mesmo limite de src/lib/uploads.ts / next.config.js (sem importar uploads.ts, que usa o banco).
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

// <input type="file"> dos uploads do CRM: arquivo acima de 25MB é barrado
// já no navegador, com aviso no próprio campo — sem isso o envio estourava o
// limite do servidor e caía na tela genérica "Application error".
export const FileInput = forwardRef<HTMLInputElement, Omit<InputHTMLAttributes<HTMLInputElement>, "type">>(function FileInput({ onChange, ...props }, ref) {
  return (
    <input
      {...props}
      ref={ref}
      type="file"
      onChange={(e) => {
        const file = e.target.files?.[0];
        const tooBig = Boolean(file && file.size > MAX_UPLOAD_BYTES);
        e.target.setCustomValidity(
          tooBig ? `Arquivo de ${(file!.size / 1024 / 1024).toFixed(0)}MB — o limite é 25MB. Escolha um arquivo menor.` : ""
        );
        if (tooBig) e.target.reportValidity();
        onChange?.(e);
      }}
    />
  );
});
