import { AccountSwitcher } from "@/components/AccountSwitcher";

// Busca das contas do seletor — os layouts só fazem quando o papel pode trocar.
export const ACCOUNT_SWITCHER_QUERY = {
  orderBy: { name: "asc" as const },
  select: { id: true, name: true, active: true },
};

// Topo do CRM com a conta aberta. Equipe interna: seletor de contas.
// Revisor: só o nome da conta dele — nunca a lista de outras contas.
export function ClinicContextHeader({
  clinicId,
  clinicName,
  accounts,
}: {
  clinicId?: string;
  clinicName?: string;
  accounts: { id: string; name: string; active: boolean }[] | null;
}) {
  if (!accounts) {
    return <p className="truncate rounded-lg bg-vexo-surface2 px-2 py-1.5 text-xs font-medium">{clinicName}</p>;
  }
  return <AccountSwitcher accounts={accounts} currentId={clinicId} />;
}
