// Os itens que o operador marcou na lista "Conferir antes de aprovar", guardados no
// navegador. Valem para uma imagem: a arte nova de um ajuste começa sem nada marcado.
// Client-safe, sem dependências.

const EVENTO = "conferencia-manual";

function chave(pecaId: string, url: string): string {
  return `conferencia:${pecaId}:${url}`;
}

// Ids marcados separados por vírgula: um texto simples, que a tela compara sem laço.
export function lerMarcados(pecaId: string, url: string): string {
  try {
    return localStorage.getItem(chave(pecaId, url)) ?? "";
  } catch {
    return "";
  }
}

export function gravarMarcados(pecaId: string, url: string, ids: string[]): void {
  try {
    localStorage.setItem(chave(pecaId, url), ids.join(","));
  } catch {
    // Sem localStorage (modo privado): a marcação vale até a tela recarregar.
  }
  window.dispatchEvent(new Event(EVENTO));
}

// Para useSyncExternalStore: avisa quando esta aba ou outra mudou alguma marcação.
export function assinarMarcados(aviso: () => void): () => void {
  window.addEventListener(EVENTO, aviso);
  window.addEventListener("storage", aviso);
  return () => {
    window.removeEventListener(EVENTO, aviso);
    window.removeEventListener("storage", aviso);
  };
}
