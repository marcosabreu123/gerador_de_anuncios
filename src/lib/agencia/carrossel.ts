// Carrossel: um pedido cujas peças são as lâminas, em ordem, de uma publicação só.
//
// O roteiro é texto, como o briefing de uma peça só: o conceito no começo e uma
// parte para cada lâmina, aberta por "Lâmina 2 de 4" no começo da linha. É o que o
// "Melhorar minha ideia" escreve no modo carrossel, e o operador pode escrever do
// mesmo jeito, ou com "Slide 2" ou "Card 2". Cada peça recebe o conceito e a parte
// dela; o roteiro inteiro vai junto só como contexto (ver diretor-arte.ts).
//
// A capa sai primeiro. As outras lâminas saem depois, em paralelo, com a capa
// anexada para seguirem o mesmo visual (ver gerar-peca.ts). Assim a sequência fica
// com cara de peça única e o carrossel inteiro leva o tempo de duas artes.
//
// Sem imports de servidor: a tela usa as mesmas funções para contar as lâminas.

export const MIN_LAMINAS = 2;
export const MAX_LAMINAS = 6;

const CABECALHO = /^[ \t]*(?:l[âa]mina|slide|card)[ \t]+(\d{1,2})\b[^\n]*$/gim;

export interface RoteiroCarrossel {
  // O que vem antes da primeira lâmina: a ideia do carrossel inteiro.
  conceito: string;
  // Cada lâmina com o cabeçalho, na ordem.
  laminas: string[];
}

// Nulo quando o texto não traz as lâminas em ordem, de 1 em diante, com pelo menos
// duas: aí ainda falta montar o roteiro.
export function dividirRoteiro(texto: string): RoteiroCarrossel | null {
  const limpo = texto.replace(/\r\n?/g, "\n");
  const cabecalhos = [...limpo.matchAll(CABECALHO)];
  if (cabecalhos.length < MIN_LAMINAS) return null;
  if (cabecalhos.some((m, i) => Number(m[1]) !== i + 1)) return null;

  const laminas = cabecalhos.map((m, i) => {
    const fim = i + 1 < cabecalhos.length ? cabecalhos[i + 1].index : limpo.length;
    return limpo.slice(m.index, fim).trim();
  });
  return { conceito: limpo.slice(0, cabecalhos[0].index).trim(), laminas };
}

export function quantasLaminas(texto: string): number {
  return dividirRoteiro(texto)?.laminas.length ?? 0;
}

// O cabeçalho sem o número: "Lâmina 1 de 4: Capa" vira "Capa". Vazio quando a
// lâmina não tem nome.
export function nomeDaLamina(lamina: string): string {
  const cabecalho = lamina.split("\n")[0] ?? "";
  return cabecalho
    .replace(/^[ \t]*(?:l[âa]mina|slide|card)[ \t]+\d{1,2}(?:[ \t]+de[ \t]+\d{1,2})?/i, "")
    .replace(/^[\s:,.)–—-]+/, "")
    .trim();
}

// O que a peça da lâmina executa: a ideia do carrossel e a parte dela no roteiro.
export function promptDaLamina(roteiro: RoteiroCarrossel, indice: number): string {
  return [roteiro.conceito, roteiro.laminas[indice]].filter(Boolean).join("\n\n");
}

// As outras lâminas, para o diretor saber o que já foi dito e não repetir.
export function outrasLaminas(roteiro: RoteiroCarrossel, indice: number): string {
  return roteiro.laminas.filter((_, i) => i !== indice).join("\n\n");
}

export function tituloDaLamina(indice: number, total: number, lamina: string): string {
  const nome = nomeDaLamina(lamina);
  const base = `Lâmina ${indice + 1} de ${total}`;
  return nome ? `${base} · ${nome.slice(0, 40)}` : base;
}

// Para o título do pedido: a primeira frase do conceito ou, sem conceito, o
// primeiro texto da capa.
export function resumoDoRoteiro(roteiro: RoteiroCarrossel): string {
  const frase = roteiro.conceito.split(/(?<=[.!?])\s/)[0]?.trim();
  if (frase) return frase;
  const primeiroTexto = roteiro.laminas[0]?.match(/^- [^:\n]+:[ \t]*(.+)$/m)?.[1]?.trim();
  return primeiroTexto || nomeDaLamina(roteiro.laminas[0] ?? "") || "Carrossel";
}
