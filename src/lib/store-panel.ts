// Peças puras do painel das contas LOJA (STORE) — ver ClientPanelView.tsx
// e StoreTransferredList.tsx.

// Frases fixas que o código grava em Conversation.needsHumanReason ao
// transferir pro vendedor (conversation-pipeline.ts) — não dizem o que o
// lead quer, então viram "sem detalhe". Só o motivo escrito pela IA
// (pedido explícito do lead, classificador) é mostrado como interesse.
const GENERIC_TRANSFER_REASONS = [/^Lead qualificado\b/, /^Não especificado$/];

export function transferInterest(reason: string | null | undefined): string {
  const text = reason?.trim();
  if (!text || GENERIC_TRANSFER_REASONS.some((re) => re.test(text))) return "sem detalhe";
  return text;
}

export function formatTimeAgo(date: Date, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 60_000));
  if (minutes < 1) return "agora";
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "há 1 dia" : `há ${days} dias`;
}
