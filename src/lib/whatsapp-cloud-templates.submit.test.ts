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

import { sendCloudTemplateMessage, submitPendingWhatsappCloudTemplates, submitWhatsappCloudTemplates } from "./whatsapp-cloud-templates";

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
    expect(posts.map(([, init]) => init.body.name)).toEqual(["vexo_confirmacao_botoes_v2", "vexo_lembrete_12h_v2", "vexo_lembrete_3h_v2", "vexo_faltou_1", "vexo_faltou_2", "vexo_faltou_3", "vexo_faltou_4", "vexo_faltou_5"]);
    expect(result.errors).toEqual([]);
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: "acc-1" },
      data: { templatesSubmittedAt: expect.any(Date), templatesError: null },
    });
  });

  it("erro da Meta num modelo: segue com os outros e grava o erro", async () => {
    graphRequestMock.mockImplementation(async (_path: string, init?: { method?: string; body?: { name: string } }) => {
      if (init?.method !== "POST") return { data: [] };
      if (init.body?.name === "vexo_lembrete_12h_v2") throw new Error("sem permissão");
      return {};
    });

    const result = await submitWhatsappCloudTemplates("clinic-1");

    expect(result.created).toHaveLength(8);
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

describe("sendCloudTemplateMessage", () => {
  const message = {
    name: "vexo_confirmacao_botoes_v2" as const,
    linkId: "clinic-1",
    params: { nome: "Ana", clinica: "C", data: "d", hora: "15h", endereco: "Rua 1" },
  };
  const acc = { wabaId: "waba-1", phoneNumberId: "p", accessTokenEnc: "enc" };
  const send = async (templates: object[]) => {
    graphRequestMock.mockImplementation(async (_path: string, init?: { method?: string }) =>
      init?.method === "POST" ? { messages: [{ id: "w" }] } : { data: templates }
    );
    const result = await sendCloudTemplateMessage(acc, "5521", message);
    const post = graphRequestMock.mock.calls.find(([, init]) => init?.method === "POST")!;
    return { result, template: post[1].body.template };
  };
  const old = { name: "vexo_confirmacao_agendamento", language: "pt_BR", status: "APPROVED" };

  it("novo em análise: envia o antigo, sem botões", async () => {
    const { template, result } = await send([old, { name: "vexo_confirmacao_botoes_v2", language: "pt_BR", status: "PENDING" }]);
    expect(template.name).toBe("vexo_confirmacao_agendamento");
    expect(template.components).toHaveLength(1);
    expect(result.content).toContain("remarcar");
  });

  it("novo aprovado: envia o novo com os dois botões apontando pra conta", async () => {
    const { template } = await send([old, { name: "vexo_confirmacao_botoes_v2", language: "pt_BR", status: "APPROVED", category: "UTILITY" }]);
    expect(template.name).toBe("vexo_confirmacao_botoes_v2");
    expect(template.components.slice(1).map((c: { parameters: { text: string }[] }) => c.parameters[0]!.text)).toEqual(["clinic-1", "clinic-1"]);
  });
});
