import OpenAI, { toFile } from "openai";
import { IMAGE_MODEL } from "./models";

// Imagem gerada pela OpenAI (bytes inline em base64). Carrega o prompt que a
// originou — cada variação pode ter uma direção criativa própria (ver
// PromptsGerados em prompt-builder.ts).
export interface ImagemGerada {
  base64: string;
  mimeType: string;
  promptUsado: string;
  uso?: UsoImagem;
}

// Tokens cobrados pela OpenAI nesta imagem. É o que permite gravar o custo real
// em vez de um valor fixo por qualidade: cada anexo soma tokens de entrada.
export interface UsoImagem {
  textoEntrada: number;
  imagemEntrada: number;
  imagemSaida: number;
}

// Tipo de imagem de entrada — usado para descrever o papel de cada uma pro
// modelo, já que a API de imagem da OpenAI não tem um campo estruturado de
// "papel" por imagem (só uma lista ordenada de arquivos).
export type TipoEntradaImagem =
  | "produto"
  | "referencia"
  | "referencia_pedido"
  | "logotipo"
  | "base"
  | "arte_melhorar"
  | "arte_novo_formato"
  | "fundo"
  | "elemento_extra"
  | "logo_parceiro"
  | "referencia_ajuste"
  | "capa_carrossel"
  | "recorte_pedido"
  | "layout_pedido";

export interface EntradaImagem {
  base64: string;
  mimeType: string;
  tipo: TipoEntradaImagem;
  // Rótulo próprio, para quando o papel do anexo depende do pedido: a logo de um
  // parceiro leva o nome dele, e na criação entra na arte, no ajuste só serve de consulta.
  rotulo?: string;
}

const LABELS_ENTRADA: Record<TipoEntradaImagem, string> = {
  produto: "a foto real do produto anexada pelo lojista — use como base fiel, preservando formato, cor e rótulo reais",
  referencia:
    "uma imagem de referência de estilo anexada — use só como inspiração de paleta, clima e nível de acabamento, nunca copie a composição dela, o jeito como o preço foi desenhado, nem qualquer texto, preço, marca ou logotipo que apareça nela",
  // Separado de "referencia" porque aqui o pedido pode mandar aproveitar algo da
  // imagem, como um objeto, e o rótulo vai ANTES do prompt.
  referencia_pedido:
    "a imagem de referência que o operador escolheu para este pedido, e não a arte a ser refeita — siga as instruções abaixo e aproveite dela só o que elas indicarem; nenhum texto, preço, frase, marca ou logotipo dela entra na arte, a não ser que as instruções abaixo citem",
  // O lugar e o jeito da logo são das instruções: "inclua discreta e legível" vinha antes
  // delas e ganhava. Em 07/12/2026, numa autoescola, "deixe a logo bem transparente como fundo"
  // saiu com a marca d'água e a logo opaca no canto, e o carro desenhado dentro da logo
  // virou um carro de foto na arte.
  logotipo:
    "o logotipo da marca do lojista anexado — reproduza exatamente este desenho, sem distorcer; ele entra uma vez só, a não ser que as instruções abaixo peçam mais, e o lugar, o tamanho e o jeito dele, inclusive transparente ou como marca d'água, seguem as instruções abaixo; sem instrução sobre ele, entra discreto e legível; o que está desenhado dentro da logo, como um carro ou um produto, não vira objeto separado na arte se as instruções não pedirem",
  base: "a imagem base a ser editada — aplique o ajuste pedido preservando o restante exatamente como está",
  // Existe porque o rótulo de "base" manda preservar tudo, e ele vai ANTES do
  // prompt: contradizia a instrução de reorganizar a composição.
  arte_melhorar:
    "a arte atual do cliente — mantenha a campanha, o produto e as informações comerciais visíveis nela, sem acrescentar informação nem produto, veículo, pessoa ou outro objeto de destaque que ela não tenha, e reorganize a composição conforme as instruções abaixo; quando elas mandarem mudar ou acrescentar algo, vale o que elas dizem",
  // O rótulo de "base" manda preservar tudo, inclusive o enquadramento que precisa mudar.
  arte_novo_formato:
    "a arte pronta do cliente, feita em outra proporção — é esta mesma peça que deve ser refeita no formato pedido abaixo",
  fundo:
    "uma imagem de referência de fundo anexada pelo lojista — use como base/inspiração para o novo fundo da arte, sem copiar textos ou marcas de terceiros que apareçam nela",
  elemento_extra:
    "um elemento visual adicional anexado pelo lojista (ex: selo, ícone, bandeira, embalagem) — inclua-o na arte de forma pequena, proporcional e integrada, sem competir com produto, preço ou headline",
  logo_parceiro:
    "a logo oficial de um programa ou parceiro citado no pedido — reproduza exatamente este desenho, sem redesenhar, separada da logo da marca",
  // Na prática vai com rótulo numerado (ver gerar-peca.ts), que a ordem de edição cita.
  referencia_ajuste:
    "uma imagem de referência anexada ao pedido de ajuste, e não a arte a ser editada — use dela só o que a ordem abaixo indicar; texto, preço, marca e logo dela não entram na arte se a ordem não pedir",
  // As lâminas do carrossel saem com a capa anexada: é ela que mantém a sequência
  // com cara de peça única (ver gerar-peca.ts).
  capa_carrossel:
    "a capa, primeira lâmina deste mesmo carrossel, já pronta — esta arte é a lâmina seguinte da mesma publicação: siga exatamente o sistema visual da capa (paleta, fundo, estilo da tipografia, tratamento da imagem, elementos gráficos, margens, posição e tamanho da logo) e os mesmos personagens, produto e cenário quando aparecerem, com a composição e os textos desta lâmina descritos abaixo; nenhum texto da capa se repete aqui",
  // As imagens do pedido vão assim, e não inteiras: o gerador copia o layout de toda
  // imagem inteira que recebe (ver gerar-peca.ts). Na prática vão com rótulo próprio.
  recorte_pedido:
    "um recorte de uma imagem que o operador mandou com o pedido, com um produto da peça — reproduza o que aparece nele com a mesma forma, cores, rótulo e quantidade, dentro da cena descrita abaixo; o fundo de onde ele saiu não entra",
  layout_pedido:
    "a imagem que o operador escolheu como modelo de layout — siga a organização dela: onde ficam o título, o produto, o preço, os blocos de informação e a logo, e o tamanho de cada um; os textos, os preços, as fotos, a marca e a logo dela não entram na arte",
};

// Foto de gente não é produto: com a ordem de recriar o produto em cena de estúdio, o
// gerador refazia a pessoa em outra pose (pedido do dono, 04/12/2026). Vai junto de
// toda imagem que leva o que mostra para a arte, e manda mais que a cena do prompt.
export const PESSOA_COMO_NA_FOTO =
  "se alguma pessoa desta imagem for para a arte, ela vai exatamente como está nela: a mesma pose, com cabeça, braços, mãos e pernas na mesma posição, e o mesmo rosto, expressão, cabelo, corpo e roupa — mudam só o tamanho, o lugar, o fundo em volta dela e a luz, que acompanha a da arte, e isso vale mais que qualquer descrição abaixo";

// Os papéis em que a imagem leva o que mostra para a arte. A imagem anexada ao ajuste
// recebe a regra no próprio rótulo, só quando algo dela entra (ver gerar-peca.ts).
const LEVA_PESSOA_PARA_A_ARTE = new Set<TipoEntradaImagem>(["produto", "recorte_pedido", "arte_melhorar", "arte_novo_formato"]);

function getClient(): OpenAI {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY não configurada. Adicione ao .env.local para gerar imagens.");
  }
  // A função do worker vive 120s, e a ficha já gasta uns 25s antes daqui. Estourar
  // este limite vira erro tratado, com nova tentativa pela fila; passar dele
  // seria a plataforma matando a função no meio, sem nada registrado. Pelo mesmo
  // motivo o retry fica com a fila, e não com o SDK.
  return new OpenAI({ apiKey, timeout: 85_000, maxRetries: 0 });
}

// Limite de lado da imagem de entrada — fotos de celular (12MP+) não trazem
// nenhum ganho de qualidade pro modelo e só engordam o payload/tempo de upload.
const MAX_LADO_ENTRADA = 2048;

function extensaoDoMime(mime: string): string {
  if (mime.includes("png")) return "png";
  if (mime.includes("webp")) return "webp";
  return "jpg";
}

// Reconverte qualquer imagem anexada (produto/logo/referência) para um PNG
// RGB limpo antes de mandar pra OpenAI. Existe porque fotos de celular às
// vezes chegam em variações que o endpoint de edição rejeita direto com
// "Invalid image file or mode" (ex.: JPEG em CMYK, câmeras/apps que geram
// perfis de cor incomuns) — decodificar e reexportar via sharp normaliza
// tudo isso pro mesmo formato, além de já corrigir a rotação pelo EXIF antes
// de descartar os metadados.
//
// IMPORTANTE — o sharp é OPCIONAL aqui, carregado sob demanda.
// Ele é um binário nativo e já derrubou este app inteiro em produção: na
// Vercel a libvips não subia junto e TODA rota que o importava respondia
// HTTP 500 na partida, inclusive as que nem usavam normalização. Uma
// melhoria de borda não pode ter esse poder. Se o sharp não carregar, a
// imagem segue no formato original: o pior caso volta a ser a OpenAI
// recusar um CMYK esquisito — exatamente o comportamento anterior — em vez
// do produto inteiro parar de funcionar.
type FabricaSharp = (typeof import("sharp"))["default"];
let sharpCache: FabricaSharp | null | undefined;

async function carregarSharp(): Promise<FabricaSharp | null> {
  if (sharpCache !== undefined) return sharpCache;
  try {
    sharpCache = (await import("sharp")).default;
  } catch (e) {
    console.error("[openai-image] sharp indisponível, seguindo sem normalizar:", e);
    sharpCache = null;
  }
  return sharpCache;
}

async function normalizarImagemEntrada(base64: string): Promise<{ bytes: Buffer; normalizou: boolean }> {
  const bytesOriginais = Buffer.from(base64, "base64");
  const sharp = await carregarSharp();
  if (!sharp) return { bytes: bytesOriginais, normalizou: false };

  try {
    const bytes = await sharp(bytesOriginais)
      .rotate()
      .resize({ width: MAX_LADO_ENTRADA, height: MAX_LADO_ENTRADA, fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer();
    return { bytes, normalizou: true };
  } catch (e) {
    // Arquivo que nem o sharp decodifica: manda como veio e deixa a OpenAI
    // decidir, em vez de falhar a peça aqui.
    console.error("[openai-image] falha ao normalizar, enviando original:", e);
    return { bytes: bytesOriginais, normalizou: false };
  }
}

// A API de imagem da OpenAI não tem parte estruturada de texto por imagem
// como o Gemini tinha — descrevemos cada anexo em uma frase antes do prompt.
function construirPromptComImagens(prompt: string, imagens: EntradaImagem[]): string {
  if (imagens.length === 0) return prompt;
  const descricoes = imagens.map((img, i) => {
    const papel = img.rotulo ?? LABELS_ENTRADA[img.tipo];
    return `Imagem anexada ${i + 1} é ${LEVA_PESSOA_PARA_A_ARTE.has(img.tipo) ? `${papel}; ${PESSOA_COMO_NA_FOTO}` : papel}.`;
  });
  return `${descricoes.join(" ")}\n\n${prompt}`;
}

async function gerarUma(
  client: OpenAI,
  modelo: string,
  prompt: string,
  imagens: EntradaImagem[],
  tamanho: string,
  qualidade: "low" | "medium" | "high",
  tempoMaximoMs: number | undefined,
): Promise<ImagemGerada | null> {
  const promptFinal = construirPromptComImagens(prompt, imagens);
  const opcoes = tempoMaximoMs ? { timeout: tempoMaximoMs } : undefined;

  const resp =
    imagens.length === 0
      ? await client.images.generate(
          {
            model: modelo,
            prompt: promptFinal,
            size: tamanho,
            quality: qualidade,
            background: "opaque",
          },
          opcoes,
        )
      : await client.images.edit({
          model: modelo,
          prompt: promptFinal,
          image: await Promise.all(
            imagens.map(async (img, i) => {
              const { bytes, normalizou } = await normalizarImagemEntrada(img.base64);
              // Sem normalização o arquivo continua no formato original, então
              // nome e mime precisam refletir isso — rotular um JPEG como PNG
              // faria a própria OpenAI recusar.
              const ext = normalizou ? "png" : extensaoDoMime(img.mimeType);
              const tipo = normalizou ? "image/png" : img.mimeType;
              return toFile(bytes, `${img.tipo}-${i}.${ext}`, { type: tipo });
            }),
          ),
          size: tamanho,
          quality: qualidade,
          background: "opaque",
        }, opcoes);

  const b64 = resp.data?.[0]?.b64_json;
  if (!b64) return null;
  return {
    base64: b64,
    mimeType: "image/png",
    promptUsado: prompt,
    uso: resp.usage
      ? {
          textoEntrada: resp.usage.input_tokens_details?.text_tokens ?? 0,
          imagemEntrada: resp.usage.input_tokens_details?.image_tokens ?? 0,
          imagemSaida: resp.usage.output_tokens ?? 0,
        }
      : undefined,
  };
}

export interface OpcoesGeracao {
  // Um prompt POR variação desejada — cada uma pode (e deve, quando vem do
  // prompt-builder) ter uma direção criativa própria. length define quantas
  // artes são geradas.
  prompts: string[];
  imagens?: EntradaImagem[]; // 0+ imagens de entrada (produto/referência/logo/base). Opcional.
  modelo?: string; // default: IMAGE_MODEL
  tamanho?: string; // "1024x1024" etc. default "auto" (preserva/decide automaticamente)
  qualidade?: "low" | "medium" | "high"; // default "high"
  // Quanto a chamada pode esperar, abaixo dos 85 s do cliente: o worker passa o
  // tempo que ainda sobra na função dele (ver gerar-peca.ts).
  tempoMaximoMs?: number;
}

// Gera uma imagem por prompt em paralelo (cada uma com sua própria direção
// criativa). Falhas individuais não derrubam o lote. Sem imagens de entrada
// usa /images/generations; com 1+ imagens usa /images/edits (compõe as
// imagens anexadas na arte final).
export async function gerarVariacoes(opts: OpcoesGeracao): Promise<ImagemGerada[]> {
  const client = getClient();
  const modelo = opts.modelo ?? IMAGE_MODEL;
  const tamanho = opts.tamanho ?? "auto";
  const qualidade = opts.qualidade ?? "high";
  const prompts = opts.prompts.slice(0, 4);
  const imagens = opts.imagens ?? [];

  const resultados = await Promise.allSettled(
    prompts.map((prompt) => gerarUma(client, modelo, prompt, imagens, tamanho, qualidade, opts.tempoMaximoMs)),
  );

  const geradas: ImagemGerada[] = [];
  let motivo: unknown;
  for (const r of resultados) {
    if (r.status === "fulfilled" && r.value) geradas.push(r.value);
    else if (r.status === "rejected") {
      console.error("[openai-image] falha ao gerar uma variação:", r.reason);
      motivo ??= r.reason;
    }
  }

  if (geradas.length === 0) {
    // O motivo real vai para a tela e para `geracoes`: moderação e limite de uso
    // pedem reações diferentes, e "verifique a API key" não ajudava em nenhuma. O
    // erro original segue na causa, que é onde o custo e o aviso ao operador olham.
    const detalhe = motivo instanceof Error ? `: ${motivo.message}` : "";
    throw new Error(`A OpenAI não gerou a imagem${detalhe}`, { cause: motivo });
  }
  return geradas;
}
