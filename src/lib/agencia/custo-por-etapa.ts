// O custo de IA separado pelo que gerou o gasto. Toda chamada à OpenAI fica em
// `geracoes` com a etapa (ver custo.ts e schema-prazos-carrossel.sql): a conversa do
// cadastro, o briefing, a leitura das referências, a criação e as refações. A
// geração que falhou conta à parte, em qualquer etapa: é dinheiro que não virou arte.
//
// O custo por arte aprovada soma tudo isso. A conta é a da agência: o cliente paga
// a arte aprovada, e o resto, da conversa à tentativa errada, sai da margem.
//
// Sem imports de servidor: as telas usam as mesmas contas.

import type { EtapaCusto } from "./types";

export type CategoriaCusto = "criacao" | "refacao" | "falha" | "briefing" | "leitura" | "cadastro";

// Na ordem em que aparecem: a arte, o retrabalho dela e o preparo.
export const CATEGORIAS_CUSTO: readonly { id: CategoriaCusto; rotulo: string; ajuda: string }[] = [
  {
    id: "criacao",
    rotulo: "Criação",
    ajuda: "A primeira arte de cada peça, com o diretor de arte. Inclui as variações que ninguém aprovou.",
  },
  {
    id: "refacao",
    rotulo: "Ajustes e refações",
    ajuda: "O que a peça gastou depois da primeira arte: ajustes, novas tentativas e outros formatos.",
  },
  {
    id: "falha",
    rotulo: "Gerações que falharam",
    ajuda: "Tentativas que deram erro e não viraram arte, em qualquer etapa.",
  },
  {
    id: "briefing",
    rotulo: "Briefing e áudio",
    ajuda: "O Melhorar minha ideia, o roteiro do carrossel e a transcrição do áudio.",
  },
  {
    id: "leitura",
    rotulo: "Leitura das referências",
    ajuda: "A IA lendo as artes e as fotos cadastradas do cliente.",
  },
  {
    id: "cadastro",
    rotulo: "Conversa do cadastro",
    ajuda: "O cadastro com IA, antes de o cliente existir.",
  },
];

export type CustoPorCategoria = Record<CategoriaCusto, number>;

export function custoVazio(): CustoPorCategoria {
  return { criacao: 0, refacao: 0, falha: 0, briefing: 0, leitura: 0, cadastro: 0 };
}

export interface GeracaoParaCusto {
  etapa: EtapaCusto | string | null;
  sucesso: boolean | null;
  peca_id: string | null;
  custo_brl: number | string | null;
}

export function categoriaDaGeracao(g: GeracaoParaCusto): CategoriaCusto {
  if (g.sucesso === false) return "falha";
  switch (g.etapa) {
    case "cadastro":
      return "cadastro";
    case "audio":
    case "briefing":
      return "briefing";
    case "leitura":
      return "leitura";
    case "refacao":
      return "refacao";
    case "criacao":
      return "criacao";
    default:
      // Registro sem etapa: sem peça, é preparo do pedido; com peça, é a arte.
      return g.peca_id ? "criacao" : "briefing";
  }
}

export function somarPorCategoria(geracoes: GeracaoParaCusto[]): CustoPorCategoria {
  const total = custoVazio();
  for (const g of geracoes) total[categoriaDaGeracao(g)] += Number(g.custo_brl ?? 0);
  return total;
}

export function juntarCustos(a: CustoPorCategoria, b: CustoPorCategoria): CustoPorCategoria {
  const total = custoVazio();
  for (const c of CATEGORIAS_CUSTO) total[c.id] = a[c.id] + b[c.id];
  return total;
}

export function totalDosCustos(custos: CustoPorCategoria): number {
  return CATEGORIAS_CUSTO.reduce((s, c) => s + custos[c.id], 0);
}

// O que a agência gastou além da primeira arte: refações e falhas.
export function retrabalho(custos: CustoPorCategoria): number {
  return custos.refacao + custos.falha;
}
