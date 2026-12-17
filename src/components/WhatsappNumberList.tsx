"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { MAX_OWNER_WHATSAPP_NUMBERS } from "@/lib/whatsapp";

// Até 3 WhatsApps de quem recebe o aviso do orçamento (contas Loja) — usado
// em Automações (campos postados pelo `name`) e no briefing (onChange).
// Sempre mostra ao menos uma linha; remover a única linha só a esvazia.
export function WhatsappNumberList({
  name,
  initial,
  placeholder,
  inputClassName,
  format = (v) => v,
  onChange,
  addLabel = "Adicionar número",
  requireFirst = false,
}: {
  name?: string;
  initial: readonly string[];
  placeholder: string;
  inputClassName: string;
  format?: (value: string) => string;
  onChange?: (values: string[]) => void;
  addLabel?: string;
  requireFirst?: boolean;
}) {
  const [values, setValues] = useState<string[]>(initial.length ? initial.map(format) : [""]);

  function update(next: string[]) {
    const kept = next.length ? next : [""];
    setValues(kept);
    onChange?.(kept);
  }

  return (
    <div className="space-y-1.5">
      {values.map((value, i) => (
        <div key={i} className="flex items-center gap-1.5">
          <input
            type="tel"
            inputMode="tel"
            name={name}
            value={value}
            onChange={(e) => update(values.map((v, j) => (j === i ? format(e.target.value) : v)))}
            placeholder={placeholder}
            aria-label={`WhatsApp ${i + 1}`}
            required={requireFirst && i === 0}
            className={inputClassName}
          />
          {(values.length > 1 || value) && (
            <button
              type="button"
              onClick={() => update(values.filter((_, j) => j !== i))}
              aria-label={`Remover WhatsApp ${i + 1}`}
              className="shrink-0 rounded-control p-1 text-vexo-muted hover:text-vexo-error"
            >
              <X className="h-3.5 w-3.5" strokeWidth={2} />
            </button>
          )}
        </div>
      ))}
      {values.length < MAX_OWNER_WHATSAPP_NUMBERS && (
        <button
          type="button"
          onClick={() => update([...values, ""])}
          className="text-xs text-vexo-accent hover:underline"
        >
          + {addLabel}
        </button>
      )}
    </div>
  );
}
