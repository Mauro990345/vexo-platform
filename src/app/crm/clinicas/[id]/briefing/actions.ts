"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireInternalSession } from "@/lib/session";
import {
  briefingAddressColumns,
  buildBriefingAddressLine,
  parseBriefingAddress,
  parseBriefingAnswers,
  parseBriefingWhatsapps,
  type BriefingFormInput,
} from "@/lib/briefing";

// Correção das respostas do briefing pelo admin (aba Briefing). Mesmas
// regras do formulário público. Endereço e WhatsApp só são gravados quando o
// admin os mudou (`changes`) e, nesse caso, vão direto para a conta — o mesmo
// dado da aba Automações — além do registro do briefing. Revisor nunca passa
// (requireInternalSession).
export async function updateBriefingByAdmin(
  clinicId: string,
  input: BriefingFormInput,
  changes: { address: boolean; whatsapps: boolean }
): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireInternalSession();

  const clinic = await prisma.clinic.findUnique({
    where: { id: clinicId },
    select: { accountType: true, briefing: { select: { id: true } } },
  });
  if (!clinic?.briefing) return { ok: false, error: "Esta conta ainda não respondeu o briefing." };
  const accountType = clinic.accountType;

  const answers = parseBriefingAnswers(input, accountType);
  if (!answers.ok) return answers;

  const briefingData: Record<string, unknown> = { ...answers.data };
  const clinicData: { address?: string | null; clientWhatsappNumber?: string; ownerWhatsappNumbers?: string[] } = {};

  if (changes.address) {
    const parsed = parseBriefingAddress(input.address, accountType === "CLINIC");
    if (!parsed.ok) return parsed;
    Object.assign(briefingData, briefingAddressColumns(parsed.address));
    clinicData.address = parsed.address ? buildBriefingAddressLine(parsed.address) : null;
  }
  if (changes.whatsapps) {
    const parsed = parseBriefingWhatsapps(input.whatsapps, accountType);
    if (!parsed.ok) return parsed;
    briefingData.contactWhatsapps = parsed.numbers;
    if (accountType === "STORE") clinicData.ownerWhatsappNumbers = parsed.numbers;
    else clinicData.clientWhatsappNumber = parsed.numbers[0];
  }

  await prisma.$transaction([
    prisma.briefing.update({ where: { clinicId }, data: briefingData }),
    ...(Object.keys(clinicData).length ? [prisma.clinic.update({ where: { id: clinicId }, data: clinicData })] : []),
  ]);

  revalidatePath(`/crm/clinicas/${clinicId}/briefing`);
  revalidatePath(`/crm/clinicas/${clinicId}/automacoes`);
  return { ok: true };
}
