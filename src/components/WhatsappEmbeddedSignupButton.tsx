"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { WhatsappCloudActionResult } from "@/app/crm/clinicas/actions";
import type { EmbeddedSignupResult } from "@/lib/whatsapp-cloud";

// Botão "Conectar WhatsApp oficial": abre a janela oficial da Meta
// (Embedded Signup) no modo Coexistência — o cliente entra com o Facebook,
// escolhe usar o número que já tem no app WhatsApp Business, confirma pelo
// celular e autoriza o VEXO. Ao terminar, a janela devolve:
// - pelo callback do FB.login: um "code" (trocado por token no servidor);
// - por window.postMessage (evento WA_EMBEDDED_SIGNUP): os IDs da conta
//   (waba_id), do número (phone_number_id) e do portfólio (business_id).
// As duas coisas chegam separadas e sem ordem garantida — por isso o
// callback espera um pouco pelos IDs antes de chamar o servidor; se eles
// não chegarem, o servidor descobre pelo próprio token (ver
// findWabaIdsFromToken, whatsapp-cloud.ts).

type FacebookLoginResponse = { authResponse?: { code?: string } | null; status?: string };
type FacebookSdk = {
  init: (opts: { appId: string; autoLogAppEvents: boolean; xfbml: boolean; version: string }) => void;
  login: (cb: (res: FacebookLoginResponse) => void, opts: Record<string, unknown>) => void;
};

declare global {
  interface Window {
    FB?: FacebookSdk;
    fbAsyncInit?: () => void;
  }
}

const SDK_SRC = "https://connect.facebook.net/en_US/sdk.js";

function loadFacebookSdk(appId: string, version: string): Promise<FacebookSdk> {
  if (window.FB) return Promise.resolve(window.FB);
  return new Promise((resolve, reject) => {
    window.fbAsyncInit = () => {
      window.FB!.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      resolve(window.FB!);
    };
    if (!document.querySelector(`script[src="${SDK_SRC}"]`)) {
      const script = document.createElement("script");
      script.src = SDK_SRC;
      script.async = true;
      script.defer = true;
      script.crossOrigin = "anonymous";
      script.onerror = () => reject(new Error("Não foi possível carregar o SDK do Facebook (bloqueador de anúncios?)."));
      document.body.appendChild(script);
    }
  });
}

type SessionInfo = Omit<EmbeddedSignupResult, "code">;

export function WhatsappEmbeddedSignupButton({
  appId,
  configId,
  graphApiVersion,
  connectAction,
  successHref,
  label = "Conectar WhatsApp oficial",
  variant = "outline",
}: {
  appId: string;
  configId: string;
  graphApiVersion: string;
  connectAction: (input: EmbeddedSignupResult) => Promise<WhatsappCloudActionResult>;
  // Pra onde ir depois de conectar (tela do WhatsApp oficial, com o envio de teste).
  successHref?: string;
  label?: string;
  variant?: "outline" | "primary";
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sessionInfo = useRef<SessionInfo | null>(null);

  useEffect(() => {
    loadFacebookSdk(appId, graphApiVersion).catch((err) => setError(err instanceof Error ? err.message : String(err)));

    function onMessage(event: MessageEvent) {
      let host = "";
      try {
        host = new URL(event.origin).hostname;
      } catch {
        return;
      }
      if (!/(^|\.)facebook\.com$/.test(host)) return;
      let data: { type?: string; event?: string; data?: Record<string, string> };
      try {
        data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }
      if (data?.type !== "WA_EMBEDDED_SIGNUP") return;
      if (data.event === "CANCEL") {
        const step = data.data?.current_step;
        setError(step ? `Conexão cancelada na etapa "${step}".` : "Conexão cancelada.");
        return;
      }
      if (data.event === "ERROR") {
        setError(data.data?.error_message ?? "A janela da Meta informou um erro.");
        return;
      }
      if (data.event?.startsWith("FINISH")) {
        sessionInfo.current = {
          wabaId: data.data?.waba_id ?? null,
          phoneNumberId: data.data?.phone_number_id ?? null,
          businessId: data.data?.business_id ?? null,
          finishEvent: data.event,
        };
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [appId, graphApiVersion]);

  async function finish(code: string) {
    // Os IDs (postMessage) costumam chegar junto ou logo depois do código.
    for (let i = 0; i < 15 && !sessionInfo.current; i++) {
      await new Promise((r) => setTimeout(r, 200));
    }
    const result = await connectAction({ code, ...(sessionInfo.current ?? {}) });
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    if (successHref) router.push(successHref);
    else router.refresh();
  }

  async function start() {
    setError(null);
    sessionInfo.current = null;
    setBusy(true);
    let fb: FacebookSdk;
    try {
      fb = await loadFacebookSdk(appId, graphApiVersion);
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : String(err));
      return;
    }
    // O SDK exige callback síncrono — a parte assíncrona fica em finish().
    fb.login(
      (res) => {
        const code = res.authResponse?.code;
        if (!code) {
          setBusy(false);
          setError((prev) => prev ?? "A conexão não foi concluída.");
          return;
        }
        // Diagnóstico do código 100/subcódigo 36008 ("Error validating
        // verification code") — nunca loga o code em si, só o tamanho, pra
        // comparar com o tamanho logado no servidor (whatsapp-cloud.ts:
        // "recebido pelo servidor" e "enviado à Meta"). Os 3 precisam bater.
        console.log(`[vexo:whatsapp-cloud] code recebido do FB.login — tamanho: ${code.length}`);
        void finish(code);
      },
      {
        config_id: configId,
        response_type: "code",
        override_default_response_type: true,
        // Embedded Signup v4: a versão vem da configuração (config_id) no
        // painel da Meta, não daqui; o retorno com WABA/número chega sempre
        // (por isso sem sessionInfoVersion, que era da v2).
        extras: {
          setup: {},
          // Coexistência: oferece usar o número que já está no app
          // WhatsApp Business (sem perder o app nem o histórico). A v4
          // continua pedindo isto para o fluxo de coexistência.
          featureType: "whatsapp_business_app_onboarding",
        },
      }
    );
  }

  const className =
    variant === "primary"
      ? "rounded-control bg-vexo-accent px-control-x py-control-y text-xs font-medium text-vexo-accentFg shadow-button hover:opacity-90 disabled:opacity-50"
      : "rounded-control border border-vexo-accent px-1.5 py-1 text-card font-medium text-vexo-accent hover:bg-vexo-accent/10 disabled:opacity-50";

  return (
    <div className="flex flex-col items-end gap-1">
      <button type="button" onClick={start} disabled={busy} className={className}>
        {busy ? "Conectando…" : label}
      </button>
      {error && <p className="max-w-xs text-right text-card text-vexo-error">{error}</p>}
    </div>
  );
}
