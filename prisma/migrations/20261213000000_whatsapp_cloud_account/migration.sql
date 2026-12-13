-- WhatsApp oficial (Cloud API via Embedded Signup/Coexistência) — caminho novo e
-- paralelo à Evolution API. Só cria tabelas novas; nenhuma tabela existente muda.

-- CreateEnum
CREATE TYPE "WhatsappCloudDirection" AS ENUM ('INBOUND', 'OUTBOUND', 'ECHO');

-- CreateTable
CREATE TABLE "WhatsappCloudAccount" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "wabaId" TEXT NOT NULL,
    "phoneNumberId" TEXT NOT NULL,
    "businessId" TEXT,
    "displayPhoneNumber" TEXT,
    "verifiedName" TEXT,
    "accessTokenEnc" TEXT NOT NULL,
    "tokenExpiresAt" TIMESTAMP(3),
    "coexistence" BOOLEAN NOT NULL DEFAULT false,
    "webhookSubscribedAt" TIMESTAMP(3),
    "contactsSyncRequestedAt" TIMESTAMP(3),
    "historySyncRequestedAt" TIMESTAMP(3),
    "setupError" TEXT,
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsappCloudAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsappCloudMessage" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "direction" "WhatsappCloudDirection" NOT NULL,
    "waMessageId" TEXT,
    "contactNumber" TEXT NOT NULL,
    "contactName" TEXT,
    "type" TEXT NOT NULL,
    "text" TEXT,
    "status" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsappCloudMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsappCloudWebhookLog" (
    "id" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rawBody" TEXT NOT NULL,
    "signatureValid" BOOLEAN NOT NULL,
    "processingError" TEXT,

    CONSTRAINT "WhatsappCloudWebhookLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WhatsappCloudAccount_clinicId_key" ON "WhatsappCloudAccount"("clinicId");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsappCloudAccount_phoneNumberId_key" ON "WhatsappCloudAccount"("phoneNumberId");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsappCloudMessage_waMessageId_key" ON "WhatsappCloudMessage"("waMessageId");

-- CreateIndex
CREATE INDEX "WhatsappCloudMessage_accountId_createdAt_idx" ON "WhatsappCloudMessage"("accountId", "createdAt");

-- CreateIndex
CREATE INDEX "WhatsappCloudWebhookLog_receivedAt_idx" ON "WhatsappCloudWebhookLog"("receivedAt");

-- AddForeignKey
ALTER TABLE "WhatsappCloudAccount" ADD CONSTRAINT "WhatsappCloudAccount_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsappCloudMessage" ADD CONSTRAINT "WhatsappCloudMessage_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "WhatsappCloudAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

