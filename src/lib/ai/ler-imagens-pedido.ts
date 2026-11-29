import OpenAI from "openai";
import { criarCompletionComRetry } from "./completions";
import { MAX_RECORTES_POR_IMAGEM, normalizarRecortesDescritos } from "./recortes";
import { TEXT_PROMPT_BUILDER_MODEL } from "./models";
import { layoutEmUmaSo, papeisValidos } from "@/lib/agencia/imagens-pedido";
import { PAPEIS_IMAGEM, type LeituraImagemPedido, type PapelImagem } from "@/lib/agencia/types";

// Leitura das imagens que o operador mandou com o pedido, uma vez só, na criação.
//
// O gerador de imagem copia o layout de toda imagem inteira que recebe, por mais que
// o prompt proíba (ver ler-arte.ts). Por isso cada imagem vai para a arte só no papel
// que tem: os produtos recortados, os textos e o estilo escritos, e a imagem inteira
// só quando o papel é o layout. Esta leitura decide o que recortar e transcreve o
// resto. Fica no briefing, e as variações e as lâminas usam a mesma.

const MAX_TEXTOS = 20;

const SYSTEM_IMAGENS = `Você prepara as imagens que o operador de uma agência mandou junto de um pedido de arte. Cada imagem tem um papel, e a arte nova usa dela só o que o papel pede. Você não cria a arte: lê as imagens e devolve o que cada papel precisa.

Os papéis:
- "produtos": os produtos da imagem entram na arte, iguais a ela. Devolva o recorte de cada produto.
- "textos": nomes, preços, condições e informações da imagem viram informação da arte. Transcreva.
- "layout": a arte nova segue a organização desta imagem. Descreva a organização.
- "estilo": cores, clima e acabamento. Descreva.

Quando o operador marcou papéis numa imagem, valem exatamente esses. Quando não marcou, decida pelo pedido: o que ele disser da imagem, como "com esses copos", "com esses preços" ou "igual a essa", define o papel. Se o pedido não disser nada dela, uma foto de produto sem cara de anúncio vira "produtos", e um anúncio pronto vira "estilo". "layout" só quando o pedido falar do layout, da organização ou do modelo da imagem, ou mandar fazer igual a ela. Pedido para manter a imagem, como "não altere nada", "a mesma arte", "só troque o preço" ou "aumente a resolução", quer a mesma arte: ela fica com "layout", "textos" e "produtos".

Responda SOMENTE com um objeto JSON, com um item por imagem, na ordem em que chegaram:
{
  "imagens": [
    {
      "usar": ["produtos", "textos"],
      "produtos": [{ "mostra": "o que este recorte mostra, com a quantidade", "x": 0.1, "y": 0.2, "largura": 0.5, "altura": 0.6 }],
      "textos": ["cada informação, copiada caractere por caractere"],
      "estilo": "",
      "layout": ""
    }
  ]
}

Em "produtos", só quando "usar" tiver "produtos":
- Recorte os produtos que o pedido quer. Se ele não disser, todos os produtos anunciados, com a quantidade que aparece: três copos lado a lado continuam três copos.
- Itens juntos vão numa caixa só. Grupos em lugares diferentes da imagem, como cada sabor com o seu preço, vão em caixas separadas, no máximo ${MAX_RECORTES_POR_IMAGEM}.
- A caixa cobre o produto inteiro e não pega título, preço, chamada ou outro texto da imagem; o rótulo impresso no produto faz parte dele. Se um grupo não couber numa caixa sem texto, recorte os itens dele separados.
- As caixas usam frações da imagem, de 0 a 1, com x e y no canto superior esquerdo.
- "mostra" diz o que está na caixa, como "três copos de açaí com morango e granola".

Em "textos", só com "textos": cada nome de produto com o preço dele num item só, como "Açaí 500 ml R$ 19,90", e cada condição, data, horário ou contato num item. Copie como está, sem corrigir. Um preço leva a moeda junto do valor, mesmo que a imagem desenhe o "R$" separado. Deixe de fora o que faz parte do desenho da logo.

Em "estilo", só com "estilo": em até duas frases, de duas a quatro cores em hexadecimal com o papel de cada uma, o clima, o tipo de imagem (foto, ilustração ou design gráfico) e o tratamento dos títulos. Não descreva a composição.

Em "layout", só com "layout": em uma ou duas frases, como a imagem está organizada: onde ficam o título, o produto, o preço, os blocos de informação e a logo, e o tamanho de cada um.

Campo de papel que não está em "usar" fica vazio.`;

export interface ImagemParaLer {
  // Data URL de pé e reduzida (ver imagemParaLeitura).
  imagem: string;
  usar: PapelImagem[];
}

function lista(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim()) : [];
}

function texto(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

// O que o operador marcou manda. Sem marcação e sem resposta da IA, vale o estilo, o
// papel que menos muda a arte.
export function leituraDaImagem(bruto: unknown, marcados: PapelImagem[]): LeituraImagemPedido {
  const o = (bruto && typeof bruto === "object" ? bruto : {}) as Record<string, unknown>;
  const escolhidos = papeisValidos(o.usar);
  const usar: PapelImagem[] = marcados.length > 0 ? marcados : escolhidos.length > 0 ? escolhidos : ["estilo"];
  return {
    usar,
    produtos: usar.includes("produtos") ? normalizarRecortesDescritos(o.produtos, "o produto da imagem") : [],
    textos: usar.includes("textos") ? lista(o.textos).slice(0, MAX_TEXTOS) : [],
    estilo: usar.includes("estilo") ? texto(o.estilo) : "",
    layout: usar.includes("layout") ? texto(o.layout) : "",
  };
}

// Lança quando não consegue: sem a leitura, a imagem iria inteira e o layout dela
// voltaria na arte. Quem chama decide se avisa o operador ou deixa a fila tentar.
export async function lerImagensDoPedido(
  imagens: ImagemParaLer[],
  pedido: string,
): Promise<{ leituras: LeituraImagemPedido[]; uso: { modelo: string; entrada: number; saida: number } }> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY ausente.");

  // maxRetries 0 porque criarCompletionComRetry já tenta de novo.
  const openai = new OpenAI({ apiKey, timeout: 40_000, maxRetries: 0 });
  const completion = await criarCompletionComRetry(openai, {
    model: TEXT_PROMPT_BUILDER_MODEL,
    temperature: 0,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: SYSTEM_IMAGENS },
      {
        role: "user",
        content: [
          { type: "text", text: `PEDIDO DO OPERADOR:\n${pedido.trim() || "(sem texto)"}` },
          ...imagens.flatMap((img, i) => [
            {
              type: "text" as const,
              text: `IMAGEM ${i + 1}: ${
                img.usar.length > 0
                  ? `o operador marcou ${img.usar.map((p) => PAPEIS_IMAGEM[p].rotulo).join(", ")}.`
                  : "o operador não marcou papel; decida pelo pedido."
              }`,
            },
            { type: "image_url" as const, image_url: { url: img.imagem, detail: "high" as const } },
          ]),
        ],
      },
    ],
  });

  const resposta = JSON.parse(completion.choices[0]?.message?.content ?? "{}") as Record<string, unknown>;
  const brutas = Array.isArray(resposta.imagens) ? resposta.imagens : [];
  const leituras = imagens.map((img, i) => leituraDaImagem(brutas[i], img.usar));

  // Duas organizações não cabem numa arte: o layout fica com a primeira, e a outra
  // imagem, se não tinha outro papel, fica como estilo.
  const comUmLayout = layoutEmUmaSo(leituras.map((l, i) => ({ url: String(i), usar: l.usar })));
  return {
    leituras: leituras.map((l, i) => {
      const usar = comUmLayout[i].usar;
      if (usar.length === l.usar.length) return l;
      return { ...l, usar: usar.length > 0 ? usar : ["estilo"], layout: "" };
    }),
    uso: {
      modelo: TEXT_PROMPT_BUILDER_MODEL,
      entrada: completion.usage?.prompt_tokens ?? 0,
      saida: completion.usage?.completion_tokens ?? 0,
    },
  };
}
