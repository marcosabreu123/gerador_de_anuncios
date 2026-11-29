import OpenAI from "openai";
import sharp from "sharp";
import { criarCompletionComRetry } from "./completions";
import { TEXT_PROMPT_BUILDER_MODEL } from "./models";
import type { EntradaImagem, TipoEntradaImagem } from "./openai-image";
import { MAX_RECORTES_POR_IMAGEM, normalizarRecorte, normalizarRecortesDescritos, type Recorte } from "./recortes";
import type { RecorteDescrito } from "@/lib/agencia/types";

// Leitura de uma arte pronta, para o modo "Criar nova arte".
//
// A arte antiga NÃO vai para o gerador de imagem. Testado em produção: com ela
// anexada, mesmo com o prompt proibindo usar a composição, a peça voltava com o
// mesmo grid, e o modelo ainda inventava telefone e endereço para cumprir a
// frase "preserve phone number, address". Aqui um modelo de visão transcreve o
// que a arte diz, e o diretor de arte cria a peça do zero com essas informações.
// Produto e logo seguem como recorte, sem carregar o layout junto.
//
// Até 23/11/2026 o produto vinha num recorte só, do item central: a arte com três
// copos de cada sabor voltou com um copo de cada. Agora vêm todos os produtos, com
// os grupos inteiros.

export interface LeituraDaArte {
  textos: string[];
  produto: string;
  cores: string[];
  layout: string;
  ladoDoProduto: "esquerda" | "direita" | "centro";
  recortesProduto: RecorteDescrito[];
  recorteLogo: Recorte | null;
  // Logos de outras marcas que a arte mostra, como a de um aplicativo de entrega ao
  // lado de "Peça agora pelo". O nome delas não está nos textos: é desenho de logo.
  logosParceiros: { nome: string; recorte: Recorte | null }[];
}

const SYSTEM_LEITURA = `Você recebe uma arte publicitária pronta e transcreve o que há nela. Não opine e não melhore nada.

Responda SOMENTE com um objeto JSON:
{
  "textos": ["cada bloco de texto da arte, copiado caractere por caractere, sem corrigir nada"],
  "produto": "o que está sendo anunciado, com a quantidade de cada item, descrito para um fotógrafo refazer: forma, cor, material e rótulo",
  "cores": ["#RRGGBB"],
  "layout": "em uma frase, como a arte está organizada: onde ficam o título, o preço, o produto e a logo",
  "ladoDoProduto": "esquerda, direita ou centro: de que lado da arte está a maior massa do produto",
  "recortesProduto": [{ "mostra": "o que este recorte mostra, com a quantidade", "x": 0.1, "y": 0.2, "largura": 0.5, "altura": 0.6 }],
  "recorteLogo": { "x": 0.8, "y": 0.05, "largura": 0.15, "altura": 0.1 },
  "logosParceiros": [{ "nome": "o nome que a logo mostra", "x": 0.6, "y": 0.85, "largura": 0.2, "altura": 0.08 }]
}

"textos" deixa de fora o que faz parte do desenho da logo e o que está impresso no rótulo do produto. Um preço é um bloco só, com a moeda junto do valor: "R$ 29,90", mesmo que a arte desenhe o "R$" menor ou separado.
"cores" traz de duas a quatro cores que definem a arte.
Os recortes usam frações da imagem, de 0 a 1, com x e y no canto superior esquerdo.
"recortesProduto" cobre todos os produtos anunciados, com a quantidade que aparece: três copos lado a lado continuam três copos. Itens juntos vão numa caixa só, e grupos em lugares diferentes da arte, como cada sabor com o seu preço, vão em caixas separadas, no máximo ${MAX_RECORTES_POR_IMAGEM}. Nenhuma caixa pode ter texto da arte dentro, como título, preço ou chamada; o rótulo impresso no produto faz parte dele. Se um grupo não couber numa caixa sem texto, recorte os itens dele separados. "mostra" diz o que está na caixa, como "três copos de açaí com morango e granola". Sem produto, ou se não der para recortar sem pegar texto, use [].
"recorteLogo" cobre só a logo de quem anuncia. Se a arte não tiver logo, ou se não der para recortar sem pegar texto, use null.
"logosParceiros" traz as logos de outras marcas que aparecem na arte, como a de um aplicativo de entrega, de um parceiro ou de um programa, cada uma com o nome que ela mostra e a caixa dela. A logo de quem anuncia e a marca impressa no rótulo do produto não entram. Sem nenhuma, use [].`;

export async function lerArte(
  arte: EntradaImagem,
): Promise<{ leitura: LeituraDaArte; uso: { modelo: string; entrada: number; saida: number } }> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY ausente.");

  // maxRetries 0 pelo mesmo motivo da ficha: criarCompletionComRetry já repete.
  const openai = new OpenAI({ apiKey, timeout: 30_000, maxRetries: 0 });
  const completion = await criarCompletionComRetry(openai, {
    model: TEXT_PROMPT_BUILDER_MODEL,
    temperature: 0,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: SYSTEM_LEITURA },
      {
        role: "user",
        content: [
          {
            type: "image_url",
            image_url: { url: `data:${arte.mimeType};base64,${arte.base64}`, detail: "high" },
          },
        ],
      },
    ],
  });

  const o = JSON.parse(completion.choices[0]?.message?.content ?? "{}") as Record<string, unknown>;
  const lista = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0) : [];

  const textos = lista(o.textos);
  // Arte sem texto legível não tem campanha para recriar: repetir com a fila é
  // melhor do que entregar uma peça sem as informações do cliente.
  if (textos.length === 0) throw new Error("Não consegui ler os textos da arte enviada.");

  const produto = typeof o.produto === "string" ? o.produto.trim() : "";
  return {
    leitura: {
      textos,
      produto,
      cores: lista(o.cores).filter((c) => /^#[0-9a-fA-F]{6}$/.test(c)),
      layout: typeof o.layout === "string" ? o.layout.trim() : "",
      ladoDoProduto: o.ladoDoProduto === "esquerda" || o.ladoDoProduto === "direita" ? o.ladoDoProduto : "centro",
      recortesProduto: normalizarRecortesDescritos(o.recortesProduto, produto || "o produto anunciado"),
      recorteLogo: normalizarRecorte(o.recorteLogo),
      logosParceiros: logosDeOutrasMarcas(o.logosParceiros),
    },
    uso: {
      modelo: TEXT_PROMPT_BUILDER_MODEL,
      entrada: completion.usage?.prompt_tokens ?? 0,
      saida: completion.usage?.completion_tokens ?? 0,
    },
  };
}

// No máximo duas, como as logos de parceiro do cadastro.
function logosDeOutrasMarcas(bruto: unknown): LeituraDaArte["logosParceiros"] {
  if (!Array.isArray(bruto)) return [];
  return bruto
    .map((item) => {
      const o = (item ?? {}) as Record<string, unknown>;
      const nome = typeof o.nome === "string" ? o.nome.trim() : "";
      return { nome, recorte: normalizarRecorte(o) };
    })
    .filter((l) => l.nome.length > 0)
    .slice(0, 2);
}

// A imagem de pé e sem a orientação no EXIF: o modelo que marca as caixas e o corte
// precisam ver a mesma coisa. Só refaz o arquivo quando ele está deitado.
export async function imagemDePe(entrada: EntradaImagem): Promise<EntradaImagem> {
  try {
    const imagem = Buffer.from(entrada.base64, "base64");
    const { orientation } = await sharp(imagem).metadata();
    if (!orientation || orientation === 1) return entrada;
    const girada = await sharp(imagem).rotate().toBuffer();
    return { ...entrada, base64: girada.toString("base64") };
  } catch {
    return entrada;
  }
}

// Largura e altura como a imagem aparece, já de pé.
export async function dimensoesDaEntrada(entrada: EntradaImagem): Promise<{ largura: number; altura: number } | null> {
  try {
    const meta = await sharp(Buffer.from(entrada.base64, "base64")).metadata();
    if (!meta.width || !meta.height) return null;
    const deitada = (meta.orientation ?? 1) >= 5;
    return deitada ? { largura: meta.height, altura: meta.width } : { largura: meta.width, altura: meta.height };
  } catch {
    return null;
  }
}

// Folga em volta do recorte: a caixa que o modelo devolve é aproximada, e cortar
// a ponta do produto é pior do que levar um pouco de fundo junto.
const MARGEM = 0.02;
const LADO_MINIMO_PX = 48;

// Nulo quando o pedaço sai pequeno demais para o gerador reconhecer alguma coisa.
export async function recortarDaArte(
  arte: EntradaImagem,
  recorte: Recorte,
  tipo: TipoEntradaImagem,
  rotulo?: string,
): Promise<EntradaImagem | null> {
  const imagem = Buffer.from(arte.base64, "base64");
  // Foto de celular chega deitada, com a orientação só no EXIF, e a caixa foi marcada
  // na imagem de pé: o corte é feito depois de girar, com as medidas já giradas.
  const meta = await sharp(imagem).metadata();
  const deitada = (meta.orientation ?? 1) >= 5;
  const width = deitada ? meta.height : meta.width;
  const height = deitada ? meta.width : meta.height;
  if (!width || !height) return null;

  const esquerda = Math.max(0, recorte.x - MARGEM);
  const topo = Math.max(0, recorte.y - MARGEM);
  const direita = Math.min(1, recorte.x + recorte.largura + MARGEM);
  const base = Math.min(1, recorte.y + recorte.altura + MARGEM);

  const area = {
    left: Math.round(esquerda * width),
    top: Math.round(topo * height),
    width: Math.min(Math.round((direita - esquerda) * width), width - Math.round(esquerda * width)),
    height: Math.min(Math.round((base - topo) * height), height - Math.round(topo * height)),
  };
  if (area.width < LADO_MINIMO_PX || area.height < LADO_MINIMO_PX) return null;

  const pedaco = await sharp(imagem).rotate().extract(area).png().toBuffer();
  return { base64: pedaco.toString("base64"), mimeType: "image/png", tipo, ...(rotulo ? { rotulo } : {}) };
}
