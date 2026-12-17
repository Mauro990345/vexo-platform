import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "./middleware";

function run(host: string, path: string) {
  return middleware(new NextRequest(`http://internal:8080${path}`, { headers: { host } }));
}

describe("middleware — links antigos do Railway", () => {
  it("link público aberto pelo endereço do Railway vai para o domínio próprio, mesmo caminho e parâmetros", () => {
    for (const path of ["/conectar/abc?status=erro", "/briefing/tok", "/acesso/t", "/acesso-fila/t", "/relatorio/r", "/c/1", "/m/1", "/w/1"]) {
      const res = run("vexo-platform-production.up.railway.app", path);
      expect(res.status).toBe(308);
      expect(res.headers.get("location")).toBe(`https://vexoia.com.br${path}`);
    }
  });

  it("domínio próprio, localhost e caminhos fora da lista: segue normal", () => {
    expect(run("vexoia.com.br", "/conectar/abc").headers.get("location")).toBeNull();
    expect(run("localhost:3000", "/briefing/x").headers.get("location")).toBeNull();
    for (const path of ["/crm", "/api/oauth/instagram/callback", "/privacidade", "/cadastro"]) {
      expect(run("vexo-platform-production.up.railway.app", path).headers.get("location")).toBeNull();
    }
  });
});
