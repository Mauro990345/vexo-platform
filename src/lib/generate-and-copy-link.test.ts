import { afterEach, describe, expect, it, vi } from "vitest";
import { generateAndCopyLink } from "./generate-and-copy-link";

function mockClipboard(write: () => Promise<void>) {
  vi.stubGlobal("ClipboardItem", class { constructor(public items: unknown) {} });
  vi.stubGlobal("navigator", { clipboard: { write, writeText: write } });
}

afterEach(() => vi.unstubAllGlobals());

describe("generateAndCopyLink", () => {
  it("copia e devolve o link", async () => {
    mockClipboard(() => Promise.resolve());
    const r = await generateAndCopyLink(async () => ({ token: "t", url: "u" }));
    expect(r).toEqual({ created: { token: "t", url: "u" }, copied: true });
  });

  it("cópia recusada antes do servidor responder: ainda devolve o link criado", async () => {
    mockClipboard(() => Promise.reject(new Error("NotAllowedError")));
    const r = await generateAndCopyLink(() => new Promise<{ token: string; url: string }>((res) => setTimeout(() => res({ token: "t", url: "u" }), 10)));
    expect(r).toEqual({ created: { token: "t", url: "u" }, copied: false });
  });

  it("servidor falhou: created null", async () => {
    mockClipboard(() => Promise.reject(new Error("x")));
    const r = await generateAndCopyLink(() => Promise.reject(new Error("500")));
    expect(r).toEqual({ created: null, copied: false });
  });
});
