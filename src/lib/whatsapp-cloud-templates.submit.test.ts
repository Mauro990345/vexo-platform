import { beforeEach, describe, expect, it, vi } from "vitest";

const findUniqueMock = vi.fn();
const findManyMock = vi.fn();
const updateMock = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    whatsappCloudAccount: {
      findUnique: (...a: unknown[]) => findUniqueMock(...a),
      findMany: (...a: unknown[]) => findManyMock(...a),
      update: (...a: unknown[]) => updateMock(...a),
    },
  },
}));
vi.mock("@/lib/crypto", () => ({ decryptToken: () => "token" }));
const graphRequestMock = vi.fn();
vi.mock("@/lib/whatsapp-cloud", () => ({ graphRequest: (...a: unknown[]) => graphRequestMock(...a) }));

import { submitPendingWhatsappCloudTemplates, submitWhatsappCloudTemplates } from "./whatsapp-cloud-templates";

const account = { id: "acc-1", clinicId: "clinic-1", wabaId: "waba-1", accessTokenEnc: "enc" };

beforeEach(() => {
  vi.clearAllMocks();
  findUniqueMock.mockResolvedValue(account);
  updateMock.mockResolvedValue({});
});

describe("submitWhatsappCloudTemplates", () => {
  it("cria só os que faltam (em pt_BR) e grava quando tentou", async () => {
    graphRequestMock.mockImplementation(async (_path: string, init?: { method?: string }) =>
      init?.method === "POST" ? {} : { data: [{ name: "vexo_aviso_lead", language: "pt_BR", status: "APPROVED" }] }
    );

    const result = await submitWhatsappCloudTemplates("clinic-1");

    const posts = graphRequestMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posts.map(([, init]) => init.body.name)).toEqual(["vexo_confirmacao_agendamento", "vexo_lembrete_consulta"]);
    expect(result.errors).toEqual([]);
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: "acc-1" },
      data: { templatesSubmittedAt: expect.any(Date), templatesError: null },
    });
  });

  it("erro da Meta num modelo: segue com os outros e grava o erro", async () => {
    graphRequestMock.mockImplementation(async (_path: string, init?: { method?: string; body?: { name: string } }) => {
      if (init?.method !== "POST") return { data: [] };
      if (init.body?.name === "vexo_lembrete_consulta") throw new Error("sem permissão");
      return {};
    });

    const result = await submitWhatsappCloudTemplates("clinic-1");

    expect(result.created).toHaveLength(2);
    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ templatesError: expect.stringContaining("sem permissão") }) })
    );
  });
});

describe("submitPendingWhatsappCloudTemplates", () => {
  it("falha antes da Meta: marca a conta mesmo assim (não repete a cada minuto)", async () => {
    findManyMock.mockResolvedValue([{ id: "acc-1", clinicId: "clinic-1" }]);
    graphRequestMock.mockRejectedValue(new Error("token inválido"));

    await submitPendingWhatsappCloudTemplates();

    expect(updateMock).toHaveBeenCalledWith({
      where: { id: "acc-1" },
      data: { templatesSubmittedAt: expect.any(Date), templatesError: "token inválido" },
    });
  });
});
