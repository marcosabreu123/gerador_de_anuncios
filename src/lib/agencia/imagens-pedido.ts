import {
  MAX_FOTOS_PRODUTO,
  MAX_IMAGENS_PEDIDO,
  PAPEIS_VALIDOS,
  type BriefingPecaManual,
  type ImagemDoPedido,
  type PapelImagem,
} from "./types";

// Imagens e fotos de produto de um pedido, do jeito que a tela manda e do jeito que
// os briefings antigos guardavam. Sem imports de servidor: a tela usa as mesmas regras.

// Só imagem do nosso bucket entra no pedido: é o worker que baixa, e um endereço
// qualquer o faria buscar o que o operador quisesse.
export function doNossoStorage(url: string): boolean {
  // Sem barra no fim: é assim que o supabase-js monta o endereço público.
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/+$/, "");
  const bucket = process.env.NEXT_PUBLIC_SUPABASE_BUCKET ?? "produtos";
  return Boolean(base) && url.startsWith(`${base}/storage/v1/object/public/${bucket}/`) && !url.includes("..");
}

// Papéis marcados, sem repetição e sem valor que a tela não oferece.
export function papeisValidos(valor: unknown): PapelImagem[] {
  if (!Array.isArray(valor)) return [];
  return PAPEIS_VALIDOS.filter((p) => valor.includes(p));
}

// O Layout vale para uma imagem só: duas organizações diferentes não cabem numa arte.
export function layoutEmUmaSo(imagens: ImagemDoPedido[]): ImagemDoPedido[] {
  const primeira = imagens.findIndex((i) => i.usar.includes("layout"));
  return imagens.map((imagem, i) =>
    i === primeira || !imagem.usar.includes("layout")
      ? imagem
      : { ...imagem, usar: imagem.usar.filter((p) => p !== "layout") },
  );
}

// As imagens como vieram da tela. Nulo quando alguma não serve: endereço de fora,
// repetida ou acima do limite.
export function imagensEnviadas(valor: unknown): ImagemDoPedido[] | null {
  if (valor === undefined || valor === null) return [];
  if (!Array.isArray(valor) || valor.length > MAX_IMAGENS_PEDIDO) return null;
  const imagens: ImagemDoPedido[] = [];
  for (const item of valor) {
    if (!item || typeof item !== "object") return null;
    const { url, usar } = item as Record<string, unknown>;
    if (typeof url !== "string" || !doNossoStorage(url) || imagens.some((i) => i.url === url)) return null;
    imagens.push({ url, usar: papeisValidos(usar) });
  }
  return layoutEmUmaSo(imagens);
}

// As fotos de produto do briefing. Os pedidos antigos guardavam uma só.
export function fotosDoBriefing(b: Pick<BriefingPecaManual, "produtoRefIds" | "produtoRefId">): string[] {
  if (b.produtoRefIds?.length) return b.produtoRefIds.slice(0, MAX_FOTOS_PRODUTO);
  return b.produtoRefId ? [b.produtoRefId] : [];
}

// As imagens do pedido. Até 23/11/2026 a referência vinha como arte-base no modo
// "referencia": vira uma imagem sem papel marcado, e a IA decide pelo pedido.
export function imagensDoBriefing(
  b: Pick<BriefingPecaManual, "imagensPedido" | "arteBaseUrl" | "modoTransformacao">,
): ImagemDoPedido[] {
  if (b.imagensPedido?.length) return b.imagensPedido;
  return b.arteBaseUrl && b.modoTransformacao === "referencia" ? [{ url: b.arteBaseUrl, usar: [] }] : [];
}

// A arte que o operador mandou melhorar ou recriar, quando é esse o pedido. Arte-base
// sem modo é de antes de o modo existir, e sempre foi melhorada.
export function arteDoBriefing(
  b: Pick<BriefingPecaManual, "arteBaseUrl" | "modoTransformacao">,
): string | undefined {
  return b.arteBaseUrl && b.modoTransformacao !== "referencia" ? b.arteBaseUrl : undefined;
}
