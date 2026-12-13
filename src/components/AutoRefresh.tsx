"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

// Sem componente visível — re-busca os dados da página (Server Component)
// a cada `seconds` enquanto a aba está visível. Criado pra tela do WhatsApp
// oficial: mensagem que chega pelo webhook aparece sozinha na lista, sem
// recarregar (útil no vídeo do App Review).
export function AutoRefresh({ seconds = 5 }: { seconds?: number }) {
  const router = useRouter();

  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, seconds * 1000);
    return () => window.clearInterval(id);
  }, [router, seconds]);

  return null;
}
