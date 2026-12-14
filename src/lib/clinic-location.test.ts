import { describe, expect, it, vi } from "vitest";
import {
  buildClinicAddressMessage,
  buildClinicAddressCard,
  splitAddressForCard,
  encodeAddressCard,
  decodeAddressCard,
  buildWazeUrl,
  claimAddressMessage,
  extractCoordinatesFromMapsUrl,
  isGoogleMapsUrl,
  resolveGoogleMapsCoordinates,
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

describe("extractCoordinatesFromMapsUrl", () => {
  it("prefere o pino exato (!3d/!4d) ao centro do mapa (@)", () => {
    const url =
      "https://www.google.com/maps/place/MASP/@-23.5610000,-46.6580000,17z/data=!3m1!4b1!4m6!3m5!1s0x94ce59c8da0aa315:0xd59f9431f2c9776a!8m2!3d-23.5614143!4d-46.6558819!16zL20vMDJ4bTRm";
    expect(extractCoordinatesFromMapsUrl(url)).toEqual({ lat: -23.5614143, lng: -46.6558819 });
  });

  it("lê coordenadas de query/q/ll", () => {
    expect(extractCoordinatesFromMapsUrl("https://www.google.com/maps/search/?api=1&query=-23.561414,-46.655881")).toEqual({
      lat: -23.561414,
      lng: -46.655881,
    });
    expect(extractCoordinatesFromMapsUrl("https://maps.google.com/?q=-22.9,-43.2")).toEqual({ lat: -22.9, lng: -43.2 });
    expect(extractCoordinatesFromMapsUrl("https://maps.google.com/?ll=-22.9,-43.2&z=15")).toEqual({ lat: -22.9, lng: -43.2 });
  });

  it("lê coordenadas no caminho (/maps/place/lat,lng)", () => {
    expect(extractCoordinatesFromMapsUrl("https://www.google.com/maps/place/-23.5,-46.6")).toEqual({ lat: -23.5, lng: -46.6 });
  });

  it("aceita @ só em /maps/place/ (fora disso é só onde o mapa estava)", () => {
    expect(extractCoordinatesFromMapsUrl("https://www.google.com/maps/place/Clinica+X/@-23.5,-46.6,17z")).toEqual({
      lat: -23.5,
      lng: -46.6,
    });
    expect(extractCoordinatesFromMapsUrl("https://www.google.com/maps/@-23.5,-46.6,15z")).toBeNull();
  });

  it("link só com nome do lugar ou link curto: null (precisa seguir o redirecionamento)", () => {
    expect(extractCoordinatesFromMapsUrl("https://www.google.com/maps?q=Clinica+Bela&ftid=0x94ce:0x1")).toBeNull();
    expect(extractCoordinatesFromMapsUrl("https://maps.app.goo.gl/AbC123")).toBeNull();
  });

  it("recusa coordenadas fora do intervalo ou 0,0", () => {
    expect(extractCoordinatesFromMapsUrl("https://maps.google.com/?q=123,45")).toBeNull();
    expect(extractCoordinatesFromMapsUrl("https://maps.google.com/?q=0,0")).toBeNull();
  });
});

function redirect(location: string) {
  return new Response(null, { status: 302, headers: { location } });
}

describe("resolveGoogleMapsCoordinates", () => {
  it("segue o redirecionamento do link curto até achar o pino", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(redirect("https://www.google.com/maps/place/MASP/data=!4m2!3m1!1s0x0:0x1?entry=tts"))
      .mockResolvedValueOnce(redirect("https://www.google.com/maps/place/MASP/@-23.56,-46.65,17z/data=!8m2!3d-23.5614143!4d-46.6558819"));
    const coords = await resolveGoogleMapsCoordinates("https://maps.app.goo.gl/AbC123", fetchMock);
    expect(coords).toEqual({ lat: -23.5614143, lng: -46.6558819 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ redirect: "manual" });
  });

  it("passa pela página de consentimento do Google (parâmetro continue)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        redirect(
          "https://consent.google.com/m?continue=" +
            encodeURIComponent("https://www.google.com/maps/place/X/data=!3d-22.9!4d-43.2")
        )
      );
    expect(await resolveGoogleMapsCoordinates("https://maps.app.goo.gl/Z", fetchMock)).toEqual({ lat: -22.9, lng: -43.2 });
  });

  it("página final sem coordenadas na URL: procura o pino no HTML", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(redirect("https://www.google.com/maps?q=Clinica+Bela&ftid=0x1:0x2"))
      .mockResolvedValueOnce(new Response('<html>...data=!3d-19.9191!4d-43.9386...</html>', { status: 200 }));
    expect(await resolveGoogleMapsCoordinates("https://maps.app.goo.gl/Y", fetchMock)).toEqual({ lat: -19.9191, lng: -43.9386 });
  });

  it("sem coordenadas em lugar nenhum, erro de rede ou HTTP de erro: null, sem lançar", async () => {
    const noPin = vi.fn().mockResolvedValueOnce(new Response("<html>nada</html>", { status: 200 }));
    expect(await resolveGoogleMapsCoordinates("https://maps.app.goo.gl/W", noPin)).toBeNull();

    const network = vi.fn().mockRejectedValue(new Error("timeout"));
    expect(await resolveGoogleMapsCoordinates("https://maps.app.goo.gl/W", network)).toBeNull();

    const notFound = vi.fn().mockResolvedValueOnce(new Response("", { status: 404 }));
    expect(await resolveGoogleMapsCoordinates("https://maps.app.goo.gl/W", notFound)).toBeNull();
  });

  it("link longo que já tem coordenadas: não faz chamada nenhuma", async () => {
    const fetchMock = vi.fn();
    expect(await resolveGoogleMapsCoordinates("https://maps.google.com/?q=-22.9,-43.2", fetchMock)).toEqual({
      lat: -22.9,
      lng: -43.2,
    });
    expect(fetchMock).not.toHaveBeenCalled();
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

  it("sem coordenadas: endereço + Maps, sem Waze", () => {
    expect(
      buildClinicAddressMessage(
        { id: "c", address: "Rua A, 1", googleMapsUrl: "https://maps.app.goo.gl/x", googleMapsLat: null, googleMapsLng: null },
        "https://vexoia.com.br"
      )
    ).toBe("📍 Rua A, 1\nGoogle Maps: https://vexoia.com.br/m/c");
  });

  it("sem link: só o endereço; sem endereço: nada (mesmo com link)", () => {
    expect(buildClinicAddressMessage({ id: "c", address: "Rua A, 1", googleMapsUrl: null, googleMapsLat: null, googleMapsLng: null })).toBe(
      "📍 Rua A, 1"
    );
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

  it("sem coordenadas: só o botão do Maps; sem link ou sem endereço: sem cartão", () => {
    expect(buildClinicAddressCard({ ...base, address: "Rua A, 1", googleMapsLat: null, googleMapsLng: null })!.buttons).toHaveLength(1);
    expect(buildClinicAddressCard({ ...base, address: "Rua A, 1", googleMapsUrl: null })).toBeNull();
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
