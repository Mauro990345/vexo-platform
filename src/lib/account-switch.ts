// Telas de uma conta que existem em toda conta: ao trocar de conta nelas, o
// CRM abre a mesma tela na conta escolhida. Em qualquer outra (conversa,
// tela mais funda, visão geral), abre o Pipeline da conta escolhida.
const SAME_SCREEN = new Set(["conexoes", "painel", "briefing", "agente-ia", "automacoes", "follow-up", "bonus", "status"]);

export function switchAccountHref(pathname: string, targetClinicId: string): string {
  const base = `/crm/clinicas/${targetClinicId}`;
  const m = pathname.match(/^\/crm\/clinicas\/[^/]+\/([^/]+)\/?$/);
  return m && SAME_SCREEN.has(m[1]!) ? `${base}/${m[1]}` : base;
}
