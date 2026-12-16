-- Conexão manual (teste) do WhatsApp oficial — só pra admin gravar o vídeo
-- de revisão da Meta com o número de teste. qualityRating/phoneStatus vêm
-- do GET no Phone Number ID (ver connectWhatsappCloudAccountManually).

-- AlterTable
ALTER TABLE "WhatsappCloudAccount" ADD COLUMN "qualityRating" TEXT;
ALTER TABLE "WhatsappCloudAccount" ADD COLUMN "phoneStatus" TEXT;
