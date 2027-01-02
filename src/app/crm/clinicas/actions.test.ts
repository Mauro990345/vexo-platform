import { describe, it, expect, vi, beforeEach } from "vitest";

const requireInternalSessionMock = vi.fn();
vi.mock("@/lib/session", () => ({
  requireInternalSession: (...args: unknown[]) => requireInternalSessionMock(...args),
}));

const toggleReactivationCardSentMock = vi.fn();
const sendReactivationWhatsAppMessageMock = vi.fn();
vi.mock("@/lib/reactivation", () => ({
  toggleReactivationCardSent: (...args: unknown[]) => toggleReactivationCardSentMock(...args),
  sendReactivationWhatsAppMessage: (...args: unknown[]) => sendReactivationWhatsAppMessageMock(...args),
  isValidReturnPeriodDays: () => true,
}));

const copyClinicConfigMock = vi.fn();
vi.mock("@/lib/copy-clinic-config", async () => ({
  ...(await vi.importActual<typeof import("@/lib/copy-clinic-config")>("@/lib/copy-clinic-config")),
  copyClinicConfig: (...args: unknown[]) => copyClinicConfigMock(...args),
}));
const clinicFindUniqueMock = vi.fn();
const clinicCreateMock = vi.fn();
const briefingLinkUpdateMock = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    clinic: {
      findUnique: (...args: unknown[]) => clinicFindUniqueMock(...args),
      create: (...args: unknown[]) => clinicCreateMock(...args),
    },
    briefingLink: {
      update: (...args: unknown[]) => briefingLinkUpdateMock(...args),
    },
  },
}));

const revalidatePathMock = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...args: unknown[]) => revalidatePathMock(...args) }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

import {
  toggleReactivationCardSentAction,
  sendReactivationWhatsAppMessageAction,
  createClinic,
  updateBriefingLinkNames,
} from "./actions";

// Pedido explícito (item 5): sessão INTERNAL_ADMIN/STAFF pode marcar os
// cards de QUALQUER clínica — sem a validação de clinicId que a versão
// CLIENT tem (ver toggleReactivationCardSentClientAction,
// dashboard/actions.test.ts) — só precisa de sessão interna.
describe("toggleReactivationCardSentAction", () => {
  beforeEach(() => {
    requireInternalSessionMock.mockReset();
    toggleReactivationCardSentMock.mockReset();
  });

  it("sessão interna: chama toggleReactivationCardSent sem checar a clínica dele mesmo", async () => {
    requireInternalSessionMock.mockResolvedValue({ user: { role: "INTERNAL_ADMIN" } });
    toggleReactivationCardSentMock.mockResolvedValue({ clinicId: "qualquer-clinica", sentAt: new Date() });

    await toggleReactivationCardSentAction("appt-1", 30);

    expect(toggleReactivationCardSentMock).toHaveBeenCalledWith("appt-1", 30);
  });

  it("sem sessão interna válida: requireInternalSession rejeita, nunca chega a chamar toggleReactivationCardSent", async () => {
    requireInternalSessionMock.mockRejectedValue(new Error("sem sessão"));

    await expect(toggleReactivationCardSentAction("appt-1", 30)).rejects.toThrow();
    expect(toggleReactivationCardSentMock).not.toHaveBeenCalled();
  });
});

// Mesmo padrão de permissão — ENVIO de verdade do WhatsApp, sessão
// interna pode mandar pelo card de qualquer clínica (pedido explícito).
describe("sendReactivationWhatsAppMessageAction", () => {
  beforeEach(() => {
    requireInternalSessionMock.mockReset();
    sendReactivationWhatsAppMessageMock.mockReset();
  });

  it("sessão interna: chama sendReactivationWhatsAppMessage sem checar a clínica dele mesmo, e devolve o resultado", async () => {
    requireInternalSessionMock.mockResolvedValue({ user: { role: "INTERNAL_ADMIN" } });
    sendReactivationWhatsAppMessageMock.mockResolvedValue({ ok: true, alreadySent: false, clinicId: "qualquer-clinica" });

    const result = await sendReactivationWhatsAppMessageAction("appt-1", 90);

    expect(sendReactivationWhatsAppMessageMock).toHaveBeenCalledWith("appt-1", 90);
    expect(result).toEqual({ ok: true, alreadySent: false, clinicId: "qualquer-clinica" });
  });

  it("sem sessão interna válida: requireInternalSession rejeita, nunca chega a chamar sendReactivationWhatsAppMessage", async () => {
    requireInternalSessionMock.mockRejectedValue(new Error("sem sessão"));

    await expect(sendReactivationWhatsAppMessageAction("appt-1", 90)).rejects.toThrow();
    expect(sendReactivationWhatsAppMessageMock).not.toHaveBeenCalled();
  });
});

function newClinicForm(fields: Record<string, string>): FormData {
  const formData = new FormData();
  for (const [key, value] of Object.entries(fields)) formData.set(key, value);
  return formData;
}

// Snapshot opcional ao criar clínica (pedido explícito, item 1) — ver
// comentário grande em createClinic, actions.ts, pra lista completa do
// que é/não é copiado.
describe("createClinic — snapshot opcional (\"Copiar configurações de:\")", () => {
  beforeEach(() => {
    requireInternalSessionMock.mockReset();
    clinicFindUniqueMock.mockReset();
    clinicCreateMock.mockReset();
    copyClinicConfigMock.mockReset();
    requireInternalSessionMock.mockResolvedValue({ user: { role: "INTERNAL_ADMIN" } });
    clinicCreateMock.mockResolvedValue({ id: "clinic-new" });
  });

  it('sem "copyFromClinicId" (padrão "Nenhuma"): nasce só com o default de sempre, nunca consulta outra clínica', async () => {
    await createClinic(newClinicForm({ name: "Clínica Nova" }));

    expect(clinicFindUniqueMock).not.toHaveBeenCalled();
    const data = clinicCreateMock.mock.calls[0]![0].data;
    expect(data.reminderConfig).toEqual({ create: {} });
    expect(data.aiSystemPrompt).toBeUndefined();
    expect(data.firstBandDelaySeconds).toBeUndefined();
    expect(data.reactivationConfig).toBeUndefined();
    expect(data.hotLeadConfig).toBeUndefined();
  });

  it("com origem escolhida: cria a conta e copia só as caixas marcadas", async () => {
    clinicFindUniqueMock.mockResolvedValue({ id: "clinic-origem" });

    await createClinic(newClinicForm({ name: "Clínica Nova", copyFromClinicId: "clinic-origem", copyAgent: "on" }));

    expect(copyClinicConfigMock).toHaveBeenCalledWith("clinic-origem", "clinic-new", { briefing: false, agent: true, automations: false });
  });

  it("clínica de origem não existe mais (corrida rara): cai no comportamento padrão, sem erro", async () => {
    clinicFindUniqueMock.mockResolvedValue(null);
    await createClinic(newClinicForm({ name: "Clínica Nova", copyFromClinicId: "clinic-sumiu", copyAgent: "on" }));
    expect(copyClinicConfigMock).not.toHaveBeenCalled();
  });

  it("nome em branco: lança erro antes de consultar ou criar qualquer coisa", async () => {
    await expect(createClinic(newClinicForm({ name: "   " }))).rejects.toThrow("Nome da clínica é obrigatório.");
    expect(clinicFindUniqueMock).not.toHaveBeenCalled();
    expect(clinicCreateMock).not.toHaveBeenCalled();
  });
});

// Pedido explícito: editar os dois nomes do BriefingLink já existente (sem
// revogar/gerar token novo — ver comentário grande na própria função,
// actions.ts) — mesmo link/URL, as respostas já enviadas continuam
// intactas, só os dois campos de texto mudam.
describe("updateBriefingLinkNames", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireInternalSessionMock.mockResolvedValue({ user: { role: "INTERNAL_ADMIN" } });
  });

  it("atualiza os dois nomes (com trim) do BriefingLink já existente, pelo clinicId — nunca mexe no token", async () => {
    briefingLinkUpdateMock.mockResolvedValue({});

    const result = await updateBriefingLinkNames("clinic-1", "  Dra. Juliana Souza  ", "  Clínica Demo VEXO  ");

    expect(briefingLinkUpdateMock).toHaveBeenCalledWith({
      where: { clinicId: "clinic-1" },
      data: { clientDisplayName: "Dra. Juliana Souza", clinicDisplayName: "Clínica Demo VEXO" },
    });
    expect(result).toEqual({ clientDisplayName: "Dra. Juliana Souza", clinicDisplayName: "Clínica Demo VEXO" });
    expect(revalidatePathMock).toHaveBeenCalledWith("/crm/clinicas/clinic-1/briefing");
  });

  it("nome do cliente em branco: lança erro antes de atualizar qualquer coisa", async () => {
    await expect(updateBriefingLinkNames("clinic-1", "   ", "Clínica Demo VEXO")).rejects.toThrow(
      "Informe o nome do cliente e o nome da clínica."
    );
    expect(briefingLinkUpdateMock).not.toHaveBeenCalled();
  });

  it("nome da clínica em branco: lança erro antes de atualizar qualquer coisa", async () => {
    await expect(updateBriefingLinkNames("clinic-1", "Dra. Juliana", "   ")).rejects.toThrow(
      "Informe o nome do cliente e o nome da clínica."
    );
    expect(briefingLinkUpdateMock).not.toHaveBeenCalled();
  });

  it("exige sessão interna", async () => {
    briefingLinkUpdateMock.mockResolvedValue({});
    await updateBriefingLinkNames("clinic-1", "Dra. Juliana", "Clínica Demo VEXO");
    expect(requireInternalSessionMock).toHaveBeenCalled();
  });
});
