"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import {
  briefingAddressColumns,
  buildClinicUpdatesFromBriefing,
  parseBriefingAddress,
  parseBriefingAnswers,
  parseBriefingWhatsapps,
  type BriefingFormInput,
} from "@/lib/briefing";

// Página pública (/briefing/[token]) — SEM requireInternalSession, de
// propósito: quem preenche é o cliente final, sem login nenhum (mesmo
// espírito de /conectar/[token] e /acesso/[token]). A validação de acesso
// aqui é o próprio token: só grava se existir um BriefingLink com esse
// token, apontando pra uma clínica ativa — nunca confia em nada vindo do
// cliente além do texto das respostas em si.
export type { BriefingFormInput };

// Upsert por clinicId (não por token/BriefingLink) — reenvio do mesmo
// link SOBRESCREVE a resposta anterior, sem histórico (ver comentário no
// schema, model Briefing): só a última importa.
export async function submitBriefing(
  token: string,
  input: BriefingFormInput
): Promise<{ ok: true } | { ok: false; error: string }> {
  const link = await prisma.briefingLink.findUnique({
    where: { token },
    select: {
      clinicId: true,
      clinic: { select: { active: true, accountType: true, address: true, clientWhatsappNumber: true, ownerWhatsappNumbers: true } },
    },
  });
  if (!link || !link.clinic.active) {
    return { ok: false, error: "Este link não é mais válido. Peça um link novo." };
  }

  const accountType = link.clinic.accountType;
  const answers = parseBriefingAnswers(input, accountType);
  if (!answers.ok) return { ok: false, error: answers.error };
  const addressResult = parseBriefingAddress(input.address, accountType === "CLINIC");
  if (!addressResult.ok) return { ok: false, error: addressResult.error };
  const whatsappResult = parseBriefingWhatsapps(input.whatsapps, accountType);
  if (!whatsappResult.ok) return { ok: false, error: whatsappResult.error };
  const address = addressResult.address;

  const data = {
    ...answers.data,
    ...briefingAddressColumns(address),
    contactWhatsapps: whatsappResult.numbers,
    copied: false,
  };

  // Endereço e WhatsApp(s) vão também para a conta — só nos campos ainda
  // vazios (ver buildClinicUpdatesFromBriefing).
  const clinicUpdates = buildClinicUpdatesFromBriefing({
    accountType,
    clinic: link.clinic,
    address,
    whatsapps: whatsappResult.numbers,
  });

  await prisma.$transaction([
    prisma.briefing.upsert({
      where: { clinicId: link.clinicId },
      create: { clinicId: link.clinicId, ...data },
      update: data,
    }),
    ...(Object.keys(clinicUpdates).length > 0
      ? [prisma.clinic.update({ where: { id: link.clinicId }, data: clinicUpdates })]
      : []),
  ]);

  revalidatePath(`/crm/clinicas/${link.clinicId}/briefing`);
  return { ok: true };
}
