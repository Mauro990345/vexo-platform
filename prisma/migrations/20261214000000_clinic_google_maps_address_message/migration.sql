-- Mensagem de endereço no fim da confirmação de agendamento (Instagram):
-- link do Google Maps por conta (+ coordenadas extraídas dele, só pro link
-- do Waze) e trava de "uma vez só" por agendamento.
-- AlterTable
ALTER TABLE "Clinic" ADD COLUMN     "googleMapsLat" DOUBLE PRECISION,
ADD COLUMN     "googleMapsLng" DOUBLE PRECISION,
ADD COLUMN     "googleMapsUrl" TEXT;

-- AlterTable
ALTER TABLE "Appointment" ADD COLUMN     "addressMessageSentAt" TIMESTAMP(3);


-- Clínica Demo VEXO: endereço e link de teste pra validar o fluxo (pedido
-- explícito). Link no formato oficial de URL do Google Maps com o ponto
-- exato (MASP, Av. Paulista) — as coordenadas abaixo são as do próprio
-- link, mesmo resultado que a extração automática daria ao salvar.
UPDATE "Clinic"
SET "address" = 'Av. Paulista, 1578, Bela Vista, São Paulo - SP, 01310-200',
    "googleMapsUrl" = 'https://www.google.com/maps/search/?api=1&query=-23.561414,-46.655881',
    "googleMapsLat" = -23.561414,
    "googleMapsLng" = -46.655881
WHERE "slug" = 'clinica-demo-vexo';
