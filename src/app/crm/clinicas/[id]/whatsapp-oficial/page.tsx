import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireInternalSession } from "@/lib/session";
import { getWhatsappCloudPublicConfig } from "@/lib/whatsapp-cloud";
import { formatBrazilianPhoneForDisplay } from "@/lib/whatsapp";
import { WhatsappEmbeddedSignupButton } from "@/components/WhatsappEmbeddedSignupButton";
import { WhatsappCloudTestForm } from "@/components/WhatsappCloudTestForm";
import { ConfirmSubmitButton } from "@/components/ConfirmSubmitButton";
import { LocalDateTime } from "@/components/LocalDateTime";
import { AutoRefresh } from "@/components/AutoRefresh";
import {
  connectWhatsappCloudAction,
  disconnectWhatsappCloudAction,
  sendWhatsappCloudTestAction,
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

function StepLine({ label, at, pendingLabel = "não feito" }: { label: string; at: Date | null; pendingLabel?: string }) {
  return (
    <li className="flex items-center gap-1.5">
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${at ? "bg-vexo-success" : "bg-vexo-muted"}`} />
      <span>{label}</span>
      <span className="text-vexo-muted">— {at ? <LocalDateTime iso={at.toISOString()} /> : pendingLabel}</span>
    </li>
  );
}

export default async function ClinicWhatsappOficialPage({ params }: { params: { id: string } }) {
  await requireInternalSession();

  const clinic = await prisma.clinic.findUnique({
    where: { id: params.id },
    include: {
      whatsappCloudAccount: { include: { messages: { orderBy: { createdAt: "desc" }, take: 20 } } },
    },
  });
  if (!clinic) notFound();

  const account = clinic.whatsappCloudAccount;
  const config = getWhatsappCloudPublicConfig();
  const lastInbound = account?.messages.find((m) => m.direction === "INBOUND");

  return (
    <div className="max-w-xl space-y-3">
      <AutoRefresh seconds={5} />

      <div>
        <Link href={`/crm/clinicas/${clinic.id}/conexoes`} className="text-card text-vexo-muted hover:text-vexo-accent">
          ← Conexões
        </Link>
        <h1 className="text-page-title tracking-tight">WhatsApp oficial</h1>
        <p className="mt-0.5 text-xs text-vexo-muted">
          Conexão pela API oficial da Meta, usando o número que a empresa já tem no app WhatsApp Business. O app do
          celular continua funcionando normalmente.
        </p>
      </div>

      <section className="rounded-block border border-vexo-border bg-vexo-surface p-block">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs">
            <span className={`h-1.5 w-1.5 rounded-full ${account ? "bg-vexo-success" : "bg-vexo-muted"}`} />
            <span className="font-semibold">{account ? "Conectado" : "Não conectado"}</span>
            {account && (
              <span className="text-vexo-muted">
                · {account.displayPhoneNumber ?? account.phoneNumberId}
                {account.verifiedName ? ` · ${account.verifiedName}` : ""}
              </span>
            )}
          </div>

          {account ? (
            <form action={disconnectWhatsappCloudAction.bind(null, clinic.id)}>
              <ConfirmSubmitButton
                confirmMessage="Desconectar o WhatsApp oficial desta conta? O número continua funcionando no app do celular."
                className="rounded-control border border-vexo-error/40 px-1.5 py-1 text-card font-medium text-vexo-error hover:bg-vexo-error/10"
              >
                Desconectar
              </ConfirmSubmitButton>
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
          <p className="mt-2 rounded-control border border-vexo-warning/30 bg-vexo-warning/10 p-2 text-card text-vexo-warning">
            Falta configurar no servidor: <span className="font-mono">{config.missing.join(", ")}</span>.
          </p>
        )}

        {account && (
          <div className="mt-2 space-y-2 text-card">
            <p className="text-vexo-muted">
              {account.coexistence
                ? "Modo Coexistência: o número continua ativo no app WhatsApp Business do celular."
                : "Número conectado direto à API oficial."}{" "}
              Conectado em <LocalDateTime iso={account.connectedAt.toISOString()} />.
            </p>
            <ul className="space-y-0.5">
              <StepLine label="Webhook inscrito" at={account.webhookSubscribedAt} />
              {account.coexistence && (
                <>
                  <StepLine label="Sincronização de contatos pedida" at={account.contactsSyncRequestedAt} />
                  <StepLine label="Sincronização do histórico pedida" at={account.historySyncRequestedAt} />
                </>
              )}
            </ul>
            {account.setupError && (
              <p className="whitespace-pre-line rounded-control border border-vexo-warning/30 bg-vexo-warning/10 p-2 text-vexo-warning">
                {account.setupError}
              </p>
            )}
            <p className="font-mono text-caption text-vexo-muted">
              WABA {account.wabaId} · número {account.phoneNumberId}
              {account.phoneStatus ? ` · status ${account.phoneStatus}` : ""}
              {account.qualityRating ? ` · qualidade ${account.qualityRating}` : ""}
            </p>
          </div>
        )}
      </section>

      {account && (
        <section className="rounded-block border border-vexo-border bg-vexo-surface p-block">
          <h2 className="mb-2 text-xs font-semibold">Enviar mensagem de teste</h2>
          <WhatsappCloudTestForm
            action={sendWhatsappCloudTestAction.bind(null, clinic.id)}
            defaultTo={lastInbound ? formatBrazilianPhoneForDisplay(lastInbound.contactNumber) : undefined}
          />
        </section>
      )}

      {account && (
        <section className="rounded-block border border-vexo-border bg-vexo-surface p-block">
          <h2 className="mb-2 text-xs font-semibold">Mensagens recentes</h2>
          {account.messages.length === 0 ? (
            <p className="text-card text-vexo-muted">
              Nenhuma mensagem ainda. Mande um &quot;oi&quot; de outro celular para este número — ela aparece aqui.
            </p>
          ) : (
            <ul className="divide-y divide-vexo-border">
              {account.messages.map((m) => (
                <li key={m.id} className="py-1.5 text-card">
                  <div className="flex flex-wrap items-center justify-between gap-x-2 text-vexo-muted">
                    <span>
                      <span className={m.direction === "INBOUND" ? "text-vexo-accent" : ""}>{DIRECTION_LABELS[m.direction]}</span>
                      {" · "}
                      {m.contactName ? `${m.contactName} · ` : ""}
                      {formatBrazilianPhoneForDisplay(m.contactNumber)}
                      {m.status ? ` · ${STATUS_LABELS[m.status] ?? m.status}` : ""}
                    </span>
                    <LocalDateTime iso={m.createdAt.toISOString()} />
                  </div>
                  <p className="mt-0.5 whitespace-pre-line break-words">{m.text ?? `[${m.type}]`}</p>
                  {m.error && <p className="mt-0.5 text-vexo-error">{m.error}</p>}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
