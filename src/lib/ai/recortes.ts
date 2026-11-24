import type { RecorteDescrito } from "@/lib/agencia/types";

// As caixas que os modelos de visão devolvem para recortar um pedaço da imagem. Sem
// sharp de propósito: a rota que cria o pedido também usa, e o binário no topo já
// derrubou rota inteira em produção (ver openai-image.ts). O corte fica em ler-arte.ts.

export interface Recorte {
  x: number;
  y: number;
  largura: number;
  altura: number;
}

// Recortes por imagem: cada um vira um anexo do gerador, que soma tempo e custo.
export const MAX_RECORTES_POR_IMAGEM = 3;

export function normalizarRecorte(bruto: unknown): Recorte | null {
  if (!bruto || typeof bruto !== "object") return null;
  const { x, y, largura, altura } = bruto as Record<string, unknown>;
  const valores = [x, y, largura, altura];
  if (!valores.every((v) => typeof v === "number" && v >= 0 && v <= 1)) return null;
  if ((largura as number) <= 0 || (altura as number) <= 0) return null;
  return { x: x as number, y: y as number, largura: largura as number, altura: altura as number };
}

// Caixas com o que cada uma mostra. A que vier sem descrição leva a padrão.
export function normalizarRecortesDescritos(
  bruto: unknown,
  padrao = "",
  maximo = MAX_RECORTES_POR_IMAGEM,
): RecorteDescrito[] {
  if (!Array.isArray(bruto)) return [];
  const recortes: RecorteDescrito[] = [];
  for (const item of bruto) {
    const caixa = normalizarRecorte(item);
    if (!caixa) continue;
    const mostra = (item as Record<string, unknown>).mostra;
    recortes.push({ ...caixa, mostra: typeof mostra === "string" && mostra.trim() ? mostra.trim() : padrao });
    if (recortes.length === maximo) break;
  }
  return recortes;
}
