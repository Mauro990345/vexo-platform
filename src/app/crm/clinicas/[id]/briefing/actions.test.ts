import { beforeEach, describe, expect, it, vi } from "vitest";

const clinicFindUnique = vi.fn();
const briefingUpdate = vi.fn((args: unknown) => ({ briefingUpdate: args }));
const clinicUpdate = vi.fn((args: unknown) => ({ clinicUpdate: args }));
const transaction = vi.fn();
const requireInternalSession = vi.fn();

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireInternalSession: () => requireInternalSession() }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    clinic: { findUnique: (a: unknown) => clinicFindUnique(a), update: (a: unknown) => clinicUpdate(a) },
    briefing: { update: (a: unknown) => briefingUpdate(a) },
    $transaction: (ops: unknown) => transaction(ops),
  },
}));

import { updateBriefingByAdmin } from "./actions";

const input = {
  flagshipService: "Botox",
  currentlyAdvertises: false,
  advertisingMonthlySpend: "",
  revenueRange: "UNDER_20K" as const,
  whatTried: "Panfleto",
  hasSecretary: true,
  aiPersonaName: "Ana",
  competitorInstagram1: "",
  competitorInstagram2: "",
  vexoGoal: "REDUCE_NO_SHOW" as const,
  vexoGoalOther: "",
  averageTicket: "R$ 800",
  address: { zip: "01310-200", street: "Av. Paulista", number: "1578", complement: "", district: "Bela Vista", city: "São Paulo", state: "SP" },
  whatsapps: ["(21) 99822-3038"],
};

describe("updateBriefingByAdmin", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clinicFindUnique.mockResolvedValue({ accountType: "CLINIC", briefing: { id: "b1" } });
  });

  it("só respostas: não mexe em endereço nem WhatsApp da conta", async () => {
    expect(await updateBriefingByAdmin("c1", input, { address: false, whatsapps: false })).toEqual({ ok: true });
    expect(clinicUpdate).not.toHaveBeenCalled();
    const data = (briefingUpdate.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
    expect(data.flagshipService).toBe("Botox");
    expect(data).not.toHaveProperty("addressStreet");
    expect(data).not.toHaveProperty("contactWhatsapps");
  });

  it("Clínica: endereço e WhatsApp editados vão para a conta (mesmos campos de Automações)", async () => {
    await updateBriefingByAdmin("c1", input, { address: true, whatsapps: true });
    expect(clinicUpdate).toHaveBeenCalledWith({
      where: { id: "c1" },
      data: {
        address: "Av. Paulista, 1578, Bela Vista, São Paulo - SP, 01310-200",
        clientWhatsappNumber: "(21) 99822-3038",
      },
    });
  });

  it("Loja: lista de números sem repetir vai para ownerWhatsappNumbers", async () => {
    clinicFindUnique.mockResolvedValue({ accountType: "STORE", briefing: { id: "b1" } });
    await updateBriefingByAdmin(
      "c1",
      { ...input, vexoGoal: "SELL_MORE", whatsapps: ["(21) 99822-3038", "+55 21 99822-3038", "(11) 3333-4444"] },
      { address: false, whatsapps: true }
    );
    expect(clinicUpdate).toHaveBeenCalledWith({
      where: { id: "c1" },
      data: { ownerWhatsappNumbers: ["(21) 99822-3038", "(11) 3333-4444"] },
    });
  });

  it("valor inválido ou briefing inexistente: não grava nada", async () => {
    expect(await updateBriefingByAdmin("c1", { ...input, whatsapps: ["123"] }, { address: false, whatsapps: true })).toEqual({
      ok: false,
      error: "Informe um WhatsApp válido, com DDD.",
    });
    clinicFindUnique.mockResolvedValue({ accountType: "CLINIC", briefing: null });
    expect((await updateBriefingByAdmin("c1", input, { address: false, whatsapps: false })).ok).toBe(false);
    expect(transaction).not.toHaveBeenCalled();
  });

  it("bloqueia quem não é admin (Revisor)", async () => {
    requireInternalSession.mockRejectedValueOnce(new Error("NEXT_NOT_FOUND"));
    await expect(updateBriefingByAdmin("c1", input, { address: false, whatsapps: false })).rejects.toThrow();
    expect(transaction).not.toHaveBeenCalled();
  });
});
