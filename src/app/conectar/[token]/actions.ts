"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { connectWhatsappCloudAccount, WhatsappCloudApiError, type EmbeddedSignupResult } from "@/lib/whatsapp-cloud";
import type { WhatsappCloudActionResult } from "@/app/crm/clinicas/actions";

// Igual a connectWhatsappCloudAction (CRM), mas pra página pública do link
// combinado: sem sessão — o token do ConnectionBundle é a autorização, e a
// conta é sempre a do bundle (bundle.clinicId, nunca um id vindo do
// navegador). Link vencido ou cancelado não conecta nada.
export async function connectWhatsappCloudFromBundleAction(
  token: string,
  input: EmbeddedSignupResult
): Promise<WhatsappCloudActionResult> {
  const bundle = await prisma.connectionBundle.findUnique({ where: { token }, select: { clinicId: true, expiresAt: true } });
  if (!bundle || bundle.expiresAt < new Date()) {
    return { ok: false, error: "Link inválido ou expirado. Peça um novo link ao VEXO." };
  }
  try {
    await connectWhatsappCloudAccount(bundle.clinicId, input);
    revalidatePath(`/conectar/${token}`);
    revalidatePath(`/crm/clinicas/${bundle.clinicId}/conexoes`);
    revalidatePath(`/crm/clinicas/${bundle.clinicId}/whatsapp-oficial`);
    return { ok: true };
  } catch (err) {
    console.error(
      "[vexo:whatsapp-cloud] Falha ao conectar (link combinado):",
      err,
      err instanceof WhatsappCloudApiError ? `\nResposta completa da Meta: ${err.rawBody}` : ""
    );
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
