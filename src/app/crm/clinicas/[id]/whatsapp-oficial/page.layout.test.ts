// Responsividade (pedido explícito, gravação de tela dividida pro vídeo de
// revisão da Meta): a tela precisa caber em 680x600 (metade de um notebook,
// zoom 100%) sem rolar — mesmo padrão de teste real (Playwright, Tailwind
// compilado) já usado em conexoes/page.layout.test.ts.
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { chromium, type Browser } from "playwright";

const PROJECT_ROOT = path.resolve(__dirname, "../../../../../..");
const WIDTH = 680;
const HEIGHT = 600;

vi.mock("@/lib/session", () => ({
  requireInternalSession: vi.fn(async () => ({ user: { role: "INTERNAL_ADMIN" } })),
}));

vi.mock("@/components/AutoRefresh", () => ({
  AutoRefresh: () => null,
}));

const baseAccount = {
  id: "acc-1",
  wabaId: "1716547190244149",
  phoneNumberId: "1426105957261964",
  businessId: null,
  displayPhoneNumber: "+1 555 644 0720",
  verifiedName: "Clínica Demo VEXO",
  qualityRating: "GREEN",
  phoneStatus: "CONNECTED",
  accessTokenEnc: "enc:fake",
  tokenExpiresAt: null,
  coexistence: false,
  webhookSubscribedAt: new Date("2026-12-01T10:00:00Z"),
  contactsSyncRequestedAt: null,
  historySyncRequestedAt: null,
  setupError: "Sincronização de contatos: erro bem comprido que precisa ficar cortado com reticências nesta linha",
  connectedAt: new Date("2026-12-01T10:00:00Z"),
  messages: Array.from({ length: 5 }, (_, i) => ({
    id: `msg-${i}`,
    accountId: "acc-1",
    direction: i % 2 === 0 ? ("INBOUND" as const) : ("OUTBOUND" as const),
    waMessageId: `wamid-${i}`,
    contactNumber: "5511987654321",
    contactName: i === 0 ? "Lead de teste com nome comprido pra estourar a linha" : null,
    type: "text",
    text:
      i === 1
        ? "Mensagem de teste bem comprida pra garantir que o conteúdo trunca com reticências em vez de quebrar em várias linhas e estourar a altura do card"
        : `Mensagem ${i}`,
    status: i % 2 === 1 ? "failed" : null,
    error: i === 4 ? "Erro bem comprido devolvido pela Meta que precisa truncar com reticências nesta linha, nunca quebrar em várias" : null,
    createdAt: new Date(`2026-12-01T10:0${i}:00Z`),
    updatedAt: new Date(`2026-12-01T10:0${i}:00Z`),
  })),
};

vi.mock("@/lib/prisma", () => ({
  prisma: {
    clinic: {
      findUnique: vi.fn(async () => ({
        id: "clinic-1",
        name: "Clínica Demo VEXO",
        whatsappCloudAccount: baseAccount,
      })),
    },
  },
}));

vi.mock("@/lib/whatsapp-cloud-templates", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/whatsapp-cloud-templates")>();
  return {
    ...actual,
    getWhatsappCloudTemplateStatuses: vi.fn(async () =>
      actual.CLOUD_TEMPLATES.map((t, i) => ({ name: t.name, label: t.label, status: i === 0 ? "APPROVED" : "PENDING", category: "UTILITY", rejectedReason: null }))
    ),
  };
});

async function renderHtml(compiledCss: string): Promise<string> {
  const { default: Page } = await import("./page");
  const element = await Page({ params: { id: "clinic-1" } });
  const markup = renderToStaticMarkup(createElement("div", null, element));
  return `<!DOCTYPE html><html class="dark"><head><meta charset="utf-8"><style>${compiledCss}</style></head><body class="bg-vexo-bg text-vexo-fg antialiased"><main class="px-4 py-6 sm:px-8 sm:py-8"><div class="mx-auto max-w-6xl">${markup}</div></main></body></html>`;
}

describe("WhatsApp oficial — cabe em 680x600 sem rolar (vídeo de revisão da Meta)", () => {
  let browser: Browser;
  let html: string;

  beforeAll(async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "vexo-whatsapp-oficial-layout-"));
    const outCssPath = path.join(tmpDir, "compiled.css");
    execFileSync("npx", ["tailwindcss", "-i", "./src/app/globals.css", "-o", outCssPath, "--minify"], {
      cwd: PROJECT_ROOT,
      stdio: "pipe",
    });
    const compiledCss = readFileSync(outCssPath, "utf8");
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || "/opt/pw-browsers/chromium" });
    html = await renderHtml(compiledCss);
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  it(`${WIDTH}x${HEIGHT}: a página inteira cabe sem rolar (scrollHeight <= altura da janela)`, async () => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
    await page.setContent(html);
    await page.waitForTimeout(30);

    const scrollHeight = await page.evaluate(() => document.documentElement.scrollHeight);
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    const clientWidth = await page.evaluate(() => document.documentElement.clientWidth);
    expect(scrollHeight, `scrollHeight (${scrollHeight}) > altura da janela (${HEIGHT})`).toBeLessThanOrEqual(HEIGHT);
    expect(scrollWidth, `scrollWidth (${scrollWidth}) > clientWidth (${clientWidth})`).toBeLessThanOrEqual(clientWidth);

    await page.close();
  });

  it("nenhum texto visível fica menor que 13px", async () => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
    await page.setContent(html);
    await page.waitForTimeout(30);

    const smallestFontSize = await page.evaluate(() => {
      const all = Array.from(document.querySelectorAll("body *"));
      let min = Infinity;
      for (const el of all) {
        if (!(el as HTMLElement).innerText?.trim()) continue;
        if (el.children.length > 0) continue; // só folhas (texto de verdade), não containers
        const size = parseFloat(getComputedStyle(el).fontSize);
        if (size < min) min = size;
      }
      return min;
    });
    expect(smallestFontSize).toBeGreaterThanOrEqual(13);

    await page.close();
  });

  it("nenhum card estoura a própria largura (texto saindo da caixa)", async () => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
    await page.setContent(html);
    await page.waitForTimeout(30);

    const sections = await page.locator("section").all();
    expect(sections.length).toBeGreaterThan(0);
    for (const section of sections) {
      const overflowing = await section.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
      expect(overflowing).toBe(false);
    }

    await page.close();
  });
});
