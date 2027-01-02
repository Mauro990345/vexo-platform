import { prisma } from "@/lib/prisma";

// "Copiar de outra conta": lista EXPLÍCITA do que cada caixa copia. Campo novo
// numa dessas telas precisa entrar aqui. Nunca: nome, tipo, endereço,
// telefones, Briefing (respostas de cada clínica), conexões, leads/conversas/agendamentos, nem mídia da conta de
// origem (vídeo de apresentação, áudio do orçamento, fotos), que a identifica.
export type CopyParts = { agent: boolean; automations: boolean };

export function readCopyParts(formData: FormData): CopyParts {
  return {
    agent: formData.get("copyAgent") === "on",
    automations: formData.get("copyAutomations") === "on",
  };
}

const AGENT_FIELDS = {
  aiSystemPrompt: true,
  firstBandDelaySeconds: true,
  confirmationVideoEnabled: true,
  confirmationVideoCaption: true,
  confirmationVideoCaptionEnabled: true,
  attendanceTipMessage: true,
  attendanceTipEnabled: true,
  attendanceFinalMessage: true,
  attendanceFinalEnabled: true,
} as const;

// Os padrões do schema, pra origem que nunca salvou a configuração.
const REACTIVATION_DEFAULTS = { availablePeriods: [30, 60, 90, 120, 150, 180, 210, 240, 270], defaultPeriods: [30, 60], dailyWhatsappLimit: 15 };
const HOT_LEAD_DEFAULTS = { dailyLimit: 5 };

export async function copyClinicConfig(fromClinicId: string, toClinicId: string, parts: CopyParts): Promise<void> {
  if (fromClinicId === toClinicId) throw new Error("Escolha uma conta diferente.");
  const source = await prisma.clinic.findUnique({
    where: { id: fromClinicId },
    select: {
      ...AGENT_FIELDS,
      fullFaceBonusEnabled: true,
      reminderConfig: { select: { firstMessageTemplate: true, secondMessageTemplate: true } },
      reactivationConfig: { select: { availablePeriods: true, defaultPeriods: true, dailyWhatsappLimit: true } },
      hotLeadConfig: { select: { dailyLimit: true } },
    },
  });
  if (!source) throw new Error("A conta de origem não existe mais.");
  const { reminderConfig, reactivationConfig, hotLeadConfig, fullFaceBonusEnabled, ...agent } = source;

  const clinicData = { ...(parts.agent ? agent : {}), ...(parts.automations ? { fullFaceBonusEnabled } : {}) };
  const reminders = reminderConfig ?? { firstMessageTemplate: null, secondMessageTemplate: null };
  const reactivation = reactivationConfig ?? REACTIVATION_DEFAULTS;
  const hotLead = hotLeadConfig ?? HOT_LEAD_DEFAULTS;
  const clinicId = toClinicId;

  await prisma.$transaction([
    ...(Object.keys(clinicData).length ? [prisma.clinic.update({ where: { id: clinicId }, data: clinicData })] : []),
    ...(parts.automations
      ? [
          prisma.reminderConfig.upsert({ where: { clinicId }, create: { clinicId, ...reminders }, update: reminders }),
          prisma.reactivationConfig.upsert({ where: { clinicId }, create: { clinicId, ...reactivation }, update: reactivation }),
          prisma.hotLeadConfig.upsert({ where: { clinicId }, create: { clinicId, ...hotLead }, update: hotLead }),
        ]
      : []),
  ]);
}
