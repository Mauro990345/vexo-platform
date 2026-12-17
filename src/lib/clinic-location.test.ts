import { describe, expect, it, vi } from "vitest";
import {
  buildClinicAddressMessage,
  buildClinicAddressCard,
  splitAddressForCard,
  encodeAddressCard,
  decodeAddressCard,
  buildWazeUrl,
  claimAddressMessage,
  isGoogleMapsUrl,
  clinicMapLinks,
} from "./clinic-location";

describe("isGoogleMapsUrl", () => {
  it.each([
    "https://maps.app.goo.gl/AbC123xyz",
    "https://goo.gl/maps/AbC123",
    "https://www.google.com/maps/place/MASP/@-23.56,-46.65,17z",
    "https://google.com.br/maps/search/?api=1&query=-23.5,-46.6",
    "https://maps.google.com/?q=-23.5,-46.6",
  ])("aceita %s", (url) => {
    expect(isGoogleMapsUrl(url)).toBe(true);
  });

  it.each([
    "https://waze.com/ul?ll=-23.5,-46.6",
    "https://www.google.com/search?q=clinica",
    "https://goo.gl/abc",
    "https://maps.app.goo.gl/",
    "https://evil.com/maps/place/x",
    "https://google.com.evil.com/maps/x",
    "maps.app.goo.gl/abc",
    "javascript:alert(1)",
    "",
  ])("recusa %s", (url) => {
    expect(isGoogleMapsUrl(url)).toBe(false);
  });
});

describe("mensagem", () => {
  it("Waze montado só pelas coordenadas, no formato pedido", () => {
    expect(buildWazeUrl({ lat: -23.5614143, lng: -46.6558819 })).toBe(
      // 6 casas decimais (~10 cm) — mais que isso é ruído.
      "https://waze.com/ul?ll=-23.561414,-46.655882&navigate=yes"
    );
  });

  it("plano B em texto: endereço + links curtos do VEXO (/m e /w)", () => {
    expect(
      buildClinicAddressMessage(
        {
          id: "clinic-1",
          address: "  Av. Paulista, 1578, Bela Vista, São Paulo - SP, 01310-200 ",
          googleMapsUrl: "https://maps.app.goo.gl/AbC123",
          googleMapsLat: -23.561414,
          googleMapsLng: -46.655881,
        },
        "https://vexoia.com.br"
      )
    ).toBe(
      "📍 Av. Paulista, 1578, Bela Vista, São Paulo - SP, 01310-200\n" +
        "Google Maps: https://vexoia.com.br/m/clinic-1\n" +
        "Waze: https://vexoia.com.br/w/clinic-1"
    );
  });

  it("sem APP_URL: cai pros links completos", () => {
    expect(
      buildClinicAddressMessage(
        { id: "c", address: "Rua A, 1", googleMapsUrl: "https://maps.app.goo.gl/x", googleMapsLat: -23.5, googleMapsLng: -46.6 },
        ""
      )
    ).toBe("📍 Rua A, 1\nGoogle Maps: https://maps.app.goo.gl/x\nWaze: https://waze.com/ul?ll=-23.5,-46.6&navigate=yes");
  });

  it("sem link nem coordenadas: Maps e Waze pela busca do endereço (com CEP)", () => {
    expect(
      buildClinicAddressMessage(
        { id: "c", address: "Rua A, 1, Centro, Niterói - RJ, 24020-000", googleMapsUrl: null, googleMapsLat: null, googleMapsLng: null },
        ""
      )
    ).toBe(
      "📍 Rua A, 1, Centro, Niterói - RJ, 24020-000\n" +
        "Google Maps: https://www.google.com/maps/search/?api=1&query=Rua%20A%2C%201%2C%20Centro%2C%20Niter%C3%B3i%20-%20RJ%2C%2024020-000\n" +
        "Waze: https://waze.com/ul?q=Rua%20A%2C%201%2C%20Centro%2C%20Niter%C3%B3i%20-%20RJ%2C%2024020-000&navigate=yes"
    );
  });

  it("link salvo sem coordenadas: Maps pelo link, Waze pela busca; sem endereço: nada", () => {
    expect(clinicMapLinks({ address: "Rua A, 1", googleMapsUrl: "https://maps.app.goo.gl/x", googleMapsLat: null, googleMapsLng: null })).toEqual({
      maps: "https://maps.app.goo.gl/x",
      waze: "https://waze.com/ul?q=Rua%20A%2C%201&navigate=yes",
    });
    expect(
      buildClinicAddressMessage({ id: "c", address: " ", googleMapsUrl: "https://maps.app.goo.gl/x", googleMapsLat: 1, googleMapsLng: 1 })
    ).toBeNull();
  });
});

describe("cartão do endereço (Instagram)", () => {
  const base = { id: "c", googleMapsUrl: "https://maps.app.goo.gl/x", googleMapsLat: -23.561414, googleMapsLng: -46.655881 };

  it("até 80 caracteres: endereço inteiro no título, botões Maps (link salvo) e Waze (coordenadas)", () => {
    const card = buildClinicAddressCard({ ...base, address: "Av. Paulista, 1578, Bela Vista, São Paulo - SP, 01310-200" })!;
    expect(card.title).toBe("Av. Paulista, 1578, Bela Vista, São Paulo - SP, 01310-200");
    expect(card.subtitle).toBeUndefined();
    expect(card.imageUrl).toBeUndefined();
    expect(card.buttons).toEqual([
      { title: "Abrir no Google Maps", url: "https://maps.app.goo.gl/x" },
      { title: "Abrir no Waze", url: "https://waze.com/ul?ll=-23.561414,-46.655881&navigate=yes" },
    ]);
    expect(card.buttons.every((b) => b.title.length <= 20)).toBe(true);
  });

  it("acima de 80: rua e número no título, o resto no subtítulo", () => {
    const address =
      "Avenida Brigadeiro Faria Lima, 3477, Conjunto 101, Itaim Bibi, São Paulo - SP, 04538-133, Brasil";
    expect(address.length).toBeGreaterThan(80);
    expect(splitAddressForCard(address)).toEqual({
      title: "Avenida Brigadeiro Faria Lima, 3477",
      subtitle: "Conjunto 101, Itaim Bibi, São Paulo - SP, 04538-133, Brasil",
    });
  });

  it("título e subtítulo nunca passam de 80", () => {
    const long = `${"Rua ".repeat(30)}, 10, ${"Bairro ".repeat(20)}`;
    const { title, subtitle } = splitAddressForCard(long);
    expect(title.length).toBeLessThanOrEqual(80);
    expect((subtitle ?? "").length).toBeLessThanOrEqual(80);
  });

  it("sem link salvo: cartão com os dois botões pela busca do endereço; sem endereço: sem cartão", () => {
    const card = buildClinicAddressCard({ id: "c", address: "Rua A, 1", googleMapsUrl: null, googleMapsLat: null, googleMapsLng: null })!;
    expect(card.buttons).toEqual([
      { title: "Abrir no Google Maps", url: "https://www.google.com/maps/search/?api=1&query=Rua%20A%2C%201" },
      { title: "Abrir no Waze", url: "https://waze.com/ul?q=Rua%20A%2C%201&navigate=yes" },
    ]);
    expect(buildClinicAddressCard({ ...base, address: null })).toBeNull();
  });

  it("encode/decode ida e volta; JSON inválido vira null", () => {
    const card = buildClinicAddressCard({ ...base, address: "Rua A, 1" })!;
    expect(decodeAddressCard(encodeAddressCard(card))).toEqual(card);
    expect(decodeAddressCard("x")).toBeNull();
  });
});

describe("claimAddressMessage", () => {
  const NOW = new Date("2026-12-14T15:00:00.000Z");

  function fakeDb(opts: {
    appointment: { addressMessageSentAt: Date | null; scheduleConfirmedAt: Date | null; status: string } | null;
    lastInboundAt: Date | null;
    sameMessageExists?: boolean;
    claimCount?: number;
  }) {
    const updateMany = vi.fn().mockResolvedValue({ count: opts.claimCount ?? 1 });
    const db = {
      appointment: { findUnique: vi.fn().mockResolvedValue(opts.appointment), updateMany },
      message: {
        findFirst: vi.fn().mockImplementation(async (args: { where: { direction: string } }) => {
          if (args.where.direction === "INBOUND") return opts.lastInboundAt ? { createdAt: opts.lastInboundAt } : null;
          return opts.sameMessageExists ? { id: "m-1" } : null;
        }),
      },
    };
    return { db: db as never, updateMany };
  }

  const PARAMS = { appointmentId: "appt-1", conversationId: "conv-1", content: "📍 Rua A, 1", now: NOW };
  const RECENT = new Date(NOW.getTime() - 60_000);

  it("primeira vez, dentro da janela: reivindica", async () => {
    const { db, updateMany } = fakeDb({
      appointment: { addressMessageSentAt: null, scheduleConfirmedAt: RECENT, status: "SCHEDULED" },
      lastInboundAt: RECENT,
    });
    expect(await claimAddressMessage(db, PARAMS)).toBe(true);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "appt-1", addressMessageSentAt: null },
      data: { addressMessageSentAt: NOW },
    });
  });

  it("já enviado pra este agendamento (sem remarcação depois): não reenvia", async () => {
    const { db } = fakeDb({
      appointment: { addressMessageSentAt: RECENT, scheduleConfirmedAt: new Date(RECENT.getTime() - 1000), status: "SCHEDULED" },
      lastInboundAt: RECENT,
    });
    expect(await claimAddressMessage(db, PARAMS)).toBe(false);
  });

  it("remarcado sem mudança de endereço: mesma mensagem já na conversa, não reenvia", async () => {
    const sentAt = new Date(NOW.getTime() - 3_600_000);
    const { db, updateMany } = fakeDb({
      appointment: { addressMessageSentAt: sentAt, scheduleConfirmedAt: RECENT, status: "SCHEDULED" },
      lastInboundAt: RECENT,
      sameMessageExists: true,
    });
    expect(await claimAddressMessage(db, PARAMS)).toBe(false);
    expect(updateMany).toHaveBeenCalledWith({ where: { id: "appt-1", addressMessageSentAt: sentAt }, data: { addressMessageSentAt: NOW } });
  });

  it("remarcado com endereço novo: volta a enviar", async () => {
    const sentAt = new Date(NOW.getTime() - 3_600_000);
    const { db } = fakeDb({
      appointment: { addressMessageSentAt: sentAt, scheduleConfirmedAt: RECENT, status: "SCHEDULED" },
      lastInboundAt: RECENT,
    });
    expect(await claimAddressMessage(db, PARAMS)).toBe(true);
  });

  it("fora da janela de 24h do Instagram, agendamento cancelado, ou outra chamada já reivindicou: não envia", async () => {
    const old = fakeDb({
      appointment: { addressMessageSentAt: null, scheduleConfirmedAt: RECENT, status: "SCHEDULED" },
      lastInboundAt: new Date(NOW.getTime() - 25 * 3_600_000),
    });
    expect(await claimAddressMessage(old.db, PARAMS)).toBe(false);

    const canceled = fakeDb({
      appointment: { addressMessageSentAt: null, scheduleConfirmedAt: RECENT, status: "CANCELED" },
      lastInboundAt: RECENT,
    });
    expect(await claimAddressMessage(canceled.db, PARAMS)).toBe(false);

    const race = fakeDb({
      appointment: { addressMessageSentAt: null, scheduleConfirmedAt: RECENT, status: "SCHEDULED" },
      lastInboundAt: RECENT,
      claimCount: 0,
    });
    expect(await claimAddressMessage(race.db, PARAMS)).toBe(false);
  });
});
