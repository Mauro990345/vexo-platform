-- Fluxo de confirmação explícita da transferência pro vendedor/dono, contas
-- STORE (ver AccountType, offer_seller_transfer, classifySellerTransferReply)
-- — substitui a qualificação de lead por inferência de conteúdo (ambiente +
-- sinal indireto), que tinha um furo real: lead podia citar o ambiente e até
-- perguntar preço, mas dizer explicitamente que não queria falar com o
-- vendedor agora, e era qualificado por engano.

-- AlterTable
ALTER TABLE "Conversation" ADD COLUMN "sellerTransferOfferedAt" TIMESTAMP(3);
ALTER TABLE "Conversation" ADD COLUMN "sellerTransferConfirmedAt" TIMESTAMP(3);
