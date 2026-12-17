import { NextRequest, NextResponse } from "next/server";
import { readFile } from "fs/promises";
import path from "path";
import { prisma } from "@/lib/prisma";
import { MIME_BY_EXTENSION, UPLOAD_ROOT } from "@/lib/uploads";

export const dynamic = "force-dynamic";

// Serve os arquivos de src/lib/uploads.ts (guardados no banco, UploadedFile).
// Precisa ser público (sem sessão) — os anexos são buscados pela Meta ao
// entregar a mensagem pro lead, não só por quem está logado no CRM.
// Arquivo antigo, de antes de ir para o banco: ainda tenta o disco.
export async function GET(req: NextRequest, { params }: { params: { path: string[] } }) {
  const segments = params.path;
  if (segments.some((s) => s.includes("..") || s.includes("/") || s.includes("\\"))) {
    return notFound();
  }
  const extension = segments[segments.length - 1]?.split(".").pop()?.toLowerCase();
  const mime = extension ? MIME_BY_EXTENSION[extension] : undefined;
  if (!mime) return notFound();
  const relPath = segments.join("/");

  const meta = await prisma.uploadedFile.findUnique({ where: { path: relPath }, select: { size: true } });
  let size: number;
  let read: (start: number, length: number) => Promise<Uint8Array<ArrayBuffer>>;
  if (meta) {
    size = meta.size;
    read = async (start, length) => {
      // Só o trecho pedido sai do banco (vídeo é pedido em pedaços no celular).
      // ::int obrigatório: o Prisma manda número JS como bigint e não existe substring(bytea, bigint, bigint) — sem o cast, dava 500.
      const rows = await prisma.$queryRaw<{ chunk: Buffer }[]>`
        SELECT substring("data" from ${start + 1}::int for ${length}::int) AS chunk FROM "UploadedFile" WHERE "path" = ${relPath}`;
      return new Uint8Array(rows[0]?.chunk ?? Buffer.alloc(0));
    };
  } else {
    let data: Buffer;
    try {
      data = await readFile(path.join(UPLOAD_ROOT, ...segments));
    } catch {
      return notFound();
    }
    size = data.length;
    read = async (start, length) => new Uint8Array(data.subarray(start, start + length));
  }

  const baseHeaders: Record<string, string> = {
    "Content-Type": mime,
    "Cache-Control": "public, max-age=31536000, immutable",
    // Sem isso, vídeo não toca em navegadores mobile — Safari/WebKit no iOS
    // (inclusive o navegador embutido do Instagram) sempre pede o vídeo por
    // Range e se recusa a tocar sem 206 + Content-Range.
    "Accept-Ranges": "bytes",
  };

  const range = req.headers.get("range");
  if (!range) {
    return new NextResponse(await read(0, size), { headers: { ...baseHeaders, "Content-Length": String(size) } });
  }

  // "bytes=start-end" ou "bytes=-N" (últimos N bytes); end é opcional.
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2])) return rangeNotSatisfiable(size);
  let start: number;
  let end: number;
  if (!match[1]) {
    start = Math.max(0, size - parseInt(match[2]!, 10));
    end = size - 1;
  } else {
    start = parseInt(match[1], 10);
    end = match[2] ? Math.min(parseInt(match[2], 10), size - 1) : size - 1;
  }
  if (start > end || start >= size) return rangeNotSatisfiable(size);

  return new NextResponse(await read(start, end - start + 1), {
    status: 206,
    headers: { ...baseHeaders, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) },
  });
}

function notFound() {
  return new NextResponse("Not found", { status: 404 });
}

function rangeNotSatisfiable(size: number) {
  return new NextResponse("Range inválido", { status: 416, headers: { "Content-Range": `bytes */${size}` } });
}
