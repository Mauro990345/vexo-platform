-- Tipo de conta por clínica (CLINIC/STORE — ver AccountType, Clinic.accountType
-- no schema), WhatsApp do dono/vendedor da loja (Clinic.ownerWhatsappNumber) e
-- a trava de "uma vez só" do aviso de lead qualificado
-- (Conversation.qualifiedLeadAlertSentAt). Toda conta existente recebe
-- accountType = 'CLINIC' (default), preservando o comportamento de hoje sem
-- precisar tocar em nenhuma clínica já cadastrada.

-- CreateEnum
CREATE TYPE "AccountType" AS ENUM ('CLINIC', 'STORE');

-- AlterTable
ALTER TABLE "Clinic" ADD COLUMN "accountType" "AccountType" NOT NULL DEFAULT 'CLINIC';
ALTER TABLE "Clinic" ADD COLUMN "ownerWhatsappNumber" TEXT;

-- AlterTable
ALTER TABLE "Conversation" ADD COLUMN "qualifiedLeadAlertSentAt" TIMESTAMP(3);
