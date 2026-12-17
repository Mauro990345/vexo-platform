import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// Links curtos do plano B em texto do cartão de endereço (/m -> Google
// Maps, /w -> Waze). Mesmo padrão de src/app/c/[id]/route.test.ts.
const findUniqueMock = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: { clinic: { findUnique: (...args: unknown[]) => findUniqueMock(...args) } },
}));

const APP_URL = "https://vexoia.com.br";

describe("GET /m/[id] e /w/[id]", () => {
  beforeEach(() => {
    vi.resetModules();
    findUniqueMock.mockReset();
    process.env.APP_URL = APP_URL;
  });

  it("/m redireciona pro link do Google Maps salvo na conta", async () => {
    const { GET } = await import("./route");
    findUniqueMock.mockResolvedValue({ address: "Rua A, 1", googleMapsUrl: "https://maps.app.goo.gl/AbC123", googleMapsLat: null, googleMapsLng: null });
    const res = await GET(new NextRequest("http://localhost/m/c1"), { params: { id: "c1" } });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://maps.app.goo.gl/AbC123");
  });

  it("/m sem link salvo (ou link que não é do Google Maps): busca pelo endereço; sem endereço vai pro login", async () => {
    const { GET } = await import("./route");
    findUniqueMock.mockResolvedValue({ address: "Rua A, 1", googleMapsUrl: "https://site-malicioso.com", googleMapsLat: null, googleMapsLng: null });
    const res = await GET(new NextRequest("http://localhost/m/c1"), { params: { id: "c1" } });
    expect(res.headers.get("location")).toBe("https://www.google.com/maps/search/?api=1&query=Rua%20A%2C%201");

    findUniqueMock.mockResolvedValue({ address: null, googleMapsUrl: null, googleMapsLat: null, googleMapsLng: null });
    const res2 = await GET(new NextRequest("http://localhost/m/c1"), { params: { id: "c1" } });
    expect(res2.headers.get("location")).toBe(`${APP_URL}/login`);
  });

  it("/w: Waze pelas coordenadas salvas; sem coordenadas, pela busca do endereço", async () => {
    const { GET } = await import("../../w/[id]/route");
    findUniqueMock.mockResolvedValue({ address: "Rua A, 1", googleMapsUrl: null, googleMapsLat: -23.561414, googleMapsLng: -46.655881 });
    const res = await GET(new NextRequest("http://localhost/w/c1"), { params: { id: "c1" } });
    expect(res.headers.get("location")).toBe("https://waze.com/ul?ll=-23.561414,-46.655881&navigate=yes");

    findUniqueMock.mockResolvedValue({ address: "Rua A, 1", googleMapsUrl: null, googleMapsLat: null, googleMapsLng: null });
    const res2 = await GET(new NextRequest("http://localhost/w/c1"), { params: { id: "c1" } });
    expect(res2.headers.get("location")).toBe("https://waze.com/ul?q=Rua%20A%2C%201&navigate=yes");
  });
});
