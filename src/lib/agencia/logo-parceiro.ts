import type { Referencia } from "./types";

// Logo de programa ou parceiro, como a do CNH do Brasil numa autoescola. Ela não
// assina a peça, como a logo da marca: entra só quando o pedido cita o nome dela,
// que fica guardado na descrição do material.
//
// A descrição pode trazer mais de um nome, separados por vírgula ou barra, como
// "Clube de Vantagens, Clube": o pedido cita a logo por qualquer um deles. O primeiro
// é o nome com que ela chega ao diretor de arte.

// Palavras de ligação não contam: "CNH do Brasil" e "CNH Brasil" são o mesmo nome.
const LIGACOES = new Set(["de", "do", "da", "dos", "das", "e"]);

// Minúsculas e sem acento, uma palavra por item.
function palavras(texto: string): string[] {
  return texto
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

// Os nomes da descrição, na ordem em que foram escritos.
export function nomesDoParceiro(descricao: string): string[] {
  return descricao
    .split(/[,;/|]/)
    .map((n) => n.trim())
    .filter((n) => palavras(n).length > 0);
}

export function nomePrincipal(descricao: string): string {
  return nomesDoParceiro(descricao)[0] ?? descricao.trim();
}

// O texto cita o nome quando as palavras dele aparecem em sequência, sem contar as de
// ligação, juntas ou separadas: "Rede 24" e "Rede24" são o mesmo nome. Hashtag
// também vale: "#CNHdoBrasil" vira uma palavra só, o nome colado.
// "CNH" sozinha não basta: autoescola fala de CNH o tempo todo.
export function citaONome(texto: string, nome: string): boolean {
  const doNome = palavras(nome);
  const fortes = doNome.filter((p) => !LIGACOES.has(p));
  if (fortes.length === 0) return false;

  const doTexto = palavras(texto);
  const colados = new Set([doNome.join(""), fortes.join("")]);
  if (doTexto.some((p) => colados.has(p))) return true;

  const alvo = fortes.join("");
  const seguidas = doTexto.filter((p) => !LIGACOES.has(p));
  for (let i = 0; i < seguidas.length; i++) {
    let junto = "";
    for (let j = i; j < seguidas.length && junto.length < alvo.length; j++) {
      junto += seguidas[j];
      if (junto === alvo) return true;
    }
  }
  return false;
}

// O texto cita algum dos nomes da descrição.
export function citaOParceiro(texto: string, descricao: string): boolean {
  return nomesDoParceiro(descricao).some((nome) => citaONome(texto, nome));
}

// O mesmo nome escrito de outro jeito: "CNH do Brasil", "cnh brasil".
export function mesmoNome(a: string, b: string): boolean {
  const limpo = (t: string) => palavras(t).filter((p) => !LIGACOES.has(p)).join("");
  return limpo(a) !== "" && limpo(a) === limpo(b);
}

// Logos de parceiro que o texto cita. No máximo duas, porque cada imagem anexada
// encarece a geração. As referências chegam da mais nova para a mais antiga, então,
// com o mesmo nome cadastrado duas vezes, mesmo entre outros nomes, vale a logo
// enviada por último.
export function logosParceirosCitados(referencias: Referencia[], texto: string | undefined): Referencia[] {
  if (!texto?.trim()) return [];
  const escolhidas: Referencia[] = [];
  for (const r of referencias) {
    const descricao = r.descricao?.trim();
    if (r.tipo !== "logo_parceiro" || !descricao || !citaOParceiro(texto, descricao)) continue;
    const nomes = nomesDoParceiro(descricao);
    const repetida = escolhidas.some((e) =>
      nomesDoParceiro(e.descricao ?? "").some((outro) => nomes.some((nome) => mesmoNome(outro, nome))),
    );
    if (repetida) continue;
    escolhidas.push(r);
    if (escolhidas.length === 2) break;
  }
  return escolhidas;
}
