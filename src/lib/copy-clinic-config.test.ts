import { describe, it, expect, vi, beforeEach } from "vitest";

const db = vi.hoisted(() => ({
  clinic: { findUnique: vi.fn(), update: vi.fn() },
  briefing: { upsert: vi.fn() },
  reminderConfig: { upsert: vi.fn() },
  reactivationConfig: { upsert: vi.fn() },
  hotLeadConfig: { upsert: vi.fn() },
  $transaction: vi.fn(async (ops: unknown[]) => Promise.all(ops)),
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import { copyClinicConfig } from "./copy-clinic-config";

const source = {
  aiSystemPrompt: "Prompt",
  attendanceTipMessage: "Café",
  fullFaceBonusEnabled: true,
  briefing: { flagshipService: "Botox" },
  reminderConfig: null,
  reactivationConfig: null,
  hotLeadConfig: { dailyLimit: 8 },
};

describe("copyClinicConfig", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.clinic.findUnique.mockResolvedValue(source);
  });

  it("só a parte marcada é gravada", async () => {
    await copyClinicConfig("a", "b", { briefing: false, agent: true, automations: false });
    expect(db.clinic.update).toHaveBeenCalledWith({ where: { id: "b" }, data: { aiSystemPrompt: "Prompt", attendanceTipMessage: "Café" } });
    expect(db.briefing.upsert).not.toHaveBeenCalled();
    expect(db.reminderConfig.upsert).not.toHaveBeenCalled();
  });

  it("nunca pede nem grava identificação, telefones ou mídia da origem", async () => {
    await copyClinicConfig("a", "b", { briefing: true, agent: true, automations: true });
    const select = JSON.stringify(db.clinic.findUnique.mock.calls[0]![0].select);
    for (const field of ["name", "slug", "address", "accountType", "Whatsapp\\w*Number", "contactWhatsapps", "confirmationVideoUrl", "budgetAudioUrl"]) {
      expect(select).not.toMatch(new RegExp(`"\\w*${field}\\w*":true`, field === "Whatsapp\\w*Number" ? "i" : ""));
    }
    expect(db.hotLeadConfig.upsert.mock.calls[0]![0].update).toEqual({ dailyLimit: 8 });
  });

  it("briefing copiado é marcado (o link público não mostra)", async () => {
    await copyClinicConfig("a", "b", { briefing: true, agent: false, automations: false });
    expect(db.briefing.upsert.mock.calls[0]![0]).toMatchObject({ create: { copied: true }, update: { copied: true } });
  });

  it("recusa copiar a conta nela mesma", async () => {
    await expect(copyClinicConfig("a", "a", { briefing: true, agent: true, automations: true })).rejects.toThrow();
  });
});
