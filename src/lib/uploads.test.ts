import { describe, it, expect, afterEach } from "vitest";
import path from "path";
import { readFile, rm } from "fs/promises";
import { saveUploadedAudioAttachment, deleteUploadedAttachment } from "./uploads";

// saveUploadedAudioAttachment grava de verdade em disco (mesmo mecanismo de
// saveUploadedAttachment, usado pelo vídeo de confirmação/fotos de
// resultado) — testado aqui como integração leve, num subdiretório próprio
// de teste, sempre limpo depois (afterEach). Validação por EXTENSÃO, não
// MIME — ver comentário grande em uploads.ts pro motivo (MIME de áudio é
// inconsistente entre celular/navegador).
const TEST_SUBDIR = "budget-audio-tests";
const writtenUrls: string[] = [];

function fakeFile(name: string, sizeBytes: number, content = "x"): File {
  const bytes = new Uint8Array(sizeBytes).fill(content.charCodeAt(0));
  return new File([bytes], name);
}

afterEach(async () => {
  for (const url of writtenUrls.splice(0)) {
    await deleteUploadedAttachment(url);
  }
  await rm(path.join(process.cwd(), "uploads", TEST_SUBDIR), { recursive: true, force: true }).catch(() => {});
});

describe("saveUploadedAudioAttachment", () => {
  it("rejeita arquivo vazio", async () => {
    await expect(saveUploadedAudioAttachment(fakeFile("audio.m4a", 0), TEST_SUBDIR)).rejects.toThrow("Arquivo vazio.");
  });

  it("rejeita arquivo maior que 25MB", async () => {
    await expect(saveUploadedAudioAttachment(fakeFile("audio.m4a", 26 * 1024 * 1024), TEST_SUBDIR)).rejects.toThrow(
      "maior que 25MB"
    );
  });

  // Furo real que motivou a validação por extensão (não MIME): uma nota de
  // voz encaminhada direto do WhatsApp normalmente é .opus/.ogg — a
  // Instagram Messaging API não aceita esses formatos pra áudio (só AAC/
  // M4A/WAV/MP4, ver DESIGN.md) — o erro avisa isso explicitamente, pra não
  // deixar o dono achando que é bug do VEXO.
  it.each(["mp3", "opus", "ogg", "amr", "3gp"])(
    "rejeita extensão .%s, não aceita pelo Instagram pra áudio — erro explica a causa mais provável (nota de voz do WhatsApp)",
    async (extension) => {
      await expect(saveUploadedAudioAttachment(fakeFile(`audio.${extension}`, 1024), TEST_SUBDIR)).rejects.toThrow(
        /Formato não aceito|OPUS/
      );
    }
  );

  it.each(["aac", "m4a", "wav", "M4A"])("aceita extensão .%s (case-insensitive) e grava o arquivo", async (extension) => {
    const url = await saveUploadedAudioAttachment(fakeFile(`gravacao.${extension}`, 2048), TEST_SUBDIR);
    writtenUrls.push(url);

    expect(url).toMatch(new RegExp(`^/uploads/${TEST_SUBDIR}/[^/]+\\.${extension.toLowerCase()}$`));

    const written = await readFile(path.join(process.cwd(), url));
    expect(written.length).toBe(2048);
  });

  it("nomes de arquivo sem extensão nenhuma são rejeitados", async () => {
    await expect(saveUploadedAudioAttachment(fakeFile("gravacao", 1024), TEST_SUBDIR)).rejects.toThrow(
      "Formato não aceito"
    );
  });
});

describe("deleteUploadedAttachment — reaproveitado pelo áudio do orçamento", () => {
  it("remove um arquivo de áudio salvo por saveUploadedAudioAttachment", async () => {
    const url = await saveUploadedAudioAttachment(fakeFile("gravacao.wav", 512), TEST_SUBDIR);
    const fullPath = path.join(process.cwd(), url);
    await expect(readFile(fullPath)).resolves.toBeDefined();

    await deleteUploadedAttachment(url);

    await expect(readFile(fullPath)).rejects.toThrow();
  });

  it("URL null/externa não causa erro (no-op)", async () => {
    await expect(deleteUploadedAttachment(null)).resolves.toBeUndefined();
    await expect(deleteUploadedAttachment("https://cdn.example.com/audio.m4a")).resolves.toBeUndefined();
  });
});
