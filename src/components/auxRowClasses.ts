// Linha compacta de "Configurações auxiliares" (Agente de IA): rótulo + "?" à esquerda, campo +
// "Enviar" à direita; no celular o rótulo sobe e campo + "Enviar" ficam lado a lado. `relative`
// ancora o balão do HelpTip na linha. Arquivo sem "use client" de propósito: a página (servidor) e
// AttendanceVideoSettings (cliente) importam os mesmos textos.
export const AUX_ROW = "relative flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-2";
export const AUX_LABEL = "flex items-center gap-1 whitespace-nowrap sm:w-40 sm:shrink-0";
export const AUX_FIELD = "flex min-w-0 flex-1 items-center gap-2";
export const AUX_INPUT =
  "min-w-0 flex-1 rounded-control border border-vexo-border bg-vexo-bg px-control-x py-1 text-xs outline-none focus:border-vexo-accent";
export const AUX_SEND = "flex shrink-0 items-center gap-1 text-card text-vexo-muted";
