import { prisma } from "@/lib/prisma";
import { PUBLIC_APP_URL } from "@/lib/public-url";
import { requireInternalOrReviewerSession } from "@/lib/session";
import { ClientPanelView } from "@/components/ClientPanelView";
import { ClientAccessModal } from "@/components/ClientAccessModal";
import {
  setAppointmentAttendanceAction,
  setAppointmentReturnPeriodAction,
  toggleReactivationCardSentAction,
  sendReactivationWhatsAppMessageAction,
  toggleNoShowCardSentAction,
  sendNoShowCardWhatsAppMessageAction,
  toggleHotLeadCardSentAction,
  toggleNeverScheduledCardSentAction,
} from "@/app/crm/clinicas/actions";

export const dynamic = "force-dynamic";

// "Painel" de dentro do contexto de uma clínica — mesma métrica/gráfico/
// lista de agendamentos que o cliente vê em /dashboard e que o admin vê em
// /crm/painel-cliente/[id] (aberto em nova aba, sem sidebar), só que aqui
// dentro da árvore /crm/clinicas/[id]/*, então herda a sidebar da própria
// clínica (Conexões, Pipeline...) em vez de trocar de contexto
// pra visão geral de todas as clínicas. standalone={false} porque o
// AppShell (via clinicas/[id]/layout.tsx) já fornece min-h-screen/padding/
// max-w-6xl — sem isso o conteúdo ficaria com o wrapper de página duplicado.
//
// Sem link "Ver painel de todas as clínicas" no topo — era redundante com
// "Contas" no menu lateral, que já leva pra lista de todas as clínicas.
//
// "Acesso do cliente ao painel dele" (link permanente, único mecanismo —
// ver ClientAccessModal) não fica mais fixo no topo da página (ocupava
// espaço e desalinhava a primeira dobra) — agora abre por baixo do botão
// "Criar painel" (mesmo padrão visual do "Criar conta" em Contas), passado
// como headerAction pra ClientPanelView renderizar ao lado do título
// "Painel".
export default async function ClinicPainelPage({
  params,
  searchParams,
}: {
  params: { id: string };
  searchParams: { week?: string };
}) {
  const session = await requireInternalOrReviewerSession(params.id);
  const isReviewer = session.user.role === "REVIEWER";

  const clinic = await prisma.clinic.findUniqueOrThrow({
    where: { id: params.id },
    select: {
      clientPanelLink: { select: { token: true } },
      clientFilaLink: { select: { token: true } },
    },
  });

  const initialLink = clinic.clientPanelLink
    ? { token: clinic.clientPanelLink.token, url: `${PUBLIC_APP_URL}/acesso/${clinic.clientPanelLink.token}` }
    : null;
  const initialFilaLink = clinic.clientFilaLink
    ? { token: clinic.clientFilaLink.token, url: `${PUBLIC_APP_URL}/acesso-fila/${clinic.clientFilaLink.token}` }
    : null;

  return (
    <ClientPanelView
      clinicId={params.id}
      week={searchParams.week}
      base={`/crm/clinicas/${params.id}/painel`}
      // Faltava — sem isso shouldShowClientBonusTab nunca via um bonusHref
      // aqui e a aba "Bônus Full Face" nunca aparecia nesta rota, em
      // nenhuma largura de tela (bug era de código, não de cache/viewport).
      bonusHref={`/crm/clinicas/${params.id}/bonus`}
      noShowAction={setAppointmentAttendanceAction}
      returnPeriodAction={setAppointmentReturnPeriodAction}
      reactivationSentAction={toggleReactivationCardSentAction}
      reactivationSendWhatsappAction={sendReactivationWhatsAppMessageAction}
      noShowCardSentAction={toggleNoShowCardSentAction}
      noShowCardSendWhatsappAction={sendNoShowCardWhatsAppMessageAction}
      hotLeadCardSentAction={toggleHotLeadCardSentAction}
      neverScheduledCardSentAction={toggleNeverScheduledCardSentAction}
      standalone={false}
      headerAction={
        isReviewer ? undefined : <ClientAccessModal clinicId={params.id} initialLink={initialLink} initialFilaLink={initialFilaLink} />
      }
      readOnly={isReviewer}
      conversationBasePath="/crm/conversas"
    />
  );
}
