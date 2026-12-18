import { notFound } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { AppShell } from "@/components/AppShell";
import { ACCOUNT_SWITCHER_QUERY, ClinicContextHeader } from "@/components/ClinicContextHeader";
import { isInternal } from "@/lib/session";
import { buildClinicNavGroups, buildReviewerNavGroups } from "@/components/clinic-nav";

// Sidebar de UMA clínica específica — troca completamente em relação ao
// CRM global (ver crm/(global)/layout.tsx): Pipeline, Follow-up, WhatsApp,
// Instagram, Google Calendar e Configurações viram itens de primeiro
// nível, cada um com sua própria página, em vez de ficarem escondidos
// dentro de uma única tela de detalhes.
export default async function ClinicLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: { id: string };
}) {
  const session = await getServerSession(authOptions);
  const role = session?.user.role;
  const reviewer = role === "REVIEWER";

  const clinic = await prisma.clinic.findUnique({
    where: { id: params.id },
    select: { id: true, name: true, accountType: true },
  });
  if (!clinic) notFound();

  // Mesma contagem que /crm/clinicas/[id]/status já usa (status "FAILED",
  // filtrado por conversation.clinicId) — só pro badge do item "Status" da
  // sidebar desta clínica, não uma regra nova.
  const statusFailedCount = reviewer
    ? 0
    : await prisma.message.count({
        where: { status: "FAILED", dismissedAt: null, conversation: { clinicId: clinic.id } },
      });

  // Lista de contas do seletor: só equipe interna (Revisor vê só o nome).
  const accounts = isInternal(role ?? "") ? await prisma.clinic.findMany(ACCOUNT_SWITCHER_QUERY) : null;

  return (
    <AppShell
      userLabel={`${session?.user.name} · ${role === "INTERNAL_ADMIN" ? "Admin" : reviewer ? "Revisor" : "Equipe"}`}
      navGroups={reviewer ? buildReviewerNavGroups(clinic.id) : buildClinicNavGroups(clinic.id, statusFailedCount, clinic.accountType === "STORE")}
      // Revisor só vê o nome da conta dele, nunca o seletor (ver DESIGN.md).
      contextHeader={<ClinicContextHeader clinicId={clinic.id} clinicName={clinic.name} accounts={accounts} />}
    >
      {children}
    </AppShell>
  );
}
