// Lógica pura (sem DOM/React) por trás da numeração de linha do prompt —
// ver PromptTextarea.tsx, pedido explícito: prompt longo demais pra
// referenciar trecho por trecho ao discutir ajustes. Separada do
// componente só pra poder testar o FORMATO exato sem precisar simular
// clique/DOM (mesmo padrão já usado no resto do app — lógica pura
// testável, componente fino por cima).
export function promptLines(value: string): string[] {
  return value.split("\n");
}

// Formato pedido: "N: conteúdo", ou só "N:" (sem espaço sobrando) quando a
// linha está vazia — ver exemplo exato no pedido original (linha 2 vazia
// vira "2:", nunca "2: "). Nunca é o valor salvo/enviado à IA — só o que
// vai pro clipboard ao clicar em "Copiar com números" (ver
// handleCopyWithNumbers, PromptTextarea.tsx).
export function buildNumberedPromptText(value: string): string {
  return promptLines(value)
    .map((line, i) => (line.length > 0 ? `${i + 1}: ${line}` : `${i + 1}:`))
    .join("\n");
}
