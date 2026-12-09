import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/app/crm/clinicas/actions", () => ({
  getOrCreateBriefingLink: vi.fn(),
  revokeBriefingLink: vi.fn(),
  updateBriefingLinkNames: vi.fn(),
}));

const { BriefingLinkSection } = await import("./BriefingLinkSection");

const link = {
  token: "abc",
  url: "https://vexoia.com.br/briefing/abc123",
  clientDisplayName: "Dra. Juliana",
  clinicDisplayName: "Clínica Demo VEXO",
};

describe("BriefingLinkSection — link já existe", () => {
  it("mostra os nomes atuais, o link, e os 3 botões (Copiar link / Editar nomes / Cancelar)", () => {
    const markup = renderToStaticMarkup(
      <BriefingLinkSection clinicId="clinic-1" initialLink={link} defaultClinicDisplayName="Clínica Demo VEXO" />
    );
    expect(markup).toContain("Enviado pra");
    expect(markup).toContain("Dra. Juliana");
    expect(markup).toContain("Clínica Demo VEXO");
    expect(markup).toContain(link.url);
    expect(markup).toContain("Copiar link");
    expect(markup).toContain("Editar nomes");
    expect(markup).toContain("Cancelar");
  });
});

describe("BriefingLinkSection — sem link ainda", () => {
  it("mostra o formulário de criação (nunca o botão 'Editar nomes', que só existe com link já criado)", () => {
    const markup = renderToStaticMarkup(
      <BriefingLinkSection clinicId="clinic-1" initialLink={null} defaultClinicDisplayName="Clínica Demo VEXO" />
    );
    expect(markup).toContain("Gerar link de briefing");
    expect(markup).not.toContain("Editar nomes");
  });
});
