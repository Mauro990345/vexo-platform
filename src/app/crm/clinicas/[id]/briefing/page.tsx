import { notFound } from "next/navigation";
import { PUBLIC_APP_URL } from "@/lib/public-url";
import { prisma } from "@/lib/prisma";
import { requireInternalSession } from "@/lib/session";
import { BriefingLinkSection } from "@/components/BriefingLinkSection";
import type { BriefingRevenueRange } from "@prisma/client";
import { BRIEFING_GOAL_LABELS, getBriefingCopy, parseAddressLine } from "@/lib/briefing";
import { BriefingAnswersEditor } from "@/components/BriefingAnswersEditor";
import { formatBrazilianPhoneForDisplay } from "@/lib/whatsapp";

export const dynamic = "force-dynamic";

const REVENUE_RANGE_LABELS: Record<BriefingRevenueRange, string> = {
  UNDER_20K: "Até R$ 20 mil",
  FROM_20K_TO_50K: "R$ 20 mil – R$ 50 mil",
  FROM_50K_TO_100K: "R$ 50 mil – R$ 100 mil",
  OVER_100K: "Acima de R$ 100 mil",
};

function AnswerRow({ question, answer }: { question: string; answer: string }) {
  return (
    <div className="border-b border-vexo-border pb-2.5 last:border-0 last:pb-0">
      <p className="text-xs font-medium text-vexo-muted">{question}</p>
      <p className="mt-0.5 whitespace-pre-wrap text-sm text-vexo-fg">{answer}</p>
    </div>
  );
}

// Aba "Briefing" de uma clínica — mesmo padrão de Painel/Pipeline/Conexões
// (ver clinic-nav.tsx): link/token de onboarding sem login (ver
// BriefingLink no schema e /briefing/[token]/page.tsx) + as respostas já
// enviadas, se existirem. defaultClinicDisplayName pré-preenche o segundo
// campo do formulário de criação do link com o nome interno da clínica
// (Clinic.name) — só um ponto de partida editável, não o valor final:
// BriefingLink.clinicDisplayName é um texto independente, digitado pelo
// Mauro nesse momento.
export default async function ClinicBriefingPage({ params }: { params: { id: string } }) {
  await requireInternalSession();

  const clinic = await prisma.clinic.findUnique({
    where: { id: params.id },
    select: {
      name: true,
      accountType: true,
      address: true,
      clientWhatsappNumber: true,
      ownerWhatsappNumbers: true,
      briefingLink: { select: { token: true, clientDisplayName: true, clinicDisplayName: true } },
      briefing: true,
    },
  });
  if (!clinic) notFound();

  const initialLink = clinic.briefingLink
    ? {
        token: clinic.briefingLink.token,
        url: `${PUBLIC_APP_URL}/briefing/${clinic.briefingLink.token}`,
        clientDisplayName: clinic.briefingLink.clientDisplayName,
        clinicDisplayName: clinic.briefingLink.clinicDisplayName,
      }
    : null;

  const briefing = clinic.briefing;
  const copy = getBriefingCopy(clinic.accountType);
  // Endereço e WhatsApp: sempre o valor ATUAL da conta (o mesmo da aba
  // Automações), nunca a cópia guardada no briefing.
  const accountAddress = clinic.address?.trim() || null;
  const accountWhatsapps = (
    clinic.accountType === "STORE" ? clinic.ownerWhatsappNumbers : [clinic.clientWhatsappNumber ?? ""]
  ).filter((n) => n.trim());
  const editInitial = briefing
    ? {
        flagshipService: briefing.flagshipService,
        currentlyAdvertises: briefing.currentlyAdvertises,
        advertisingMonthlySpend: briefing.advertisingMonthlySpend ?? "",
        revenueRange: briefing.revenueRange,
        whatTried: briefing.whatTried,
        hasSecretary: briefing.hasSecretary,
        aiPersonaName: briefing.aiPersonaName,
        competitorInstagram1: briefing.competitorInstagram1 ?? "",
        competitorInstagram2: briefing.competitorInstagram2 ?? "",
        vexoGoal: briefing.vexoGoal,
        vexoGoalOther: briefing.vexoGoalOther ?? "",
        averageTicket: briefing.averageTicket,
        address: parseAddressLine(accountAddress) ?? {
          zip: "",
          street: "",
          number: "",
          complement: "",
          district: "",
          city: "",
          state: "",
        },
        whatsapps: accountWhatsapps.map(formatBrazilianPhoneForDisplay),
      }
    : null;

  return (
    <div className="space-y-3">
      <div>
        <h1 className="text-page-title tracking-tight">Briefing de onboarding</h1>
        <p className="mt-0.5 text-xs text-vexo-muted">
          Link público (sem login) com perguntas rápidas pra preparar a IA e o atendimento desta
          conta (versão Clínica ou Loja, pelo tipo da conta). Não cobre Instagram/Google Calendar — isso continua pelo link de conexão, em
          &quot;Conexões&quot;.
        </p>
      </div>

      <div className="rounded-xl border border-vexo-border bg-vexo-surface p-3.5">
        <BriefingLinkSection clinicId={params.id} initialLink={initialLink} defaultClinicDisplayName={clinic.name} />
      </div>

      <div className="rounded-xl border border-vexo-border bg-vexo-surface p-3.5">
        {!briefing || !editInitial ? (
          <>
            <h2 className="mb-3 text-sm font-semibold">Respostas</h2>
            <p className="text-xs text-vexo-muted">Ainda não respondido.</p>
          </>
        ) : (
          <BriefingAnswersEditor
            clinicId={params.id}
            accountType={clinic.accountType}
            initial={editInitial}
            currentAddress={accountAddress}
            currentWhatsapps={accountWhatsapps}
          >
          <div className="space-y-3">
            <AnswerRow question={copy.flagship} answer={briefing.flagshipService} />
            <AnswerRow
              question="Investe em publicidade?"
              answer={
                briefing.currentlyAdvertises
                  ? `Sim${briefing.advertisingMonthlySpend ? ` — ${briefing.advertisingMonthlySpend}` : ""}`
                  : "Não"
              }
            />
            <AnswerRow question={copy.revenue} answer={REVENUE_RANGE_LABELS[briefing.revenueRange]} />
            <AnswerRow question="O que já tentou que não deu certo" answer={briefing.whatTried} />
            <AnswerRow question={copy.hasSecretary} answer={briefing.hasSecretary ? "Sim" : "Não"} />
            <AnswerRow question="Nome que a IA deve usar" answer={briefing.aiPersonaName} />
            <AnswerRow
              question="Concorrentes no Instagram"
              answer={
                [briefing.competitorInstagram1, briefing.competitorInstagram2].filter(Boolean).join(" · ") ||
                "Não informado"
              }
            />
            <AnswerRow
              question="Objetivo principal com a VEXO"
              answer={
                briefing.vexoGoal === "OTHER" && briefing.vexoGoalOther
                  ? briefing.vexoGoalOther
                  : BRIEFING_GOAL_LABELS[briefing.vexoGoal]
              }
            />
            <AnswerRow question={copy.averageTicket} answer={briefing.averageTicket} />
            <AnswerRow question={copy.addressTitle} answer={accountAddress ?? "Não informado"} />
            <AnswerRow question={copy.whatsapp} answer={accountWhatsapps.join(" · ") || "Não informado"} />
            <p className="pt-1 text-[11px] text-vexo-muted">
              {briefing.copied ? (
                "Copiado de outra conta. O cliente ainda não respondeu."
              ) : (
                <>
                Enviado em {briefing.submittedAt.toLocaleString("pt-BR")}
                {briefing.updatedAt > briefing.submittedAt && ` · atualizado em ${briefing.updatedAt.toLocaleString("pt-BR")}`}
                </>
              )}
            </p>
          </div>
          </BriefingAnswersEditor>
        )}
      </div>
    </div>
  );
}
