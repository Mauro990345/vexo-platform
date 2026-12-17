import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const db = vi.hoisted(() => new Map<string, Buffer>());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    uploadedFile: {
      findUnique: async ({ where }: { where: { path: string } }) =>
        db.has(where.path) ? { size: db.get(where.path)!.length } : null,
    },
    // Imita substring("data" from start for length) do Postgres (1-based).
    $queryRaw: async (sql: TemplateStringsArray, start: number, length: number, relPath: string) => {
      // Postgres não tem substring(bytea, bigint, bigint), e é bigint que o Prisma manda: sem ::int dá 500 em produção.
      if (!sql[1]?.startsWith("::int") || !sql[2]?.startsWith("::int")) throw new Error("substring(bytea, bigint, bigint) does not exist");
      return [{ chunk: db.get(relPath)!.subarray(start - 1, start - 1 + length) }];
    },
  },
}));
vi.mock("fs/promises", () => ({
  readFile: async (p: string) => {
    if (p.endsWith("antigo.jpg")) return Buffer.from("disco");
    throw new Error("ENOENT");
  },
}));

import { GET } from "./route";

function get(path: string, range?: string) {
  const req = new NextRequest(`https://x/uploads/${path}`, { headers: range ? { range } : {} });
  return GET(req, { params: { path: path.split("/") } });
}

beforeEach(() => {
  db.clear();
  db.set("confirmation-video/v.mp4", Buffer.from("0123456789"));
  db.set("budget-audio/a.m4a", Buffer.from("audio"));
});

describe("GET /uploads/[...path]", () => {
  it("serve o arquivo inteiro do banco", async () => {
    const res = await get("confirmation-video/v.mp4");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(await res.text()).toBe("0123456789");
  });

  it("Range start-end devolve 206 só com o trecho", async () => {
    const res = await get("confirmation-video/v.mp4", "bytes=2-4");
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 2-4/10");
    expect(await res.text()).toBe("234");
  });

  it("Range de sufixo (últimos N bytes) e end além do tamanho", async () => {
    expect(await (await get("confirmation-video/v.mp4", "bytes=-3")).text()).toBe("789");
    const res = await get("confirmation-video/v.mp4", "bytes=8-99");
    expect(res.headers.get("content-range")).toBe("bytes 8-9/10");
  });

  it("Range inválido → 416", async () => {
    expect((await get("confirmation-video/v.mp4", "bytes=20-")).status).toBe(416);
  });

  it("áudio do orçamento é servido (antes dava 404)", async () => {
    const res = await get("budget-audio/a.m4a");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/mp4");
  });

  it("arquivo antigo cai no disco; inexistente/extensão estranha → 404", async () => {
    expect(await (await get("result-photos/antigo.jpg")).text()).toBe("disco");
    expect((await get("result-photos/sumiu.jpg")).status).toBe(404);
    expect((await get("x/arquivo.exe")).status).toBe(404);
  });
});
