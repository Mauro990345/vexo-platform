import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// Seletor de conta no topo: equipe interna vê a conta aberta e a lista;
// o Revisor vê só o nome da conta dele — a lista nem é buscada.
vi.mock("next/navigation", () => ({ usePathname: () => "/crm/clinicas/clinic-1", notFound: vi.fn() }));
vi.mock("@/components/SignOutButton", () => ({ SignOutButton: () => null }));
const sessionMock = vi.fn();
vi.mock("next-auth", () => ({ getServerSession: () => sessionMock() }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
const findManyMock = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    clinic: { findUnique: async () => ({ id: "clinic-1", name: "Clínica Demo" }), findMany: (a: unknown) => findManyMock(a) },
    message: { count: async () => 0 },
  },
}));

async function render() {
  const { default: ClinicLayout } = await import("./layout");
  return renderToStaticMarkup(await ClinicLayout({ children: <div />, params: { id: "clinic-1" } }));
}

describe("ClinicLayout — seletor de conta", () => {
  beforeEach(() => {
    findManyMock.mockReset().mockResolvedValue([
      { id: "clinic-1", name: "Clínica Demo", active: true },
      { id: "clinic-2", name: "Loja Outra", active: true },
    ]);
  });

  it("admin: mostra a conta aberta no seletor (computador e celular)", async () => {
    sessionMock.mockResolvedValue({ user: { role: "INTERNAL_ADMIN", name: "Admin" } });
    const markup = await render();
    expect(findManyMock).toHaveBeenCalled();
    expect(markup.match(/aria-haspopup="listbox"/g)?.length).toBe(2);
    expect(markup).toContain("Clínica Demo");
  });

  it("Revisor: só o nome da conta dele, sem seletor e sem buscar as outras contas", async () => {
    sessionMock.mockResolvedValue({ user: { role: "REVIEWER", name: "Revisor" } });
    const markup = await render();
    expect(findManyMock).not.toHaveBeenCalled();
    expect(markup).not.toContain('aria-haspopup="listbox"');
    expect(markup).not.toContain("Loja Outra");
    expect(markup).toContain("Clínica Demo");
  });
});
