import { APIError } from "openai";
import { erroDaApi } from "@/lib/ai/erros-openai";
import { createAdminClient } from "@/lib/supabase/admin";
import type { UsoImagem } from "@/lib/ai/openai-image";
import type { EtapaCusto, TipoGeracao } from "./types";

// Instrumentação de custo. O modelo antigo contava "créditos" do lojista, que
// é uma unidade comercial — não dizia nada sobre quanto a operação custou de
// verdade. Aqui registramos o custo real de CADA chamada de API, inclusive as
// que falharam (falha também é dinheiro gasto).

// ---------------------------------------------------------------------------
// TABELA DE PREÇOS
// ---------------------------------------------------------------------------
// Conferida na página de preços da OpenAI em 2026-11-03, sem desconto de cache
// nem batch. Preço de API muda: quando mudar, este é o único lugar a ajustar.
//
// Por isso usage_raw é gravado junto em `geracoes`: com o dado bruto guardado,
// corrigir a tabela depois permite RECALCULAR o histórico inteiro, em vez de
// perder o custo real das gerações antigas.
//
// Valores em USD.

// Imagem: USD por 1M de tokens. A OpenAI cobra por token, e cada anexo soma
// tokens de entrada, então o custo real varia de peça para peça.
export const PRECO_IMAGEM_TOKENS_USD: Record<string, UsoImagem> = {
  "gpt-image-2": { textoEntrada: 5, imagemEntrada: 8, imagemSaida: 30 },
};

// Estimativa por imagem, só para quando não há tokens para contar: a chamada
// falhou ou a resposta veio sem o campo usage.
export const PRECO_IMAGEM_USD: Record<string, Record<string, number>> = {
  "gpt-image-2": {
    low: 0.02,
    medium: 0.06,
    high: 0.19,
  },
};

// Texto: USD por 1M de tokens (entrada/saída).
export const PRECO_TEXTO_USD: Record<string, { entrada: number; saida: number }> = {
  "gpt-5.4": { entrada: 2.5, saida: 15 },
  "gpt-5.4-nano": { entrada: 0.2, saida: 1.25 },
  "gpt-5.5": { entrada: 5, saida: 20 },
};

// Transcrição: USD por minuto de áudio.
export const PRECO_TRANSCRICAO_USD_POR_MINUTO = 0.006;

// Câmbio. Configurável por env para não precisar de deploy a cada variação
// relevante do dólar; o valor usado fica gravado em cada linha de `geracoes`,
// então relatório antigo nunca é reescrito por câmbio novo.
export function cambioAtual(): number {
  const bruto = Number(process.env.USD_BRL);
  return Number.isFinite(bruto) && bruto > 0 ? bruto : 5.5;
}

export function custoImagemUSD(modelo: string, qualidade: string): number {
  return PRECO_IMAGEM_USD[modelo]?.[qualidade] ?? 0;
}

export function custoImagemPorUso(modelo: string, uso: UsoImagem): number {
  const preco = PRECO_IMAGEM_TOKENS_USD[modelo];
  if (!preco) return 0;
  return (
    (uso.textoEntrada * preco.textoEntrada +
      uso.imagemEntrada * preco.imagemEntrada +
      uso.imagemSaida * preco.imagemSaida) /
    1_000_000
  );
}

export function custoTextoUSD(modelo: string, tokensEntrada: number, tokensSaida: number): number {
  const preco = PRECO_TEXTO_USD[modelo];
  if (!preco) return 0;
  return (tokensEntrada / 1_000_000) * preco.entrada + (tokensSaida / 1_000_000) * preco.saida;
}

// Quanto custou uma chamada que falhou. Erro 4xx é a OpenAI recusando antes de
// processar, como crédito esgotado ou requisição inválida: nada foi cobrado, e
// lançar a estimativa inventava custo. Em 05/11/2026 duas recusas por saldo zerado
// entraram como US$ 0,008 cada. O resto (tempo esgotado, erro 5xx, resposta
// quebrada) pode ter sido processado e cobrado, então vale a estimativa.
//
// O erro da imagem chega embrulhado (ver openai-image.ts): o da OpenAI está na causa.
// Olhando só o de fora, até 07/12/2026 toda recusa da imagem entrava com o custo estimado.
export function custoDaFalha(erro: unknown, estimativaUsd: number): number {
  const daApi = erroDaApi(erro);
  return daApi instanceof APIError && daApi.status !== undefined && daApi.status < 500 ? 0 : estimativaUsd;
}

export interface RegistroGeracao {
  tipo: TipoGeracao;
  // Para onde foi o custo (ver schema-prazos-carrossel.sql). Obrigatória: chamada
  // sem etapa some do detalhamento do Painel e do cliente.
  etapa: EtapaCusto;
  modelo: string;
  qualidade?: string | null;
  tamanho?: string | null;
  custoUsd: number;
  usageRaw?: Record<string, unknown> | null;
  duracaoMs?: number;
  sucesso?: boolean;
  erro?: string | null;
  pecaId?: string | null;
  pedidoId?: string | null;
  clienteId?: string | null;
}

// Grava uma geração. NUNCA lança: medir custo não pode derrubar a entrega da
// imagem. Se o registro falhar, perdemos uma linha de relatório — se ele
// derrubasse a request, perderíamos a peça e o crédito do cliente junto.
//
// Usa o client ADMIN, não o de sessão: quase toda geração acontece no worker
// da fila, que roda a partir do cron e não tem auth.uid() para as policies de
// `geracoes` avaliarem. Com o client de sessão o insert voltava 42501
// (violates row-level security) e o catch abaixo engolia o erro — o rateio de
// custo ficava zerado justamente no caminho que produz as peças.
export async function registrarGeracao(registro: RegistroGeracao): Promise<void> {
  try {
    const supabase = createAdminClient();
    const cambio = cambioAtual();
    // O insert do Supabase não lança: devolve o erro. Sem olhar, uma coluna que
    // falta no banco apagaria o registro de custo sem deixar rastro no log.
    const { error } = await supabase.from("geracoes").insert({
      peca_id: registro.pecaId ?? null,
      pedido_id: registro.pedidoId ?? null,
      cliente_id: registro.clienteId ?? null,
      tipo: registro.tipo,
      etapa: registro.etapa,
      modelo: registro.modelo,
      qualidade: registro.qualidade ?? null,
      tamanho: registro.tamanho ?? null,
      usage_raw: registro.usageRaw ?? null,
      custo_usd: registro.custoUsd,
      cambio_brl: cambio,
      custo_brl: registro.custoUsd * cambio,
      duracao_ms: registro.duracaoMs ?? null,
      sucesso: registro.sucesso !== false,
      erro: registro.erro ?? null,
    });
    if (error) console.error("[custo] o banco recusou o registro da geração:", error.message);
  } catch (e) {
    console.error("[custo] falha ao registrar geração (seguindo mesmo assim):", e);
  }
}

// Mede uma chamada de API e registra o custo, com ou sem sucesso. Centraliza
// o try/finally para que nenhum caminho de erro escape da contabilidade.
export async function medirERegistrar<T>(
  base: Omit<RegistroGeracao, "custoUsd" | "duracaoMs" | "sucesso" | "erro">,
  custoUsd: number,
  executar: () => Promise<T>,
): Promise<T> {
  const inicio = Date.now();
  try {
    const resultado = await executar();
    await registrarGeracao({ ...base, custoUsd, duracaoMs: Date.now() - inicio, sucesso: true });
    return resultado;
  } catch (e) {
    await registrarGeracao({
      ...base,
      custoUsd: custoDaFalha(e, custoUsd),
      duracaoMs: Date.now() - inicio,
      sucesso: false,
      erro: e instanceof Error ? e.message : String(e),
    });
    throw e;
  }
}
