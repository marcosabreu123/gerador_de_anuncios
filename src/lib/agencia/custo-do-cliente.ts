import type { SupabaseClient } from "@supabase/supabase-js";
import { todasAsLinhas } from "@/lib/supabase/todas-as-linhas";
import { categoriaDaGeracao, custoVazio, type CustoPorCategoria, type GeracaoParaCusto } from "./custo-por-etapa";
import { mesAtual, type PeriodoRelatorio } from "./relatorio";

// O custo de IA de um cliente para a aba Custo: o mês escolhido (o de hoje, se
// nenhum) e tudo desde o cadastro, separados pelo que gerou o gasto, mais o custo
// de cada pedido. As artes aprovadas seguem a conta do Painel: no mês, as
// aprovadas no mês.

export interface CustoDoPeriodo {
  custos: CustoPorCategoria;
  total: number;
  // Peças que chegaram a ter arte, aprovadas ou não.
  geradas: number;
  aprovadas: number;
}

export interface CustoDoCliente {
  mes: CustoDoPeriodo;
  tudo: CustoDoPeriodo;
  // Por pedido: o que ele gastou e quantas artes dele foram aprovadas.
  porPedido: Map<string, { custo: number; aprovadas: number }>;
  // O que não é de pedido nenhum: a conversa do cadastro, a leitura das referências
  // e os briefings que não viraram pedido.
  semPedido: number;
}

type LinhaGeracao = GeracaoParaCusto & { pedido_id: string | null; created_at: string };
type LinhaPeca = { pedido_id: string; status: string; aprovada_em: string | null; created_at: string; imagem_url: string | null };

function periodoVazio(): CustoDoPeriodo {
  return { custos: custoVazio(), total: 0, geradas: 0, aprovadas: 0 };
}

export async function custoDoCliente(
  supabase: SupabaseClient,
  clienteId: string,
  periodo: PeriodoRelatorio = mesAtual(),
): Promise<CustoDoCliente> {
  const inicio = Date.parse(periodo.inicio);
  const fim = Date.parse(periodo.fim);
  const noMes = (instante: string | null) => {
    if (!instante) return false;
    const t = Date.parse(instante);
    return t >= inicio && t <= fim;
  };

  const [{ data: geracoes }, { data: pecas }] = await Promise.all([
    todasAsLinhas<LinhaGeracao>((de, ate) =>
      supabase
        .from("geracoes")
        .select("custo_brl, etapa, sucesso, peca_id, pedido_id, created_at")
        .eq("cliente_id", clienteId)
        .order("id")
        .range(de, ate),
    ),
    todasAsLinhas<LinhaPeca>((de, ate) =>
      supabase
        .from("pecas")
        .select("pedido_id, status, aprovada_em, created_at, imagem_url")
        .eq("cliente_id", clienteId)
        .order("id")
        .range(de, ate),
    ),
  ]);

  const mes = periodoVazio();
  const tudo = periodoVazio();
  const porPedido = new Map<string, { custo: number; aprovadas: number }>();
  let semPedido = 0;

  for (const g of geracoes) {
    const valor = Number(g.custo_brl ?? 0);
    const categoria = categoriaDaGeracao(g);
    tudo.custos[categoria] += valor;
    tudo.total += valor;
    if (noMes(g.created_at)) {
      mes.custos[categoria] += valor;
      mes.total += valor;
    }
    if (g.pedido_id) {
      const atual = porPedido.get(g.pedido_id) ?? { custo: 0, aprovadas: 0 };
      atual.custo += valor;
      porPedido.set(g.pedido_id, atual);
    } else {
      semPedido += valor;
    }
  }

  for (const p of pecas) {
    if (p.imagem_url) {
      tudo.geradas += 1;
      if (noMes(p.created_at)) mes.geradas += 1;
    }
    if (p.status === "aprovada") {
      tudo.aprovadas += 1;
      if (noMes(p.aprovada_em)) mes.aprovadas += 1;
      const atual = porPedido.get(p.pedido_id) ?? { custo: 0, aprovadas: 0 };
      atual.aprovadas += 1;
      porPedido.set(p.pedido_id, atual);
    }
  }

  return { mes, tudo, porPedido, semPedido };
}
