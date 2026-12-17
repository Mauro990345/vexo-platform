import { describe, expect, it, vi } from "vitest";
import {
  buildBriefingAddressLine,
  buildClinicUpdatesFromBriefing,
  formatPhoneInput,
  formatZip,
  getBriefingCopy,
  lookupZip,
  parseBriefingAddress,
  parseBriefingWhatsapps,
  parseAddressLine,
  sameWhatsappNumbers,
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

  it("WhatsApp: um na clínica, de 1 a 3 na loja, sem repetir", () => {
    expect(parseBriefingWhatsapps(["21998223038"], "CLINIC")).toEqual({ ok: true, numbers: ["(21) 99822-3038"] });
    expect(parseBriefingWhatsapps(["99822-3038"], "CLINIC").ok).toBe(false);
    expect(parseBriefingWhatsapps(["", ""], "STORE").ok).toBe(false);
    expect(parseBriefingWhatsapps(["(21) 99822-3038", "5521998223038", "11 3333-4444"], "STORE")).toEqual({
      ok: true,
      numbers: ["(21) 99822-3038", "(11) 3333-4444"],
    });
  });

  it("não sobrescreve o que o admin já preencheu", () => {
    const r = parseBriefingAddress(full, true);
    const address = r.ok ? r.address : null;
    const empty = { address: null, clientWhatsappNumber: null, ownerWhatsappNumbers: [] };
    expect(
      buildClinicUpdatesFromBriefing({ accountType: "STORE", clinic: empty, address, whatsapps: ["(21) 99822-3038", "(11) 3333-4444"] })
    ).toEqual({
      address: "Av. Paulista, 1578, Bela Vista, São Paulo - SP, 01310-200",
      ownerWhatsappNumbers: ["(21) 99822-3038", "(11) 3333-4444"],
    });
    expect(
      buildClinicUpdatesFromBriefing({
        accountType: "STORE",
        clinic: { address: "Rua X, 1", clientWhatsappNumber: null, ownerWhatsappNumbers: ["(11) 90000-0000"] },
        address,
        whatsapps: ["(21) 99822-3038"],
      })
    ).toEqual({});
    // Clínica: preenche o WhatsApp da clínica só se vazio; nunca a lista da Loja.
    expect(buildClinicUpdatesFromBriefing({ accountType: "CLINIC", clinic: empty, address: null, whatsapps: ["(21) 99822-3038"] })).toEqual({
      clientWhatsappNumber: "(21) 99822-3038",
    });
    expect(
      buildClinicUpdatesFromBriefing({
        accountType: "CLINIC",
        clinic: { ...empty, clientWhatsappNumber: "+55 11 90000-0000" },
        address: null,
        whatsapps: ["(21) 99822-3038"],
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

  it("endereço da conta volta para os campos (ida e volta), com e sem complemento", () => {
    for (const a of [
      { ...full, zip: "01310-200", state: "SP" },
      { ...full, zip: "01310-200", state: "SP", complement: "Sala 3, Bloco B" },
    ]) {
      const line = buildBriefingAddressLine({ ...a, complement: a.complement || null });
      expect(parseAddressLine(line)).toEqual(a);
    }
    expect(parseAddressLine("Rua sem formato")).toBeNull();
    expect(parseAddressLine(null)).toBeNull();
  });

  it("mesmos números: ignora o jeito de escrever, não a ordem", () => {
    expect(sameWhatsappNumbers(["(21) 99822-3038"], ["+55 21 99822-3038", ""])).toBe(true);
    expect(sameWhatsappNumbers(["(21) 99822-3038", "(11) 3333-4444"], ["(11) 3333-4444", "(21) 99822-3038"])).toBe(false);
  });
});
