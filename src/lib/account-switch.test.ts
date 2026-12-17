import { describe, expect, it } from "vitest";
import { switchAccountHref } from "./account-switch";

describe("switchAccountHref", () => {
  it("mantém a mesma tela quando ela existe em toda conta", () => {
    expect(switchAccountHref("/crm/clinicas/a/automacoes", "b")).toBe("/crm/clinicas/b/automacoes");
    expect(switchAccountHref("/crm/clinicas/a/briefing/", "b")).toBe("/crm/clinicas/b/briefing");
  });

  it("outras telas (Pipeline, conversa, telas mais fundas, visão geral): Pipeline da conta escolhida", () => {
    for (const path of ["/crm/clinicas/a", "/crm/conversas/x", "/crm/clinicas/a/abordagem/fila", "/crm", "/crm/abordagem"]) {
      expect(switchAccountHref(path, "b")).toBe("/crm/clinicas/b");
    }
  });
});
