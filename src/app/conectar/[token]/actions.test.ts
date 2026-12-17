import { describe, it, expect, vi, beforeEach } from "vitest";

const findUnique = vi.fn();
const connectWhatsappCloudAccount = vi.fn();
vi.mock("@/lib/prisma", () => ({ prisma: { connectionBundle: { findUnique: (...a: unknown[]) => findUnique(...a) } } }));
vi.mock("@/lib/whatsapp-cloud", () => ({
  connectWhatsappCloudAccount: (...a: unknown[]) => connectWhatsappCloudAccount(...a),
  WhatsappCloudApiError: class extends Error {},
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { connectWhatsappCloudFromBundleAction } from "./actions";

const input = { code: "abc", wabaId: "1", phoneNumberId: "2", businessId: "3", finishEvent: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING" };

beforeEach(() => {
  findUnique.mockReset();
  connectWhatsappCloudAccount.mockReset();
});

describe("connectWhatsappCloudFromBundleAction (link combinado, sem sessão)", () => {
  it("grava na conta dona do link", async () => {
    findUnique.mockResolvedValue({ clinicId: "clinic-do-link", expiresAt: new Date(Date.now() + 60_000) });
    expect(await connectWhatsappCloudFromBundleAction("tok", input)).toEqual({ ok: true });
    expect(connectWhatsappCloudAccount).toHaveBeenCalledWith("clinic-do-link", input);
  });

  it("link inexistente ou vencido não conecta nada", async () => {
    findUnique.mockResolvedValueOnce(null);
    expect((await connectWhatsappCloudFromBundleAction("x", input)).ok).toBe(false);
    findUnique.mockResolvedValueOnce({ clinicId: "c", expiresAt: new Date(Date.now() - 1) });
    expect((await connectWhatsappCloudFromBundleAction("x", input)).ok).toBe(false);
    expect(connectWhatsappCloudAccount).not.toHaveBeenCalled();
  });

  it("erro da Meta volta como mensagem, sem quebrar a página", async () => {
    findUnique.mockResolvedValue({ clinicId: "c", expiresAt: new Date(Date.now() + 60_000) });
    connectWhatsappCloudAccount.mockRejectedValue(new Error("Código inválido"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await connectWhatsappCloudFromBundleAction("tok", input)).toEqual({ ok: false, error: "Código inválido" });
  });
});
