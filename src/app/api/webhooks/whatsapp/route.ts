import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  applyWhatsappCloudWebhookEvents,
  parseWhatsappCloudWebhook,
  verifyWhatsappWebhookSignature,
} from "@/lib/whatsapp-cloud";

// Webhook do WhatsApp oficial (Cloud API — produto WhatsApp do mesmo app
// da Meta do Instagram). GET = handshake de verificação que a Meta faz ao
// cadastrar a URL no painel; POST = eventos (mensagens recebidas, status
// de envio, mensagens enviadas pelo app do celular na Coexistência,
// histórico/contatos sincronizados). Ver src/lib/whatsapp-cloud.ts.
//
// Nesta versão mínima nada aqui aciona a IA nem fluxo automático nenhum:
// só grava o log cru e as mensagens na tabela de teste.

export const dynamic = "force-dynamic";

// O webhook "history" da Coexistência pode trazer meses de conversa num
// corpo só — o log cru guarda só o começo, o suficiente pra diagnosticar.
const MAX_LOGGED_BODY = 200_000;

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  if (mode === "subscribe" && token && token === process.env.META_WEBHOOK_VERIFY_TOKEN) {
    return new NextResponse(challenge ?? "", { status: 200 });
  }
  return new NextResponse("Forbidden", { status: 403 });
}

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const signatureValid = verifyWhatsappWebhookSignature(rawBody, req.headers.get("x-hub-signature-256"));

  const log = await prisma.whatsappCloudWebhookLog
    .create({
      data: {
        rawBody: rawBody.length > MAX_LOGGED_BODY ? `${rawBody.slice(0, MAX_LOGGED_BODY)}\n…[cortado]` : rawBody,
        signatureValid,
      },
      select: { id: true },
    })
    .catch((err) => {
      console.error("[vexo:whatsapp-cloud] Falha ao gravar log do webhook:", err);
      return null;
    });

  if (!signatureValid) {
    return new NextResponse("Invalid signature", { status: 401 });
  }

  try {
    const events = parseWhatsappCloudWebhook(JSON.parse(rawBody));
    await applyWhatsappCloudWebhookEvents(events);
  } catch (err) {
    // Responde 200 mesmo assim: erro nosso não deve fazer a Meta reenviar
    // o mesmo evento sem parar. O erro fica no log pra diagnóstico.
    console.error("[vexo:whatsapp-cloud] Falha ao processar webhook:", err);
    if (log) {
      await prisma.whatsappCloudWebhookLog
        .update({
          where: { id: log.id },
          data: { processingError: err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err) },
        })
        .catch(() => undefined);
    }
  }

  return NextResponse.json({ ok: true });
}
