"use client";

import { useState } from "react";
import { LeadAvatar } from "@/components/LeadAvatar";
import { Button } from "@/components/Button";

export type StoreTransferredItem = {
  conversationId: string;
  primary: string;
  handle: string | null;
  profilePictureUrl: string | null;
  interest: string;
  timeAgo: string;
  // CRM: /crm/conversas/[id]; painel do cliente (sem tela de conversa):
  // perfil do Instagram; null quando não há nenhum dos dois.
  href: string | null;
  external: boolean;
};

const PAGE_SIZE = 20;

// Coluna "Transferidos" do painel das contas LOJA — no lugar de
// "Agendamentos" (ver ClientPanelView.tsx): leads que a IA passou pro
// vendedor, do mais recente pro mais antigo, 20 por vez.
export function StoreTransferredList({ items }: { items: StoreTransferredItem[] }) {
  const [visible, setVisible] = useState(PAGE_SIZE);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <span className="h-2 w-2 shrink-0 rounded-full bg-vexo-accent" />
        <h2 className="text-sm font-semibold">Transferidos · {items.length}</h2>
      </div>

      {items.length === 0 ? (
        <p className="text-caption text-vexo-muted">Nenhum lead transferido ainda</p>
      ) : (
        <div className="space-y-2">
          {items.slice(0, visible).map((item) => {
            const Wrapper = item.href ? "a" : "div";
            return (
              <Wrapper
                key={item.conversationId}
                {...(item.href ? { href: item.href, ...(item.external ? { target: "_blank", rel: "noreferrer" } : {}) } : {})}
                className={`flex items-center gap-2.5 rounded-control border border-vexo-border bg-vexo-surface p-block ${item.href ? "hover:border-vexo-accent" : ""}`}
              >
                <LeadAvatar profilePictureUrl={item.profilePictureUrl} name={item.primary} size="appointment" />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-baseline gap-x-1.5">
                    <p className="max-w-full truncate text-sm font-medium">{item.primary}</p>
                    {item.handle && <span className="truncate text-card text-vexo-muted">@{item.handle}</span>}
                  </div>
                  <p className="truncate text-card text-vexo-muted">{item.interest}</p>
                </div>
                <span className="shrink-0 text-card text-vexo-muted">{item.timeAgo}</span>
              </Wrapper>
            );
          })}
        </div>
      )}

      {items.length > visible && (
        <Button type="button" variant="ghost" size="sm" onClick={() => setVisible((v) => v + PAGE_SIZE)}>
          Ver mais
        </Button>
      )}
    </div>
  );
}
