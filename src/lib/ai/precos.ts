// Preço da arte sai sempre com os centavos: "R$ 14" vira "R$ 14,00".
//
// Com "R$ 14" no prompt, o gerador desenhou "R$ 14," numa arte de 27/11/2026: a
// direção de arte trata os centavos como parte do desenho do preço, e sem eles a
// vírgula ficou sozinha. Por isso a regra é escrita no código, e não só pedida aos
// modelos de texto.
//
// Fica de fora o que já tem centavos ("R$ 14,90", "R$ 14.90") e o valor por extenso,
// como "R$ 2 mil" e "R$ 3 milhões".
const PRECO_SEM_CENTAVOS =
  /R\$\s?(?:\d{1,3}(?:\.\d{3})+|\d+)(?!\d|\s?[.,]\d|\s?(?:mil|mi|bi|k)(?![a-zà-ú])|\s?(?:milh|bilh))/giu;

export function precosComCentavos(texto: string): string {
  return texto.replace(PRECO_SEM_CENTAVOS, (preco) => `${preco},00`);
}
