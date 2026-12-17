import { Building2, Send } from "lucide-react";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { AppShell } from "@/components/AppShell";
import { ACCOUNT_SWITCHER_QUERY, ClinicContextHeader } from "@/components/ClinicContextHeader";
import { prisma } from "@/lib/prisma";
import { isInternal } from "@/lib/session";

// Sidebar global do CRM. "Contas" é só o seletor/busca de clínica. "Painel"
// e "Follow-up" (rotas /crm/painel e /crm/follow-up, que continuam
// existindo normalmente) saíram daqui pra não ficar duplicado: já aparecem
// na sidebar de dentro de cada clínica (ver buildClinicNavGroups em
// @/components/clinic-nav), que é de onde passaram a ser acessados.
// "Abordagem" (Fila de abordagem, ver DESIGN.md) é cross-clínica igual
// "Contas" — por isso fica aqui, não dentro de uma clínica específica.
// Sessão já garantida pelo layout pai (crm/layout.tsx); aqui só precisamos
// dos dados pra exibir.
//
// O item "Status" (com badge de falhas de TODAS as clínicas) existiu aqui
// entre as PRs #258 e #261 e foi removido de novo, definitivo: com o
// "Status" por clínica de volta na sidebar de cada uma (buildClinicNavGroups,
// clinic-nav.tsx, com seu próprio badge filtrado só pra ela), ter os dois
// ao mesmo tempo é redundante — só um lugar pra isso, dentro da clínica,
// nunca dois. /crm/dispatch-status (a visão de TODAS as clínicas) continua
// existindo e funcionando, só sem link nenhum no menu — quem precisar
// dela agora abre a URL direto.
export default async function CrmGlobalLayout({ children }: { children: React.ReactNode }) {
  const session = await getServerSession(authOptions);

  const accounts = isInternal(session?.user.role ?? "") ? await prisma.clinic.findMany(ACCOUNT_SWITCHER_QUERY) : null;

  return (
    <AppShell
      userLabel={`${session?.user.name} · ${session?.user.role === "INTERNAL_ADMIN" ? "Admin" : "Equipe"}`}
      // O layout é desenhado até numa página que nega acesso (404), por isso
      // a checagem de papel aqui também: Revisor nunca recebe a lista.
      contextHeader={accounts ? <ClinicContextHeader accounts={accounts} /> : undefined}
      navGroups={[
        {
          label: "Operação",
          items: [
            { href: "/crm", label: "Contas", icon: <Building2 className="h-3.5 w-3.5 shrink-0" strokeWidth={2} /> },
            { href: "/crm/abordagem", label: "Abordagem", icon: <Send className="h-3.5 w-3.5 shrink-0" strokeWidth={2} /> },
          ],
        },
      ]}
    >
      {children}
    </AppShell>
  );
}
