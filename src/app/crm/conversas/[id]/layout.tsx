import { notFound } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { AppShell } from "@/components/AppShell";
import { ACCOUNT_SWITCHER_QUERY, ClinicContextHeader } from "@/components/ClinicContextHeader";
import { isInternal } from "@/lib/session";
import { buildClinicNavGroups, buildReviewerNavGroups } from "@/components/clinic-nav";

// Abrir uma conversa continua "dentro" do contexto da clínica dela — mesma
// sidebar de clinicas/[id]/layout.tsx, resolvendo a clínica a partir da
// conversa (a URL só tem o id da conversa, não o da clínica).
export default async function ConversationLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: { id: string };
}) {
  const session = await getServerSession(authOptions);
  const role = session?.user.role;
  const reviewer = role === "REVIEWER";

  const conversation = await prisma.conversation.findUnique({
    where: { id: params.id },
    select: { clinicId: true, clinic: { select: { name: true, accountType: true } } },
  });
  if (!conversation) notFound();

  // Mesma contagem que /crm/clinicas/[id]/status já usa (status "FAILED",
  // filtrado por conversation.clinicId) — só pro badge do item "Status" da
  // sidebar desta clínica, não uma regra nova.
  const statusFailedCount = reviewer
    ? 0
    : await prisma.message.count({
        where: { status: "FAILED", dismissedAt: null, conversation: { clinicId: conversation.clinicId } },
      });

  // Lista de contas do seletor: só equipe interna (Revisor vê só o nome).
  const accounts = isInternal(role ?? "") ? await prisma.clinic.findMany(ACCOUNT_SWITCHER_QUERY) : null;

  return (
    <AppShell
      userLabel={`${session?.user.name} · ${role === "INTERNAL_ADMIN" ? "Admin" : reviewer ? "Revisor" : "Equipe"}`}
      navGroups={
        reviewer ? buildReviewerNavGroups(conversation.clinicId) : buildClinicNavGroups(conversation.clinicId, statusFailedCount, conversation.clinic.accountType === "STORE")
      }
      contextHeader={<ClinicContextHeader clinicId={conversation.clinicId} clinicName={conversation.clinic.name} accounts={accounts} />}
    >
      {children}
    </AppShell>
  );
}
