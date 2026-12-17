// Endereço dos links que vão para clientes e leads (conexão, briefing,
// painel do cliente, relatório, links curtos de WhatsApp/Maps/Waze): o
// domínio próprio. APP_URL continua sendo o endereço do app no Railway —
// login do admin e retornos do OAuth para o CRM — e os endereços
// cadastrados na Meta/Google (OAuth, webhook, páginas legais) não mudam.
// PUBLIC_APP_URL só existe para outro ambiente (ex.: local) apontar para si.
export const PUBLIC_APP_URL = (process.env.PUBLIC_APP_URL || "https://vexoia.com.br").replace(/\/+$/, "");

// Caminhos públicos que, abertos pelo endereço antigo do Railway, são
// redirecionados para o domínio próprio (ver src/middleware.ts).
export const PUBLIC_LINK_PATH = /^\/(conectar|briefing|acesso|acesso-fila|relatorio|c|m|w)(\/|$)/;
