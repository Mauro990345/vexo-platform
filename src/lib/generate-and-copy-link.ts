// Gera um link no servidor e tenta copiá-lo, sem perder o "toque" do usuário:
// o Safari só aceita a cópia se clipboard.write for chamado já no clique, por
// isso o texto vai como Promise dentro do ClipboardItem. Se a cópia for
// recusada antes de o servidor responder, ainda espera o link (o servidor
// costuma criá-lo mesmo assim) — "falhou" só quando o link não existe.
export async function generateAndCopyLink<T extends { url: string }>(
  generate: () => Promise<T>
): Promise<{ created: T | null; copied: boolean }> {
  const createdPromise = generate();
  const urlPromise = createdPromise.then((result) => result.url);
  try {
    if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      await navigator.clipboard.write([
        new ClipboardItem({ "text/plain": urlPromise.then((url) => new Blob([url], { type: "text/plain" })) }),
      ]);
    } else {
      await navigator.clipboard.writeText(await urlPromise);
    }
    return { created: await createdPromise, copied: true };
  } catch {
    return { created: await createdPromise.catch(() => null), copied: false };
  }
}

// Cópia direta num toque (link já existe, sem esperar servidor).
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
