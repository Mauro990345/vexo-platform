-- Lista de WhatsApps que recebem o aviso do orçamento (Loja). O número que já
-- estava salvo vira o primeiro da lista antes de a coluna antiga sair.
ALTER TABLE "Clinic" ADD COLUMN "ownerWhatsappNumbers" TEXT[] DEFAULT ARRAY[]::TEXT[];
UPDATE "Clinic" SET "ownerWhatsappNumbers" = ARRAY["ownerWhatsappNumber"]
  WHERE "ownerWhatsappNumber" IS NOT NULL AND btrim("ownerWhatsappNumber") <> '';
ALTER TABLE "Clinic" DROP COLUMN "ownerWhatsappNumber";

-- Briefing: WhatsApp(s) informados no formulário viram lista (Loja aceita até 3).
ALTER TABLE "Briefing" ADD COLUMN "contactWhatsapps" TEXT[] DEFAULT ARRAY[]::TEXT[];
UPDATE "Briefing" SET "contactWhatsapps" = ARRAY["contactWhatsapp"]
  WHERE "contactWhatsapp" IS NOT NULL AND btrim("contactWhatsapp") <> '';
ALTER TABLE "Briefing" DROP COLUMN "contactWhatsapp";
