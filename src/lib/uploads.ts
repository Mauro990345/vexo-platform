import { randomUUID } from "crypto";
import { unlink } from "fs/promises";
import path from "path";
import { prisma } from "@/lib/prisma";

// Uploads do CRM (vídeo, foto, áudio) — guardados no banco (UploadedFile),
// servidos por src/app/uploads/[...path]/route.ts. Antes iam para o disco do
// container, que o Railway apaga a cada deploy e que não é compartilhado
// entre serviços: o arquivo aparecia como salvo e depois sumia.
//
// UPLOAD_ROOT (disco) só fica para ler/apagar arquivos antigos que ainda
// existam lá (ver a rota).
export const UPLOAD_ROOT = path.join(process.cwd(), "uploads");
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25MB — mesmo limite do corpo da Server Action (next.config.js)
const MAX_BYTES = MAX_UPLOAD_BYTES;

export const ALLOWED_EXTENSION_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
};

// Áudio do orçamento (ver Clinic.budgetAudioUrl, conversation-pipeline.ts) —
// exatamente os 3 formatos que a Instagram Messaging API aceita de verdade
// pra envio de áudio (confirmado na documentação oficial da Meta: AAC, M4A,
// WAV, MP4 — MP4 fica de fora de propósito aqui pra nunca ambiguar com
// vídeo, ver attachmentTypeForMediaUrl em instagram.ts, que já usa .mp4
// como vídeo em todo o resto do produto). Validado pela EXTENSÃO do nome do
// arquivo, não pelo MIME — ao contrário de imagem/vídeo (ALLOWED_EXTENSION_BY_MIME,
// acima), o MIME de áudio é inconsistente entre celular/navegador (iPhone
// manda "audio/x-m4a" ou "audio/mp4" pro mesmo .m4a; Android às vezes manda
// "application/octet-stream"), então confiar nele rejeitaria arquivos
// válidos com frequência.
export const ALLOWED_AUDIO_EXTENSIONS = new Set(["aac", "m4a", "wav"]);

// Tipo servido por extensão (rota /uploads): imagem/vídeo + áudio do orçamento.
export const MIME_BY_EXTENSION: Record<string, string> = {
  ...Object.fromEntries(Object.entries(ALLOWED_EXTENSION_BY_MIME).map(([mime, ext]) => [ext, mime])),
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
};

async function storeUpload(file: File, subdir: string, extension: string): Promise<string> {
  const relPath = `${subdir}/${randomUUID()}.${extension}`;
  const data = Buffer.from(await file.arrayBuffer());
  await prisma.uploadedFile.create({
    data: { path: relPath, mimeType: MIME_BY_EXTENSION[extension]!, size: data.length, data },
  });
  return `/uploads/${relPath}`;
}

export async function saveUploadedAttachment(file: File, subdir: string): Promise<string> {
  if (file.size === 0) throw new Error("Arquivo vazio.");
  if (file.size > MAX_BYTES) throw new Error("Arquivo maior que 25MB — escolha um arquivo menor.");

  const extension = ALLOWED_EXTENSION_BY_MIME[file.type];
  if (!extension) {
    throw new Error("Formato não suportado — envie uma imagem (JPG/PNG/WEBP/GIF) ou vídeo (MP4/MOV/WEBM).");
  }

  return storeUpload(file, subdir, extension);
}

// Mesma mecânica de saveUploadedAttachment (acima), só a validação muda —
// ver ALLOWED_AUDIO_EXTENSIONS pro motivo de validar por extensão, não MIME.
export async function saveUploadedAudioAttachment(file: File, subdir: string): Promise<string> {
  if (file.size === 0) throw new Error("Arquivo vazio.");
  if (file.size > MAX_BYTES) throw new Error("Arquivo maior que 25MB — escolha um arquivo menor.");

  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (!ALLOWED_AUDIO_EXTENSIONS.has(extension)) {
    throw new Error(
      "Formato não aceito pelo Instagram para áudio — envie M4A, WAV ou AAC. Atenção: uma nota de voz " +
        "encaminhada direto do WhatsApp normalmente é .OPUS/.OGG e NÃO funciona — grave pelo aplicativo de " +
        'gravação de voz do próprio celular (no iPhone, "Memos de Voz" exporta em M4A) e envie esse arquivo.'
    );
  }

  return storeUpload(file, subdir, extension);
}

// Best-effort: usado ao trocar/remover um anexo pra não acumular arquivo
// órfão. Silencioso em caso de falha (já removido, URL externa antiga etc.)
// — nunca deve derrubar a ação principal por causa de limpeza.
export async function deleteUploadedAttachment(url: string | null): Promise<void> {
  if (!url || !url.startsWith("/uploads/")) return;
  const relPath = url.slice("/uploads/".length);
  await prisma.uploadedFile.deleteMany({ where: { path: relPath } }).catch(() => undefined);
  await unlink(path.join(UPLOAD_ROOT, relPath)).catch(() => undefined); // arquivo antigo em disco, se ainda existir
}

// saveUploadedAttachment devolve um caminho RELATIVO ("/uploads/x/y.mp4"),
// de propósito — mantém o valor salvo no banco (Clinic.confirmationVideoUrl,
// FollowUpStep.attachmentUrl) independente de domínio. Mas o Instagram busca
// o anexo ele mesmo a partir da URL informada (attachment.payload.url) —
// não aceita caminho relativo, precisa ser uma URL pública completa. Usado
// em dispatch.ts, no único ponto que de fato envia mídia pro Instagram
// (tanto vídeo de confirmação quanto anexo de follow-up passam por lá).
export function toPublicUploadUrl(url: string): string {
  if (/^https?:\/\//.test(url)) return url; // já é absoluta (ex: URL externa colada antes desta feature existir)
  const base = process.env.APP_URL;
  if (!base) {
    throw new Error("APP_URL não configurada — não é possível transformar o caminho do upload numa URL pública.");
  }
  return `${base}${url}`;
}
