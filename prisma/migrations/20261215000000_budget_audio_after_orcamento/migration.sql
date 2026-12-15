-- Áudio enviado logo depois que um lead confirma o orçamento (fluxo
-- offer_seller_transfer/classifySellerTransferReply) e o WhatsApp dele é
-- salvo — contas STORE (ver AccountType). Clinic.budgetAudioUrl é o áudio
-- fixo gravado pelo dono/vendedor; Conversation.budgetAudioSentAt é a trava
-- de "uma vez só"; Message.budgetAudioFallbackText guarda o texto de
-- fallback a enviar caso o envio do áudio em si acabe falhando.

-- AlterTable
ALTER TABLE "Clinic" ADD COLUMN "budgetAudioUrl" TEXT;

-- AlterTable
ALTER TABLE "Conversation" ADD COLUMN "budgetAudioSentAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Message" ADD COLUMN "budgetAudioFallbackText" TEXT;
