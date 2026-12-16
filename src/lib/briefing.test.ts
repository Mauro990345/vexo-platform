import { describe, expect, it, vi } from "vitest";
import {
  buildBriefingAddressLine,
  buildClinicUpdatesFromBriefing,
  formatPhoneInput,
  formatZip,
  getBriefingCopy,
  lookupZip,
  parseBriefingAddress,
  parseBriefingWhatsapp,
} from "./briefing";

const full = {
  zip: "01310200",
  street: "Av. Paulista",
  number: "1578",
  complement: "",
  district: "Bela Vista",
  city: "São Paulo",
  state: "sp",
};
const blank = { zip: "", street: "", number: "", complement: "", district: "", city: "", state: "" };

describe("briefing", () => {
  it("máscaras de CEP e WhatsApp", () => {
    expect(formatZip("01310200")).toBe("01310-200");
    expect(formatPhoneInput("21998223038")).toBe("(21) 99822-3038");
    expect(formatPhoneInput("2138223038")).toBe("(21) 3822-3038");
  });

  it("endereço: obrigatório na clínica, opcional na loja", () => {
    expect(parseBriefingAddress(blank, true)).toEqual({ ok: false, error: "Informe um CEP válido (8 números)." });
    expect(parseBriefingAddress(blank, false)).toEqual({ ok: true, address: null });
    expect(parseBriefingAddress({ ...blank, zip: "01310-200" }, false).ok).toBe(false);
    expect(parseBriefingAddress({ ...full, state: "XX" }, true)).toEqual({ ok: false, error: "Escolha o estado (UF)." });
    const r = parseBriefingAddress(full, true);
    expect(r.ok && r.address && buildBriefingAddressLine(r.address)).toBe(
      "Av. Paulista, 1578, Bela Vista, São Paulo - SP, 01310-200"
    );
  });

  it("WhatsApp brasileiro com DDD", () => {
    expect(parseBriefingWhatsapp("(21) 99822-3038").ok).toBe(true);
    expect(parseBriefingWhatsapp("99822-3038").ok).toBe(false);
  });

  it("não sobrescreve o que o admin já preencheu", () => {
    const r = parseBriefingAddress(full, true);
    const address = r.ok ? r.address : null;
    expect(
      buildClinicUpdatesFromBriefing({
        accountType: "STORE",
        clinic: { address: null, ownerWhatsappNumber: null },
        address,
        whatsappDisplay: "(21) 99822-3038",
      })
    ).toEqual({ address: "Av. Paulista, 1578, Bela Vista, São Paulo - SP, 01310-200", ownerWhatsappNumber: "(21) 99822-3038" });
    expect(
      buildClinicUpdatesFromBriefing({
        accountType: "STORE",
        clinic: { address: "Rua X, 1", ownerWhatsappNumber: "(11) 90000-0000" },
        address,
        whatsappDisplay: "(21) 99822-3038",
      })
    ).toEqual({});
    // Clínica: WhatsApp não vira número de transferência.
    expect(
      buildClinicUpdatesFromBriefing({
        accountType: "CLINIC",
        clinic: { address: null, ownerWhatsappNumber: null },
        address: null,
        whatsappDisplay: "(21) 99822-3038",
      })
    ).toEqual({});
  });

  it("textos da loja não falam de clínica", () => {
    const text = JSON.stringify(getBriefingCopy("STORE")).toLowerCase();
    for (const word of ["clínica", "procedimento", "consulta", "paciente", "agenda", "secretária"]) {
      expect(text).not.toContain(word);
    }
  });

  it("ViaCEP: preenche quando acha, null quando falha", async () => {
    const ok = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ logradouro: "Av. Paulista", bairro: "Bela Vista", localidade: "São Paulo", uf: "SP" }),
    });
    expect(await lookupZip("01310-200", ok as unknown as typeof fetch)).toEqual({
      street: "Av. Paulista",
      district: "Bela Vista",
      city: "São Paulo",
      state: "SP",
    });
    const notFound = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ erro: true }) });
    expect(await lookupZip("00000000", notFound as unknown as typeof fetch)).toBeNull();
    const broken = vi.fn().mockRejectedValue(new Error("offline"));
    expect(await lookupZip("01310200", broken as unknown as typeof fetch)).toBeNull();
  });
});
