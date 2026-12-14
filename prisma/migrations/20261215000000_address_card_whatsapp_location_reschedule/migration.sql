-- AlterTable
ALTER TABLE "Message" ADD COLUMN     "addressCard" TEXT,
ADD COLUMN     "fallbackReason" TEXT,
ADD COLUMN     "whatsappLocation" TEXT;

-- AlterTable
ALTER TABLE "Appointment" ADD COLUMN     "rescheduleFinalPendingAt" TIMESTAMP(3);

