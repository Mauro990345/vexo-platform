"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { AccountType } from "@prisma/client";
import { Button } from "@/components/Button";
import { BriefingForm, type InitialBriefing } from "@/components/BriefingForm";

// Quadro "Respostas" da aba Briefing (admin): mostra as respostas (children,
// montadas no servidor) e, em "Editar", o mesmo formulário do cliente em
// versão compacta. Depois de salvar, recarrega os dados e mostra "Salvo".
export function BriefingAnswersEditor({
  clinicId,
  accountType,
  initial,
  currentAddress,
  currentWhatsapps,
  children,
}: {
  clinicId: string;
  accountType: AccountType;
  initial: NonNullable<InitialBriefing>;
  currentAddress: string | null;
  currentWhatsapps: string[];
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);

  return (
    <>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Respostas</h2>
        <div className="flex items-center gap-2">
          {saved && !editing && <span className="text-caption text-vexo-success">Salvo ✓</span>}
          {!editing && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setSaved(false);
                setEditing(true);
              }}
            >
              Editar
            </Button>
          )}
        </div>
      </div>
      {editing ? (
        <BriefingForm
          accountType={accountType}
          initial={initial}
          admin={{
            clinicId,
            currentAddress,
            currentWhatsapps,
            onCancel: () => setEditing(false),
            onSaved: () => {
              setEditing(false);
              setSaved(true);
              router.refresh();
            },
          }}
        />
      ) : (
        children
      )}
    </>
  );
}
