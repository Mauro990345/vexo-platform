import type { ReactNode } from "react";
import { prisma } from "@/lib/prisma";
import { getWhatsappCloudPublicConfig } from "@/lib/whatsapp-cloud";
import { WhatsappEmbeddedSignupButton } from "@/components/WhatsappEmbeddedSignupButton";
import { connectWhatsappCloudFromBundleAction } from "./actions";

export const dynamic = "force-dynamic";

const CHANNEL_COPY = {
  "google-calendar": {
    title: "Conectar Google Calendar",
    description: "Autoriza o VEXO a consultar seus horários livres e criar os agendamentos automaticamente.",
    startRoute: "/api/oauth/google-calendar/public-start",
  },
  instagram: {
    title: "Conectar Instagram",
    description: "Autoriza o VEXO a receber e responder mensagens do Direct pela IA.",
    startRoute: "/api/oauth/instagram/public-start",
  },
} as const;

// Ordem fixa de exibição na página combinada — não depende da ordem em que
// os dois ConnectionLink do bundle foram criados no banco. O WhatsApp oficial
// tem bloco próprio logo abaixo; a Evolution (QR code) não entra no link
// combinado — é conectada só pelo CRM (Conexões).
const BUNDLE_CHANNEL_ORDER = ["instagram", "google-calendar"] as const;

const WHATSAPP_CLOUD_COPY = {
  title: "WhatsApp oficial",
  description: "Autoriza o VEXO a responder pelo número do seu WhatsApp Business, que continua no app.",
};

function Shell({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-screen justify-center px-4 pt-6 pb-8 sm:pt-10">
      <div className="w-full max-w-sm">
        <div className="mb-5 text-center">
          <div className="mx-auto mb-3 h-10 w-10 rounded-xl bg-vexo-accent" />
          <h1 className="text-2xl font-semibold tracking-tight">VEXO</h1>
        </div>
        <div className="rounded-2xl border border-vexo-border bg-vexo-surface p-6 text-center shadow-xl">
          {children}
        </div>
      </div>
    </main>
  );
}

function InvalidLink() {
  return (
    <>
      <h2 className="text-base font-semibold">Link inválido ou expirado</h2>
      <p className="mt-2 text-sm text-vexo-muted">Peça um novo link de conexão ao VEXO.</p>
    </>
  );
}

// Página pública de auto-conexão — SEM sessão/login do CRM, por design:
// fica fora da árvore /crm (que é protegida inteira por requireInternalSession
// em crm/layout.tsx), então não passa por nenhum gate de autenticação.
// O token (de um ConnectionLink OU de um ConnectionBundle — nunca o id
// real da clínica) é o único jeito de chegar aqui.
//
// Dois formatos de token, mesma URL: um ConnectionLink de canal único (o
// de sempre, ver createConnectionLink em src/app/crm/clinicas/actions.ts)
// mostra só aquele canal; um ConnectionBundle (createConnectionBundle, pro
// onboarding remoto de cliente real que nunca acessa o CRM) mostra os TRÊS
// canais na mesma página (Instagram, Google Calendar só em clínica, WhatsApp
// oficial), cada um com seu próprio status — o cliente conecta um, volta pra
// cá automaticamente (o callback OAuth redireciona de volta pro bundle, não
// pra tela de sucesso terminal — ver comentário nos callbacks), e conecta os
// outros em seguida.
export default async function ConectarPage({
  params,
  searchParams,
}: {
  params: { token: string };
  searchParams: { status?: string; reason?: string };
}) {
  const link = await prisma.connectionLink.findUnique({
    where: { token: params.token },
    include: { clinic: { select: { name: true } } },
  });

  if (link) {
    const invalid = Boolean(link.usedAt) || link.expiresAt < new Date();
    const copy = CHANNEL_COPY[link.channel as keyof typeof CHANNEL_COPY];

    if (invalid || !copy) {
      return (
        <Shell>
          <InvalidLink />
        </Shell>
      );
    }

    return (
      <Shell>
        {link.clinic.name && (
          <p className="mb-4 text-sm text-vexo-muted">
            Conectando a conta de <span className="text-vexo-fg">{link.clinic.name}</span>
          </p>
        )}

        <h2 className="text-base font-semibold">{copy.title}</h2>
        <p className="mt-2 text-sm text-vexo-muted">{copy.description}</p>

        {searchParams.status === "erro" && (
          <p className="mt-4 rounded-lg border border-vexo-error/30 bg-vexo-error/10 p-2 text-xs text-vexo-error">
            Não foi possível conectar
            {searchParams.reason ? `: ${searchParams.reason.replace(/\.+$/, "")}.` : "."} Tente novamente
            pelo botão abaixo.
          </p>
        )}

        <a
          href={`${copy.startRoute}?token=${link.token}`}
          className="mt-5 block w-full rounded-lg bg-vexo-accent px-3 py-2 text-sm font-medium text-vexo-accentFg transition hover:opacity-90"
        >
          {copy.title}
        </a>
      </Shell>
    );
  }

  const bundle = await prisma.connectionBundle.findUnique({
    where: { token: params.token },
    include: {
      clinic: {
        select: {
          name: true,
          accountType: true,
          instagramAccount: { select: { needsReconnectAt: true } },
          googleCalendarAccount: { select: { needsReconnectAt: true } },
          whatsappCloudAccount: { select: { id: true } },
        },
      },
      links: true,
    },
  });

  if (!bundle || bundle.expiresAt < new Date()) {
    return (
      <Shell>
        <InvalidLink />
      </Shell>
    );
  }

  // Conectado = conectado por este link OU a conta já tem a conexão
  // funcionando (ex.: feita antes pelo CRM) — nunca pede de novo. Conexão
  // marcada pra reconectar (token vencido) volta a mostrar o botão.
  const accountConnected = {
    instagram: Boolean(bundle.clinic.instagramAccount && !bundle.clinic.instagramAccount.needsReconnectAt),
    "google-calendar": Boolean(bundle.clinic.googleCalendarAccount && !bundle.clinic.googleCalendarAccount.needsReconnectAt),
  };
  // Loja não tem agenda: o bloco do Google Calendar não aparece (o link dele continua existindo, só oculto).
  const isStore = bundle.clinic.accountType === "STORE";
  const channelLinks = BUNDLE_CHANNEL_ORDER.filter((channel) => !(isStore && channel === "google-calendar")).map((channel) => {
    const link = bundle.links.find((l) => l.channel === channel) ?? null;
    return { channel, copy: CHANNEL_COPY[channel], link, connected: Boolean(link?.usedAt) || accountConnected[channel] };
  });
  const whatsappCloudConnected = Boolean(bundle.clinic.whatsappCloudAccount);
  const whatsappCloudConfig = getWhatsappCloudPublicConfig();

  const allDone = channelLinks.every((c) => c.connected) && whatsappCloudConnected;

  return (
    <Shell>
      {bundle.clinic.name && (
        <p className="mb-4 text-sm text-vexo-muted">
          Conectando a conta de <span className="text-vexo-fg">{bundle.clinic.name}</span>
        </p>
      )}

      <h2 className="text-base font-semibold">
        {isStore ? "Conectar Instagram + WhatsApp oficial" : "Conectar Instagram + Google Calendar + WhatsApp oficial"}
      </h2>
      <p className="mt-2 text-sm text-vexo-muted">
        {allDone
          ? "Tudo conectado! Pode fechar esta página."
          : "Conecte as contas abaixo, uma de cada vez — a página atualiza sozinha depois de cada uma."}
      </p>

      {searchParams.status === "erro" && (
        <p className="mt-4 rounded-lg border border-vexo-error/30 bg-vexo-error/10 p-2 text-xs text-vexo-error">
          Não foi possível conectar
          {searchParams.reason ? `: ${searchParams.reason.replace(/\.+$/, "")}.` : "."} Tente novamente
          abaixo.
        </p>
      )}

      <div className="mt-5 space-y-2.5">
        {channelLinks.map(({ channel, copy, link: channelLink, connected }) => {
          return (
            <div
              key={channel}
              className="flex items-center justify-between gap-3 rounded-lg border border-vexo-border px-3 py-2.5 text-left"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{copy.title.replace("Conectar ", "")}</p>
                <p className="mt-0.5 truncate text-xs text-vexo-muted">{copy.description}</p>
              </div>
              {connected ? (
                <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-vexo-success">
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-vexo-success/15">✓</span>
                  Conectado
                </span>
              ) : channelLink ? (
                <a
                  href={`${copy.startRoute}?token=${channelLink.token}`}
                  className="shrink-0 rounded-lg bg-vexo-accent px-2.5 py-1.5 text-xs font-medium text-vexo-accentFg transition hover:opacity-90"
                >
                  Conectar
                </a>
              ) : (
                <span className="shrink-0 text-xs text-vexo-muted">Indisponível</span>
              )}
            </div>
          );
        })}

        {/* WhatsApp oficial (Cloud API, coexistência) — mesmo botão e mesmo
            fluxo do CRM (WhatsappEmbeddedSignupButton); a diferença é só a
            ação do servidor, autorizada pelo token do link, não por sessão. */}
        <div className="rounded-lg border border-vexo-border px-3 py-2.5 text-left">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{WHATSAPP_CLOUD_COPY.title}</p>
              <p className="mt-0.5 truncate text-xs text-vexo-muted">{WHATSAPP_CLOUD_COPY.description}</p>
            </div>
            {whatsappCloudConnected ? (
              <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-vexo-success">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-vexo-success/15">✓</span>
                Conectado
              </span>
            ) : whatsappCloudConfig.missing.length > 0 ? (
              <span className="shrink-0 text-xs text-vexo-muted">Indisponível</span>
            ) : null}
          </div>
          {!whatsappCloudConnected && whatsappCloudConfig.missing.length === 0 && (
            <div className="mt-2.5 space-y-2 border-t border-vexo-border pt-2.5">
              <p className="text-card leading-normal text-vexo-muted">
                Antes de conectar: entre no seu Facebook neste navegador e abra o WhatsApp Business no celular
                (atualizado). Quando chegar a mensagem do Facebook Business, toque em Conectar e depois em Confirmar.
                Se a verificação em duas etapas estiver ligada, desative antes.
              </p>
              <WhatsappEmbeddedSignupButton
                appId={whatsappCloudConfig.appId!}
                configId={whatsappCloudConfig.configId!}
                graphApiVersion={whatsappCloudConfig.graphApiVersion}
                connectAction={connectWhatsappCloudFromBundleAction.bind(null, bundle.token)}
                variant="primary"
              />
            </div>
          )}
        </div>
      </div>
    </Shell>
  );
}
