"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import type { BriefingRevenueRange, BriefingVexoGoal } from "@prisma/client";
import {
  buildClinicUpdatesFromBriefing,
  getBriefingCopy,
  parseBriefingAddress,
  parseBriefingWhatsapp,
  type BriefingAddressInput,
} from "@/lib/briefing";

// Página pública (/briefing/[token]) — SEM requireInternalSession, de
// propósito: quem preenche é o cliente final, sem login nenhum (mesmo
// espírito de /conectar/[token] e /acesso/[token]). A validação de acesso
// aqui é o próprio token: só grava se existir um BriefingLink com esse
// token, apontando pra uma clínica ativa — nunca confia em nada vindo do
// cliente além do texto das respostas em si.
export type BriefingFormInput = {
  flagshipService: string;
  currentlyAdvertises: boolean;
  advertisingMonthlySpend: string;
  revenueRange: BriefingRevenueRange;
  whatTried: string;
  hasSecretary: boolean;
  aiPersonaName: string;
  competitorInstagram1: string;
  competitorInstagram2: string;
  vexoGoal: BriefingVexoGoal;
  vexoGoalOther: string;
  averageTicket: string;
  address: BriefingAddressInput;
  whatsapp: string;
};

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
      clinic: { select: { active: true, accountType: true, address: true, ownerWhatsappNumber: true } },
    },
  });
  if (!link || !link.clinic.active) {
    return { ok: false, error: "Este link não é mais válido. Peça um link novo." };
  }

  const flagshipService = input.flagshipService.trim();
  const whatTried = input.whatTried.trim();
  const aiPersonaName = input.aiPersonaName.trim();
  const averageTicket = input.averageTicket.trim();
  if (!flagshipService || !whatTried || !aiPersonaName || !averageTicket) {
    return { ok: false, error: "Preencha todas as perguntas obrigatórias antes de enviar." };
  }
  if (input.vexoGoal === "OTHER" && !input.vexoGoalOther.trim()) {
    return { ok: false, error: "Descreva qual é o objetivo principal com a VEXO." };
  }
  // Objetivo precisa ser um dos da versão desta conta (Clínica ou Loja).
  const accountType = link.clinic.accountType;
  if (!getBriefingCopy(accountType).goals.some((g) => g.value === input.vexoGoal)) {
    return { ok: false, error: "Escolha o objetivo principal com a VEXO." };
  }
  const addressResult = parseBriefingAddress(input.address, accountType === "CLINIC");
  if (!addressResult.ok) return { ok: false, error: addressResult.error };
  const whatsappResult = parseBriefingWhatsapp(input.whatsapp);
  if (!whatsappResult.ok) return { ok: false, error: whatsappResult.error };
  const address = addressResult.address;

  const data = {
    flagshipService,
    currentlyAdvertises: input.currentlyAdvertises,
    advertisingMonthlySpend: input.currentlyAdvertises ? input.advertisingMonthlySpend.trim() || null : null,
    revenueRange: input.revenueRange,
    whatTried,
    hasSecretary: input.hasSecretary,
    aiPersonaName,
    competitorInstagram1: input.competitorInstagram1.trim() || null,
    competitorInstagram2: input.competitorInstagram2.trim() || null,
    vexoGoal: input.vexoGoal,
    vexoGoalOther: input.vexoGoal === "OTHER" ? input.vexoGoalOther.trim() || null : null,
    averageTicket,
    addressZip: address?.zip ?? null,
    addressStreet: address?.street ?? null,
    addressNumber: address?.number ?? null,
    addressComplement: address?.complement ?? null,
    addressDistrict: address?.district ?? null,
    addressCity: address?.city ?? null,
    addressState: address?.state ?? null,
    contactWhatsapp: whatsappResult.display,
  };

  // Endereço (cartão de Maps/Waze) e, na Loja, o WhatsApp de transferência
  // vão também para a conta — só nos campos ainda vazios.
  const clinicUpdates = buildClinicUpdatesFromBriefing({
    accountType,
    clinic: { address: link.clinic.address, ownerWhatsappNumber: link.clinic.ownerWhatsappNumber },
    address,
    whatsappDisplay: whatsappResult.display,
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
