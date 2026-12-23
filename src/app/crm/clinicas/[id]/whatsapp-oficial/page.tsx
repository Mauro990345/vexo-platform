import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireInternalSession } from "@/lib/session";
import { getWhatsappCloudPublicConfig } from "@/lib/whatsapp-cloud";
import { formatBrazilianPhoneForDisplay } from "@/lib/whatsapp";
import { WhatsappEmbeddedSignupButton } from "@/components/WhatsappEmbeddedSignupButton";
import { WhatsappCloudTestForm } from "@/components/WhatsappCloudTestForm";
import { DisconnectConfirmButton } from "@/components/DisconnectConfirmButton";
import { LocalDateTime } from "@/components/LocalDateTime";
import { AutoRefresh } from "@/components/AutoRefresh";
import { WhatsappCloudTemplatesButton } from "@/components/WhatsappCloudTemplatesButton";
import { CLOUD_TEMPLATES, getWhatsappCloudTemplateStatuses, type CloudTemplateStatus } from "@/lib/whatsapp-cloud-templates";
import {
  connectWhatsappCloudAction,
  disconnectWhatsappCloudAction,
  sendWhatsappCloudTestAction,
  submitWhatsappCloudTemplatesAction,
} from "../../actions";

export const dynamic = "force-dynamic";

// WhatsApp oficial (Cloud API via Embedded Signup/Coexistência) — tela
// interna, versão mínima: conectar, ver o número conectado, enviar uma
// mensagem de teste e ver as mensagens que passaram pelo canal (chegando
// pelo webhook). Caminho paralelo à Evolution (tela /whatsapp); nenhum
// envio automático usa este canal ainda. Ver src/lib/whatsapp-cloud.ts.

const DIRECTION_LABELS = {
  INBOUND: "Recebida",
  OUTBOUND: "Enviada (VEXO)",
  ECHO: "Enviada (app do celular)",
} as const;

const STATUS_LABELS: Record<string, string> = {
  sent: "enviada",
  delivered: "entregue",
  read: "lida",
  failed: "falhou",
};

// Tooltip (atributo title nativo) com os dados que antes ficavam numa
// linha própria em fonte mono — só pra não ocupar altura na tela (vídeo de
// revisão da Meta precisa caber sem rolar, ver DESIGN.md).
function connectionDetailsTooltip(account: {
  wabaId: string;
  phoneNumberId: string;
  coexistence: boolean;
  connectedAt: Date;
  contactsSyncRequestedAt: Date | null;
  historySyncRequestedAt: Date | null;
}): string {
  const parts = [
    `WABA ${account.wabaId}`,
    `Número (ID) ${account.phoneNumberId}`,
    account.coexistence ? "Coexistência: número ativo no app do celular" : "Conectado direto à API oficial",
    `Conectado em ${account.connectedAt.toISOString().slice(0, 16).replace("T", " ")}`,
  ];
  if (account.coexistence) {
    parts.push(`Contatos: ${account.contactsSyncRequestedAt ? "pedido" : "não pedido"}`);
    parts.push(`Histórico: ${account.historySyncRequestedAt ? "pedido" : "não pedido"}`);
  }
  return parts.join(" · ");
}

const TEMPLATE_STATUS: Record<string, { label: string; dot: string }> = {
  APPROVED: { label: "Aprovado", dot: "bg-vexo-success" },
  PENDING: { label: "Em análise", dot: "bg-vexo-warning" },
  IN_APPEAL: { label: "Em recurso", dot: "bg-vexo-warning" },
  REJECTED: { label: "Recusado", dot: "bg-vexo-error" },
  PAUSED: { label: "Pausado", dot: "bg-vexo-error" },
  DISABLED: { label: "Desativado", dot: "bg-vexo-error" },
};

export default async function ClinicWhatsappOficialPage({ params }: { params: { id: string } }) {
  await requireInternalSession();

  const clinic = await prisma.clinic.findUnique({
    where: { id: params.id },
    include: {
      whatsappCloudAccount: { include: { messages: { orderBy: { createdAt: "desc" }, take: 5 } } },
    },
  });
  if (!clinic) notFound();

  const account = clinic.whatsappCloudAccount;
  const config = getWhatsappCloudPublicConfig();
  const lastInbound = account?.messages.find((m) => m.direction === "INBOUND");
  // shortcut: consulta a Meta a cada atualização da tela (5s); guardar o status no banco se pesar.
  let templates: CloudTemplateStatus[] = [];
  let templatesError: string | null = null;
  if (account) {
    try {
      templates = await getWhatsappCloudTemplateStatuses(clinic.id);
    } catch (err) {
      templatesError = err instanceof Error ? err.message : String(err);
    }
  }

  return (
    <div className="max-w-xl space-y-1 leading-snug">
      <AutoRefresh seconds={5} />

      <div className="flex items-baseline gap-2">
        <Link href={`/crm/clinicas/${clinic.id}/conexoes`} className="text-meta text-vexo-muted hover:text-vexo-accent">
          ← Conexões
        </Link>
        <h1 className="text-page-title tracking-tight">WhatsApp oficial</h1>
      </div>

      <section className="rounded-block border border-vexo-border bg-vexo-surface px-block py-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 text-meta">
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${account ? "bg-vexo-success" : "bg-vexo-muted"}`} />
            <span className="font-semibold">{account ? "Conectado" : "Não conectado"}</span>
            {account && (
              <span className="min-w-0 truncate text-vexo-muted">
                · {account.displayPhoneNumber ?? account.phoneNumberId}
                {account.verifiedName ? ` · ${account.verifiedName}` : ""}
              </span>
            )}
          </div>

          {account ? (
            <form action={disconnectWhatsappCloudAction.bind(null, clinic.id)}>
              <DisconnectConfirmButton
                question="Desconectar o WhatsApp oficial?"
                className="rounded-control border border-vexo-error/40 px-1.5 py-0.5 text-meta font-medium text-vexo-error hover:bg-vexo-error/10"
              />
            </form>
          ) : config.missing.length === 0 ? (
            <WhatsappEmbeddedSignupButton
              appId={config.appId!}
              configId={config.configId!}
              graphApiVersion={config.graphApiVersion}
              connectAction={connectWhatsappCloudAction.bind(null, clinic.id)}
              variant="primary"
            />
          ) : null}
        </div>

        {!account && config.missing.length > 0 && (
          <p className="mt-1 rounded-control border border-vexo-warning/30 bg-vexo-warning/10 px-1.5 py-0.5 text-meta text-vexo-warning">
            Falta configurar no servidor: <span className="font-mono">{config.missing.join(", ")}</span>.
          </p>
        )}

        {account && (
          <div className="mt-0.5 flex flex-wrap items-center justify-between gap-2 text-meta text-vexo-muted">
            <span className="flex min-w-0 items-center gap-1.5 truncate">
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${account.webhookSubscribedAt ? "bg-vexo-success" : "bg-vexo-muted"}`} />
              Webhook inscrito
              {account.phoneStatus ? ` · status ${account.phoneStatus}` : ""}
              {account.qualityRating ? ` · qualidade ${account.qualityRating}` : ""}
            </span>
            <span className="flex shrink-0 items-center gap-2">
              {/* Modelos: resumo nesta mesma linha e lista numa caixa por cima (absolute) — a tela
                  precisa caber em 680x600 sem rolar (vídeo de revisão da Meta). */}
              <details className="relative">
                <summary className="cursor-pointer list-none text-vexo-muted underline decoration-dotted">
                  {templatesError
                    ? "modelos: erro"
                    : `modelos ${templates.filter((t) => t.status === "APPROVED").length}/${CLOUD_TEMPLATES.length}${account.templatesError ? " · erro" : ""}`}
                </summary>
                <div className="absolute right-0 z-10 mt-1 max-h-[70vh] w-[26rem] max-w-[90vw] overflow-y-auto space-y-1 rounded-block border border-vexo-border bg-vexo-surface p-block text-vexo-fg shadow-xl">
                  <p className="text-vexo-muted">
                    Confirmação, lembretes e aviso ao vendedor saem por estes modelos. Enquanto um novo não for
                    aprovado pela Meta, o antigo continua sendo enviado.
                  </p>
                  {templatesError && (
                    <p className="truncate text-vexo-error" title={templatesError}>
                      {templatesError}
                    </p>
                  )}
                  {!account.templatesSubmittedAt && (
                    <p className="text-vexo-muted">O VEXO envia os modelos para aprovação sozinho em até 1 minuto.</p>
                  )}
                  {account.templatesError && (
                    <p className="whitespace-pre-line text-vexo-error">Erro ao enviar para aprovação: {account.templatesError}</p>
                  )}
                  <ul className="divide-y divide-vexo-border">
                    {CLOUD_TEMPLATES.map((t) => {
                      const remote = templates.find((r) => r.name === t.name);
                      const status = remote?.status ? (TEMPLATE_STATUS[remote.status] ?? { label: remote.status, dot: "bg-vexo-muted" }) : null;
                      return (
                        <li key={t.name} className="py-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="min-w-0 truncate font-medium">{t.label}</span>
                            <span className="flex shrink-0 items-center gap-1 text-vexo-muted">
                              <span className={`h-1.5 w-1.5 rounded-full ${status?.dot ?? "bg-vexo-muted"}`} />
                              {status?.label ?? "Não enviado"}
                              {remote?.category && remote.category !== "UTILITY" ? ` · categoria ${remote.category}` : ""}
                            </span>
                          </div>
                          <p className="whitespace-pre-line text-vexo-muted">{t.body}</p>
                          {t.buttons && <p className="text-vexo-muted">Botões: {t.buttons.map((b) => b.text).join(" · ")}</p>}
                          {remote?.rejectedReason && <p className="text-vexo-error">Motivo: {remote.rejectedReason}</p>}
                        </li>
                      );
                    })}
                  </ul>
                  <WhatsappCloudTemplatesButton action={submitWhatsappCloudTemplatesAction.bind(null, clinic.id)} />
                </div>
              </details>
              <span className="cursor-help text-vexo-muted underline decoration-dotted" title={connectionDetailsTooltip(account)}>
                detalhes
              </span>
            </span>
          </div>
        )}

        {account?.setupError && (
          <p
            className="mt-0.5 truncate rounded-control border border-vexo-warning/30 bg-vexo-warning/10 px-1.5 py-0.5 text-meta text-vexo-warning"
            title={account.setupError}
          >
            {account.setupError}
          </p>
        )}
      </section>


      {account && (
        <section className="rounded-block border border-vexo-border bg-vexo-surface px-block py-1.5">
          <WhatsappCloudTestForm
            action={sendWhatsappCloudTestAction.bind(null, clinic.id)}
            defaultTo={lastInbound ? formatBrazilianPhoneForDisplay(lastInbound.contactNumber) : undefined}
          />
        </section>
      )}

      {account && (
        <section className="rounded-block border border-vexo-border bg-vexo-surface px-block py-1.5">
          <h2 className="mb-0.5 text-meta font-semibold">Mensagens recentes</h2>
          {account.messages.length === 0 ? (
            <p className="text-meta text-vexo-muted">
              Nenhuma mensagem ainda. Mande um &quot;oi&quot; de outro celular para este número — ela aparece aqui.
            </p>
          ) : (
            <ul className="divide-y divide-vexo-border">
              {account.messages.map((m) => (
                <li key={m.id} className="py-0.5 text-meta">
                  <div className="flex items-center justify-between gap-x-2 text-vexo-muted">
                    <span className="min-w-0 truncate">
                      <span className={m.direction === "INBOUND" ? "text-vexo-accent" : ""}>{DIRECTION_LABELS[m.direction]}</span>
                      {" · "}
                      {m.contactName ? `${m.contactName} · ` : ""}
                      {formatBrazilianPhoneForDisplay(m.contactNumber)}
                      {m.status ? ` · ${STATUS_LABELS[m.status] ?? m.status}` : ""}
                    </span>
                    <LocalDateTime iso={m.createdAt.toISOString()} />
                  </div>
                  <p className="truncate" title={m.text ?? undefined}>
                    {m.text ?? `[${m.type}]`}
                  </p>
                  {m.error && (
                    <p className="truncate text-vexo-error" title={m.error}>
                      {m.error}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
