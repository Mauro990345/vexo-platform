"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { ChevronsUpDown } from "lucide-react";
import { switchAccountHref } from "@/lib/account-switch";

type AccountOption = { id: string; name: string; active: boolean };

const SEARCH_FROM = 6; // busca só com mais de 5 contas

// Seletor de conta no topo do CRM (sidebar no computador, cabeçalho no
// celular) — só para a equipe interna (ver ClinicContextHeader). Mostra a
// conta aberta; ao tocar, lista as contas e leva direto para a escolhida.
export function AccountSwitcher({ accounts, currentId }: { accounts: AccountOption[]; currentId?: string }) {
  const pathname = usePathname() ?? "";
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const current = accounts.find((a) => a.id === currentId);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? accounts.filter((a) => a.name.toLowerCase().includes(q)) : accounts;
  }, [accounts, query]);

  return (
    <div ref={rootRef} className="relative min-w-0">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          setQuery("");
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="flex w-full min-w-0 items-center gap-1.5 rounded-lg bg-vexo-surface2 px-2 py-1.5 text-left hover:bg-vexo-petrol"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-card leading-none text-vexo-muted">Conta</span>
          <span className="mt-0.5 block truncate text-xs font-medium">{current?.name ?? "Escolher conta"}</span>
        </span>
        <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-vexo-muted" strokeWidth={2} />
      </button>

      {open && (
        <div className="absolute left-0 z-50 mt-1 w-64 max-w-[calc(100vw-2rem)] overflow-hidden rounded-lg border border-vexo-border bg-vexo-surface shadow-xl">
          {accounts.length >= SEARCH_FROM && (
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar conta..."
              aria-label="Buscar conta"
              className="w-full border-b border-vexo-border bg-vexo-bg px-2.5 py-1.5 text-xs outline-none"
            />
          )}
          <ul role="listbox" className="max-h-72 overflow-y-auto py-1">
            {filtered.map((a) => (
              <li key={a.id}>
                <Link
                  href={switchAccountHref(pathname, a.id)}
                  onClick={() => setOpen(false)}
                  role="option"
                  aria-selected={a.id === currentId}
                  className={`flex items-center gap-2 px-2.5 py-1.5 text-xs hover:bg-vexo-surface2 ${
                    a.id === currentId ? "font-medium text-vexo-accent" : "text-vexo-fg"
                  }`}
                >
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${a.active ? "bg-vexo-success" : "bg-vexo-muted"}`} />
                  <span className="truncate">{a.name}</span>
                </Link>
              </li>
            ))}
            {filtered.length === 0 && <li className="px-2.5 py-2 text-xs text-vexo-muted">Nenhuma conta encontrada.</li>}
          </ul>
          <Link
            href="/crm"
            onClick={() => setOpen(false)}
            className="block border-t border-vexo-border px-2.5 py-1.5 text-xs text-vexo-muted hover:bg-vexo-surface2 hover:text-vexo-fg"
          >
            Todas as contas
          </Link>
        </div>
      )}
    </div>
  );
}
