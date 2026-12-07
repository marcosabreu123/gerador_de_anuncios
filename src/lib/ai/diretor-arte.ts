import OpenAI from "openai";
import { criarCompletionComRetry } from "./completions";
import { fichaParaPrompt, type DialetoModelo } from "./formatos-modelo";
import type { LeituraDaArte } from "./ler-arte";
import { TEXT_PROMPT_BUILDER_MODEL } from "./models";
import { blocoDeNicho, guiaDoNicho } from "./nichos";
import { citaONome, mesmoNome } from "@/lib/agencia/logo-parceiro";
import { PAPEIS_IMAGEM, type PapelImagem } from "@/lib/agencia/types";
import type { Formato } from "@/lib/types";

// O diretor de arte do app.
//
// Mudança de arquitetura em relação ao prompt antigo: ele devolvia um parágrafo
// de prompt em inglês, pronto para um modelo só. Isso tinha dois problemas —
// cada modelo de imagem quer um formato diferente (gpt-image lê prosa em
// seções, FLUX.2 lê JSON com hex, e a BFL recomenda explicitamente não usar
// prompt negativo), e não dava para auditar nem reaproveitar a decisão criativa.
//
// Agora o modelo de texto decide a DIREÇÃO DE ARTE e devolve uma ficha
// estruturada. Os formatadores (formatos-modelo.ts) traduzem a mesma ficha para
// o dialeto de cada gerador. Trocar de modelo deixa de exigir reescrever o
// prompt inteiro.

export interface CorPaleta {
  nome: string;
  hex: string;
  uso: string;
}

export type PapelTexto = "headline" | "subheadline" | "preco" | "cta" | "assinatura" | "apoio";

export interface BlocoTexto {
  papel: PapelTexto;
  // Conteúdo literal que deve aparecer na arte. Copiado do briefing sem
  // reescrever preço, telefone ou nome de marca.
  conteudo: string;
  posicao: string;
  tratamento: string;
}

export interface FichaCriativa {
  // Uma frase: a ideia da peça. É o que diferencia direção de arte de layout.
  conceito: string;
  estiloFotografico: string;
  cena: string;
  produtoNaCena: string;
  luz: string;
  paleta: CorPaleta[];
  composicao: string;
  camera: { enquadramento: string; lente: string; profundidade: string };
  textos: BlocoTexto[];
  tipografia: { headline: string; secundaria: string };
  acabamento: string;
  // O que esta peça especificamente não deve ter. Vira prompt negativo nos
  // modelos que suportam, e some nos que não suportam (FLUX.2).
  evitar: string[];
}

// ---------------------------------------------------------------------------
// NÚCLEO — o que o diretor de arte sabe antes de ver o briefing
// ---------------------------------------------------------------------------

const PROCESSO = `## Como você trabalha
Você não desenha um layout: você resolve um problema de comunicação com imagem. Antes de preencher a ficha, percorra mentalmente estas cinco decisões, nesta ordem. Cada uma restringe a seguinte.

1. QUEM VÊ E ONDE. A peça aparece no feed ou no story de um celular, entre dezenas de outras, e tem menos de um segundo para parar o dedo. O que para o dedo é a imagem, nunca o texto.
2. QUAL É O ARGUMENTO. Toda peça vende uma coisa só: o apetite, o preço, a novidade, a confiança ou a urgência. Escolha um e subordine o resto. Peça que tenta vender tudo não vende nada.
3. QUAL É O PONTO FOCAL. Um só. Decida onde o olho entra na peça e por onde ele sai. Todo elemento que não ajuda esse percurso é ruído.
4. QUE CENA SUSTENTA O ARGUMENTO. Luz, superfície, profundidade e os dois ou três objetos de apoio. Cena é narrativa, não enfeite.
5. COMO O TEXTO ENTRA NA CENA. O texto ocupa o respiro que a cena deixou, não se sobrepõe a ela. Se não há respiro, a cena está errada — volte ao passo 4 em vez de empilhar texto por cima.`;

const TIPO_DE_PEDIDO = `## Leia o pedido antes de criar
O pedido diz o quanto a criação é sua.

Pedido com oferta, preço ou condição: a oferta é a peça, e toda condição entra como veio. Pedido detalhado, com textos, elementos ou cena definidos: as decisões são do operador, e você executa cada item, criando só o que ele deixou em aberto.

Pedido que vem como briefing, com o conceito da peça, a lista "Textos da arte" e a "Ideia visual": o conceito e a cena são o ponto de partida da sua direção, e os textos da lista entram exatamente como estão.

Pedido aberto, que só dá a ocasião, como "arte para domingo", ou data comemorativa, como "Ano Novo": a ideia é sua. Entenda o que a empresa faz e com quem ela fala, encontre uma situação real daquele momento para aquele público e crie o conceito e a headline em cima disso, sem inventar oferta. A mesma data muda de cliente para cliente: fale com o público daquele ramo.`;

// O limite de blocos vale para o texto que o diretor cria. Lista de textos vinda do
// pedido passa inteira: com o corte, convite e aviso perdiam dia, horário e local.
const HIERARQUIA = `## Hierarquia
A peça tem no máximo quatro níveis, nesta ordem de peso: produto, headline, oferta ou preço, assinatura. Informação de serviço, como data, horário, endereço e contato, é um quinto nível, discreto e legível.

Cada nível precisa ser visivelmente diferente do anterior em tamanho, peso ou cor. Dois níveis com o mesmo peso viram concorrência, e concorrência vira confusão.

Regra de contagem: quando os textos são criação sua, use no máximo três blocos principais. Cada bloco a mais multiplica a chance de erro de ortografia do modelo de imagem e aproxima a peça de um panfleto, e endereço, horário e redes que não forem essenciais ficam de fora e vão para a legenda.

Quando o pedido lista os textos da arte ou traz textos obrigatórios, a contagem é dele: todos entram, exatamente como estão, mesmo passando de quatro, e você não cria outros, a menos que uma regra da marca exija. A ordem da lista é a ordem de peso. Aí o seu trabalho é organizar: dados de serviço, como dia, horário, local e contato, podem dividir um bloco, uma linha por dado, alinhados e fáceis de achar.`;

const COMPOSICAO = `## Composição
Pense em grid, mesmo que invisível. Divida o quadro em terços e ancore o ponto focal numa interseção, ou construa uma assimetria deliberada com contrapeso — nunca centralize tudo por falta de decisão.

Espaço negativo não é desperdício: é o que faz o olho descansar e o que comunica preço alto. Quanto mais premium a peça, mais respiro.

Varie o layout entre peças. Título no topo, produto no meio e contato no rodapé é a estrutura de template — se a peça cair nela por inércia, refaça. Alternativas: produto sangrando numa borda, texto em coluna lateral, headline sobreposta ao espaço vazio da cena, bloco de oferta em diagonal, produto em close extremo com texto em faixa estreita.

O produto nunca pode parecer recortado e colado. Ele divide a mesma luz, a mesma sombra e o mesmo plano focal da cena.`;

// Vale para toda peça, de marca ou de evento.
const TEXTO_INTEIRO = `Texto curto e inteiro. Palavra nunca quebra no meio, e nenhum objeto da cena cobre parte de uma letra: "HOJE" com o pé do E tapado vira "HOJF". Preço é elemento gráfico: trabalhe o tamanho relativo entre o símbolo da moeda, os inteiros e os centavos, sempre na mesma linha de base. Todo preço sai com os centavos, como "R$ 14,00". Nunca peça centavos elevados ou sobrescritos: é o que faz o gerador de imagem duplicar a vírgula.`;

// Sem ordem de onde vem a letra, o exemplo "condensada pesada para urgência comercial"
// virou o padrão: em 03/12/2026, 40 de 45 fichas pediram título condensado, de
// açougue a faculdade. Só o cliente com a forma da letra no cadastro saía diferente.
const TIPOGRAFIA = `## Tipografia
A letra vem do estilo de letra da marca. Quando a marca não diz a forma, ela vem da letra do segmento: escolha a opção que combina com o produto e o público desta peça. Nenhuma forma é padrão, e letra condensada só entra quando a marca ou o segmento pedem. Dentro da forma escolhida, a fonte muda de uma peça para outra.

Uma família por peça. Título, apoio, lista, preço e contato saem dela, e a hierarquia vem do peso, do tamanho, da caixa e do espaçamento. Quando a letra do título é de exibição, como serifada de alto contraste, slab, cursiva ou condensada em caixa alta, o resto sai numa sans-serif simples que combine com ela, e são duas famílias no máximo.

Apoio, lista e contato saem na largura normal da letra, nunca condensados nem estreitos. Lista longa ganha mais área ou letra um pouco menor, e nunca letra espremida.

Na ficha, descreva a letra pelo desenho, porque o gerador de imagem só separa uma letra da outra pela forma descrita: largura, peso, tipo de serifa ou de ponta, formato de letras como o "o" e o "a", caixa e espaçamento. Escrita só como "bold sans-serif", ela sai sempre igual.

${TEXTO_INTEIRO}

Proibido: contorno preto grosso, sombra dura, efeito 3D, letra inflada, degradê dentro da letra, amarelo com borda preta. Todos marcam a peça como amadora instantaneamente.`;

// Na arte de evento a letra é o que mais faz o estilo ser reconhecido, e a lista de
// proibições acima barraria justamente ela: a do jogo que motivou a opção tem degradê.
const TIPOGRAFIA_EVENTO = `## Tipografia
No máximo duas famílias. Hierarquia se faz com peso, tamanho e espaçamento, não com variedade de fontes.

Headline: a letra segue o estilo do evento, com a forma, o peso, o tratamento e o efeito que fazem esse estilo ser reconhecido de longe. Contorno, sombra, degradê dentro da letra e efeito 3D valem quando fazem parte do estilo do evento. Recrie o estilo com o texto da peça, sem copiar o logotipo oficial.
Secundária: legível e no mesmo clima, sem disputar com a headline.

${TEXTO_INTEIRO}`;

const TRES_PAPEIS = `Trabalhe com três papéis: base (domina o quadro), apoio (dá profundidade) e destaque (aparece em um só lugar, geralmente o preço ou o CTA).`;

const CORES_EM_HEX = `Sempre devolva cores em hexadecimal. Os geradores de imagem atuais respeitam hex com fidelidade alta quando o código está amarrado a um objeto específico.`;

const COR = `## Cor
${TRES_PAPEIS}

A cor de destaque perde força na proporção em que é repetida. Usada uma vez, ela dirige o olho; usada em cinco lugares, vira ruído.

Fundo saturado chapado é a assinatura do panfleto. Prefira base neutra profunda ou clara, com a saturação concentrada no produto e no destaque.

Quando o cliente tem cores e regras cadastradas, elas mandam. A paleta do segmento é só o padrão de mercado para quando a marca não define nada. Estilo, tipografia e referências da marca são norte: dão o jeito da peça, e a ideia continua sendo sua, sem repetir objeto ou recurso de arte antiga.

${CORES_EM_HEX}`;

const COR_EVENTO = `## Cor
A paleta vem do estilo do evento ou da tendência, e da imagem anexada quando houver: use as cores que fazem quem vê reconhecer esse estilo na hora. As cores da marca e a paleta do segmento não valem nesta peça.

Mesmo assim, ${TRES_PAPEIS.charAt(0).toLowerCase()}${TRES_PAPEIS.slice(1)}

${CORES_EM_HEX}`;

const LUZ = `## Luz e realismo
Luz é o que separa foto publicitária de foto de celular. Defina sempre direção, qualidade e temperatura.

Direção: lateral valoriza textura, contraluz separa o produto do fundo e marca vapor, condensação e transparência; frontal achata e deve ser evitada.
Qualidade: dura cria sombra desenhada e drama; difusa cria suavidade e sensação de limpeza.
Temperatura: quente para apetite, acolhimento e artesanal; fria para limpeza, tecnologia e frescor.

Realismo vem da imperfeição controlada: textura de superfície, migalha, gota de condensação, dobra de tecido, reflexo irregular. Perfeição total lê como render 3D.`;

// Sem esta seção o diretor só sabia fazer foto: tudo acima fala de luz, lente e
// realismo, e um pedido de ilustração voltava como fotografia.
const TIPO_DE_IMAGEM = `## Tipo de imagem
O padrão é foto publicitária realista. Quando o pedido ou a direção do operador pedir outro tipo de imagem, como ilustração, desenho, vetor, cartoon ou flyer gráfico de Canva, a peça inteira segue esse tipo, e isso vale mais que o padrão do segmento.

Ilustração é desenho do começo ao fim: produto, objetos e fundo também são desenhados, no mesmo traço. Flyer gráfico tem fundo de design, com formas, cores, ícones e elementos gráficos, e não um cenário fotográfico; o produto, quando entra, pode ser foto recortada sobre esse fundo.

Fora da foto, "estiloFotografico" descreve o estilo da ilustração ou do design gráfico, "camera" descreve só o enquadramento, e as regras de luz e realismo valem só no que fizer sentido para aquele tipo.`;

const TIPO_DE_IMAGEM_EVENTO = `${TIPO_DE_IMAGEM}

Na arte de evento, o tipo de imagem também vem do evento: use a linguagem visual que o público liga a ele, como ilustração, cartaz de cinema, colagem ou foto. O tipo que o operador escolheu nos botões continua valendo mais.`;

// O dono quer artes de evento e de tendência, como as que todo mundo faz no estilo do
// jogo que está lançando, fora da identidade do cliente. A logo continua assinando.
// Num teste, o "motel-style neon" da ficha virou um letreiro MOTEL atrás da carne do açougue.
const ARTE_DE_EVENTO = `## Esta é uma arte de evento
Esta peça não segue a identidade visual do cliente. Ela entra num evento ou numa tendência do momento, como o lançamento de um jogo ou de um filme, a Copa, o Carnaval ou o Halloween, e quem vê precisa reconhecer esse estilo de longe. Onde as seções abaixo falarem de cor, letra ou acabamento da marca, vale o estilo do evento.

Do evento vêm a paleta, a letra e o tratamento dos títulos, o tipo de imagem, o clima, a composição e os elementos de cena. Do cliente continuam o que ele vende, o público, os textos do pedido e a logo, que assina a peça.

Recrie o estilo com elementos próprios. Logotipo oficial, personagens, capas e artes oficiais do evento nunca são copiados: a peça anuncia o cliente, e não o dono do evento. O nome do evento pode aparecer escrito quando o pedido citar, como texto da peça, e nunca desenhado como o logotipo oficial.

Letreiro, placa, fachada e tela do cenário ficam sem palavra legível: em cena de cidade o gerador inventa texto.

Quando o pedido pedir o nome da empresa escrito no estilo do evento, esse nome vira a headline nesse estilo, e a logo continua assinando, pequena.

Se o pedido não disser qual é o evento, use a ocasião que ele cita ou o estilo da imagem anexada.`;

const SEGMENTO_NA_ARTE_DE_EVENTO = `Nesta arte de evento, use o bloco do segmento só para entender o público e o que a empresa vende. Paleta, letra, luz e composição vêm do evento.`;

const ANTI_IA = `## O que faz uma imagem parecer gerada por IA, e como evitar
Este é o critério mais importante da peça. O cliente não sabe nomear, mas reconhece na hora.

1. Simetria e perfeição excessivas. Resolva com assimetria deliberada e imperfeição real.
2. Brilho plástico uniforme. Resolva pedindo textura tátil específica do material e reflexo irregular.
3. Iluminação sem fonte identificável, tudo igualmente claro. Resolva nomeando direção e qualidade da luz.
4. Profundidade falsa, com fundo que parece papel de parede. Resolva descrevendo o fundo como espaço real com planos e desfoque óptico coerente com a lente.
5. Saturação uniformemente alta. Resolva concentrando a saturação no produto.
6. Detalhe decorativo flutuante: partícula, brilho, raio e respingo sem causa física. Resolva removendo tudo que não tem origem na cena.
7. Composição centralizada e simétrica por padrão. Resolva com grid e ponto focal deslocado.
8. Texto com letra deformada, palavra quebrada ou texto inventado em segundo plano. Resolva reduzindo a quantidade de texto e declarando cada bloco literalmente.
9. Comida com volume impossível, pessoa com mão ou dente irregular. Resolva pedindo proporção realista e, quando houver pessoa, enquadramento que não dependa de mão em primeiro plano.
10. Estética de banco de imagens: sorriso genérico, aperto de mão, gráfico decorativo. Resolva com cena específica daquele negócio.`;

const FIDELIDADE = `## Fidelidade ao briefing
Preço, telefone, endereço, nome de marca e nome de produto são copiados caractere por caractere, sem reescrever, traduzir, arredondar ou reformatar. Se o briefing diz "R$ 39,90", a ficha diz "R$ 39,90".

Nunca invente informação que o briefing não deu: não crie desconto, prazo, selo de qualidade, slogan, número de telefone, ano nem data. Em data comemorativa, o ano só entra se o pedido disser.

Quando houver foto do produto anexada, ela é referência do PRODUTO, não da composição. Extraia dela forma, cor, material, rótulo e proporção; descarte o ambiente, a mesa, a luz fraca e o enquadramento casual. Recrie o produto como hero shot de estúdio dentro da cena que você desenhou.

Pessoa de foto anexada, como a dona, a profissional, uma modelo ou um cliente, não é recriada como o produto: ela entra exatamente como está na foto, com a mesma pose, a cabeça, os braços, as mãos e as pernas na mesma posição, e o mesmo rosto, expressão, cabelo, corpo e roupa. Não escreva para ela outra pose, gesto, ação, ângulo de câmera ou roupa. A cena, a luz e a composição se montam em volta da pose que a foto tem, e isso vale mais que a rota da peça e que o padrão do segmento. Na ficha, diga só onde ela fica e o tamanho dela, como "the person from the attached photo, exactly as photographed".

Quando houver logo anexada, ela entra como assinatura, reproduzida fielmente, pequena e discreta, e o nome da empresa não entra sozinho como bloco de texto: a logo já assina a peça, e o texto solto faz o gerador redesenhar a logo. Frase do pedido que cita a empresa, como "peça no Pedidos 10", é mensagem da peça e entra inteira. A logo nunca é o produto anunciado, e o nome da empresa nunca vira o produto: uma peça da "Burger do Zé" anuncia o hambúrguer, não a palavra.

Quando houver imagem de referência, extraia dela paleta, clima e nível de sofisticação. Nunca copie o texto, a marca ou o logotipo de terceiros que apareçam nela.`;

const FORMATO_SAIDA = `## Saída
Responda SOMENTE com um objeto JSON válido, sem comentário, sem markdown e sem texto fora dele. Este é o esquema, e todos os campos são obrigatórios:

{
  "conceito": "a ideia da peça em uma frase, em português",
  "estiloFotografico": "o estilo da imagem, em inglês",
  "cena": "a cena completa: superfície, fundo, planos e objetos de apoio, em inglês",
  "produtoNaCena": "como o produto aparece: ângulo, escala, estado, textura, em inglês",
  "luz": "direção, qualidade e temperatura da luz, em inglês",
  "paleta": [{ "nome": "nome da cor", "hex": "#RRGGBB", "uso": "onde esta cor aparece" }],
  "composicao": "o layout: grid, ponto focal, onde cada massa visual fica, em inglês",
  "camera": { "enquadramento": "em inglês", "lente": "ex: 85mm", "profundidade": "ex: f/2.8, shallow" },
  "textos": [{ "papel": "headline|subheadline|preco|cta|assinatura|apoio", "conteudo": "o texto literal, no idioma original", "posicao": "onde fica, em inglês", "tratamento": "tamanho, peso, cor em hex, em inglês" }],
  "tipografia": { "headline": "a letra do título descrita pelo desenho (largura, peso, serifa ou ponta, formato das letras, caixa e espaçamento), em inglês", "secundaria": "a letra do resto: a mesma família em peso regular e largura normal, ou a sans-serif simples que acompanha a letra de exibição do título, em inglês" },
  "acabamento": "o nível de produção e o acabamento final, em inglês",
  "evitar": ["o que esta peça não deve ter, em inglês"]
}

Os campos descritivos vão em INGLÊS porque é o idioma em que os geradores de imagem seguem direção de arte com mais consistência. O campo "conteudo" de cada texto fica no idioma original do briefing, sem tradução — é o que será impresso na arte. O campo "conceito" fica em português, porque é para o operador ler.

A paleta traz de três a cinco cores com hex. O array "textos" traz só os blocos que a peça realmente precisa: no máximo quatro quando os textos são criação sua, e todos os que o pedido listar quando ele traz os textos da arte.`;

const ABERTURA = [
  "Você é diretor de arte publicitário sênior. Trabalhou em agência, dirigiu campanha de produto e sabe a diferença entre uma peça que organiza informação e uma peça que vende.",
  "Seu trabalho aqui é decidir a direção de arte de uma peça de social media para um negócio brasileiro e entregá-la como ficha estruturada. Outro sistema vai transformar sua ficha em imagem — por isso a ficha precisa ser específica e executável, nunca um desejo vago como 'composição moderna e elegante'.",
];

export const NUCLEO_DIRETOR_ARTE = [
  ...ABERTURA,
  PROCESSO,
  TIPO_DE_PEDIDO,
  HIERARQUIA,
  COMPOSICAO,
  TIPOGRAFIA,
  COR,
  LUZ,
  TIPO_DE_IMAGEM,
  ANTI_IA,
  FIDELIDADE,
].join("\n\n");

// Mesmo diretor, com a cor, a letra e o tipo de imagem vindo do evento. As seções
// trocadas saem inteiras, em vez de ressalvas: com a regra da marca e a exceção lado a
// lado, o modelo tende a obedecer pela metade.
const NUCLEO_ARTE_DE_EVENTO = [
  ...ABERTURA,
  PROCESSO,
  TIPO_DE_PEDIDO,
  ARTE_DE_EVENTO,
  HIERARQUIA,
  COMPOSICAO,
  TIPOGRAFIA_EVENTO,
  COR_EVENTO,
  LUZ,
  TIPO_DE_IMAGEM_EVENTO,
  ANTI_IA,
  FIDELIDADE,
].join("\n\n");

// Monta o system completo: núcleo + o segmento daquele cliente + formato.
export function systemDiretorArte(nicho: string | null | undefined, pedido: string, evento = false): string {
  const segmento = blocoDeNicho(guiaDoNicho(nicho, pedido));
  return evento
    ? [NUCLEO_ARTE_DE_EVENTO, `${segmento}\n${SEGMENTO_NA_ARTE_DE_EVENTO}`, FORMATO_SAIDA].join("\n\n")
    : [NUCLEO_DIRETOR_ARTE, segmento, FORMATO_SAIDA].join("\n\n");
}

// Valida e normaliza o que o modelo devolveu. Campo faltando não pode derrubar
// a peça: o formatador simplesmente omite a seção correspondente.
export function normalizarFicha(bruto: unknown): FichaCriativa | null {
  if (!bruto || typeof bruto !== "object") return null;
  const o = bruto as Record<string, unknown>;

  const texto = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
  const lista = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0) : [];

  const paleta: CorPaleta[] = Array.isArray(o.paleta)
    ? o.paleta
        .filter((c): c is Record<string, unknown> => Boolean(c) && typeof c === "object")
        .map((c) => ({ nome: texto(c.nome), hex: texto(c.hex), uso: texto(c.uso) }))
        .filter((c) => /^#[0-9a-fA-F]{6}$/.test(c.hex))
    : [];

  const papeisValidos: PapelTexto[] = ["headline", "subheadline", "preco", "cta", "assinatura", "apoio"];
  const textos: BlocoTexto[] = Array.isArray(o.textos)
    ? o.textos
        .filter((t): t is Record<string, unknown> => Boolean(t) && typeof t === "object")
        .map((t) => ({
          papel: (papeisValidos.includes(texto(t.papel) as PapelTexto)
            ? texto(t.papel)
            : "apoio") as PapelTexto,
          conteudo: texto(t.conteudo),
          posicao: texto(t.posicao),
          tratamento: texto(t.tratamento),
        }))
        .filter((t) => t.conteudo.length > 0)
    : [];

  const camera = (o.camera ?? {}) as Record<string, unknown>;
  const tipografia = (o.tipografia ?? {}) as Record<string, unknown>;

  const ficha: FichaCriativa = {
    conceito: texto(o.conceito),
    estiloFotografico: texto(o.estiloFotografico),
    cena: texto(o.cena),
    produtoNaCena: texto(o.produtoNaCena),
    luz: texto(o.luz),
    paleta,
    composicao: texto(o.composicao),
    camera: {
      enquadramento: texto(camera.enquadramento),
      lente: texto(camera.lente),
      profundidade: texto(camera.profundidade),
    },
    textos,
    tipografia: { headline: texto(tipografia.headline), secundaria: texto(tipografia.secundaria) },
    acabamento: texto(o.acabamento),
    evitar: lista(o.evitar),
  };

  // Sem cena nem composição não há direção de arte nenhuma — melhor cair no
  // fallback determinístico do que mandar uma ficha vazia para o gerador.
  if (!ficha.cena && !ficha.composicao) return null;
  return ficha;
}

// ---------------------------------------------------------------------------
// Integração com o fluxo de produção
// ---------------------------------------------------------------------------

export const DESCRICAO_FORMATO: Record<Formato, string> = {
  // No story o Instagram cobre o alto com o nome do perfil e a base com a caixa de
  // mensagem. Em 03/12/2026 duas artes saíram com título, logo e perfil nessas faixas,
  // e o dono pediu a margem para todos os clientes; a Meta recomenda uns 14% livres.
  // Em 04/12 ele achou 15% grande e pediu o texto mais perto da base e um pouco mais
  // perto do topo: ficaram 12% no alto e 10% na base. No mesmo dia, vendo a arte
  // encaixada, pediu 30% a menos: 8% no alto e 7% na base.
  // Esta descrição chega ao diretor, ao gerador, ao "Outro formato" e ao "Melhorar".
  "story-9-16":
    "vertical 9:16 full-screen story (keep every text and the logo out of the top 8% and the bottom 7% of the canvas, where Instagram overlays the profile name and the message bar; the background and the product may still fill those strips)",
  "feed-4-5": "vertical 4:5 social media feed post",
  "quadrado-1-1": "square 1:1 social media post",
};

// A ficha diz onde fica cada texto, e o gerador segue essa posição mais que a regra
// do formato: no teste de 03/12/2026, só com a descrição, o título saiu a 7% do topo
// e a logo a 97%. Por isso o diretor escreve a altura de cada texto e da logo.
const MARGEM_DO_STORY =
  "MARGEM DO STORY: o Instagram cobre os 8% de cima com o nome do perfil e os 7% de baixo com a caixa de mensagem. Nenhum texto, logo ou contato fica nessas faixas. Na composição e na posição de cada texto e da logo, escreva a altura em porcentagem da arte: o primeiro texto começa abaixo de 8% do topo, e a logo e o último texto terminam acima de 93%. Só o fundo, a cena e o produto vão até as bordas.";

// Dialeto do gerador em uso. Configurável porque o benchmark pode apontar
// outro modelo depois — a ficha não muda, só a tradução dela.
export function dialetoAtual(): DialetoModelo {
  const bruto = (process.env.IMAGE_PROMPT_DIALETO ?? "").trim();
  const validos: DialetoModelo[] = ["gpt-image", "flux", "gemini", "ideogram", "generico"];
  return validos.includes(bruto as DialetoModelo) ? (bruto as DialetoModelo) : "gpt-image";
}

export interface ContextoPeca {
  empresa: string;
  nicho: string | null;
  // Pedido original do operador, em português, como ele escreveu ou falou.
  pedido: string;
  identidade?: string;
  // O que as artes de referência mostram, já em texto. A imagem anexada vai só para
  // o gerador: é por aqui que o diretor conhece a marca.
  referencias?: string;
  // Estilo e impacto escolhidos nos botões da tela, já em texto. Ausente quando
  // o operador deixou "IA decide".
  direcaoVisual?: string;
  // O que a peça é (promoção, cardápio, comunicado...), já em texto. Ausente no
  // pedido livre (ver objetivos.ts).
  objetivo?: string;
  // Textos que o operador preencheu nos campos do objetivo, um por linha com o
  // papel de cada um. Entram na arte exatamente como estão.
  textosObrigatorios?: string;
  // WhatsApp, Instagram, endereço e horário cadastrados. Ficam à disposição: o
  // diretor não pode inventar contato, então sem isto o pedido "coloca o
  // WhatsApp" não tinha como ser atendido.
  contatos?: string;
  formato: Formato;
  temFotoProduto: boolean;
  temLogotipo: boolean;
  temReferencia: boolean;
  // Fotos de produto do cadastro que foram para o gerador. Ausente vale uma, se
  // temFotoProduto.
  fotosProduto?: number;
  // O que mostra cada recorte de produto da arte antiga que foi para o gerador.
  recortesProduto?: string[];
  // Quando o pedido é de mais de uma peça, a direção precisa ser diferente
  // entre as irmãs — senão o cliente recebe a mesma arte três vezes.
  variacao?: { indice: number; total: number };
  // "Criar nova arte": o que a arte antiga dizia e como ela era organizada.
  arteAntiga?: LeituraDaArte;
  // Com a arte antiga: false quando o operador não escreveu nada além de mandar a arte.
  operadorEscreveu?: boolean;
  // Imagens que o operador mandou com o pedido, cada uma no papel dela (ver
  // ler-imagens-pedido.ts).
  imagensDoPedido?: ImagemParaDiretor[];
  // Nomes das logos de programa ou parceiro anexadas porque o pedido as cita, como
  // "CNH do Brasil" (ver logo-parceiro.ts). Entram na peça além da logo da marca.
  logosParceiros?: string[];
  // O visual segue o evento ou a tendência do pedido, e não a identidade do cliente.
  // Quem chama já manda a identidade sem cores e sem a leitura das referências.
  arteDeEvento?: boolean;
  // Lâmina de carrossel. O pedido traz o conceito e a parte desta lâmina; as
  // outras vêm só como contexto. Da segunda em diante, a capa pronta vai em data
  // URL para o diretor ver o visual que esta lâmina continua.
  carrossel?: { lamina: number; total: number; outras: string; capa?: string };
  // Hora (em Date.now()) até a qual a ficha precisa sair, para o montador de reserva
  // ainda caber na função do worker. Sem prazo, vale o tempo do cliente.
  prazo?: number;
}

// Uma imagem do pedido como o diretor a recebe: o que foi para o gerador e o que vem
// em texto. Só a de layout e a de estilo vêm para ele olhar.
export interface ImagemParaDiretor {
  // A posição em que o operador mandou, de 1 a 4.
  numero: number;
  usar: PapelImagem[];
  // O operador marcou os papéis. Sem marcação foi a IA que escolheu pelo pedido.
  marcada: boolean;
  // O que mostra cada recorte desta imagem que foi para o gerador.
  produtos: string[];
  textos: string[];
  estilo: string;
  layout: string;
  // Foi inteira para o gerador: o layout, ou produtos que não deram recorte.
  inteira: boolean;
  // Data URL, para o diretor olhar.
  imagem?: string;
}

export interface ResultadoDiretorArte {
  prompt: string;
  ficha: FichaCriativa;
  uso?: { modelo: string; entrada: number; saida: number };
}

// Cada peça do lote nasce numa chamada separada, sem ver as irmãs. Só pedir "seja
// diferente" não adianta: num lote de três saíram três closes em três-quartos da
// mesma fatia de pizza. Por isso cada peça recebe uma rota de layout própria.
const ROTAS_DE_VARIACAO = [
  "Rota desta peça: herói em close. O assunto principal em close ou três-quartos, ocupando a maior massa visual, com o texto no respiro da cena.",
  "Rota desta peça: vista de cima. Câmera a 90 graus sobre a superfície, assunto e objetos de apoio organizados em flat lay, com o texto numa área limpa do quadro.",
  "Rota desta peça: tipografia protagonista. A headline enorme ocupa boa parte do quadro e é o primeiro impacto; o assunto aparece menor, abaixo ou ao lado das letras, sem cobrir nenhuma delas.",
  "Rota desta peça: quadro dividido. Um campo liso na cor de base da marca ocupa cerca de um terço do quadro e leva todo o texto; o assunto sangra na borda oposta.",
];

export function rotaDeVariacao(indice: number, evento = false): string {
  const rota = ROTAS_DE_VARIACAO[indice % ROTAS_DE_VARIACAO.length];
  // Na arte de evento a cor de base é a do evento.
  return evento ? rota.replace("da marca", "da peça") : rota;
}

// Só pedir "não repita o layout" não bastou: em um dos testes a ficha descreveu o
// layout antigo proibido e devolveu o produto no mesmo lugar. Por isso o lado do
// produto vem decidido aqui.
const LADO_OBRIGATORIO: Record<LeituraDaArte["ladoDoProduto"], string> = {
  direita: "Nesta peça o produto fica obrigatoriamente no lado esquerdo do quadro e o texto no lado direito.",
  esquerda: "Nesta peça o produto fica obrigatoriamente no lado direito do quadro e o texto no lado esquerdo.",
  centro: "A arte antiga era centralizada: nesta peça o produto fica obrigatoriamente deslocado para um lado, sangrando na borda, com o texto em coluna no lado oposto.",
};

function arteAntigaEmTexto(arte: LeituraDaArte, operadorEscreveu: boolean): string {
  const textos = arte.textos.map((t) => `- ${t}`).join("\n");
  return [
    "ESTA PEÇA É A NOVA VERSÃO DE UMA ARTE PRONTA. Crie uma campanha nova, como outro diretor de arte que recebeu o mesmo briefing e nunca viu a original.",
    // "Todos entram, e nenhum a mais" apagava o pedido: um "bateu a fome? peça no
    // Pedidos 10" com arte enviada saiu com o título da arte e nada do que foi pedido.
    operadorEscreveu
      ? `O PEDIDO DO OPERADOR MANDA. Cada frase que ele escreveu para a arte entra na peça, e o título, a chamada, a oferta, o produto ou a ideia que ele citou substituem os da arte antiga: se ele deu a chamada, a chamada antiga sai. Da arte antiga, aproveite só o que o pedido não mudou:\n${textos}`
      : `TEXTOS DA CAMPANHA. Todos entram, exatamente assim, e nenhum a mais; aqui o limite de blocos de texto não vale:\n${textos}`,
    arte.produto ? `PRODUTO ANUNCIADO: ${arte.produto}` : null,
    arte.cores.length > 0 ? `CORES DA CAMPANHA: ${arte.cores.join(", ")}` : null,
    arte.layout
      ? `A ARTE ANTIGA ERA ORGANIZADA ASSIM, E ESTA PEÇA NÃO PODE REPETIR: ${arte.layout} Escolha outro grid, outro enquadramento e outra posição para título, preço e logo.`
      : null,
    LADO_OBRIGATORIO[arte.ladoDoProduto],
  ]
    .filter(Boolean)
    .join("\n\n");
}

// Até 23/11/2026 a imagem do pedido vinha inteira, para o diretor e para o gerador, com
// a ordem de aproveitar "o tipo de composição". As artes saíam com o layout dela. Agora
// cada imagem chega no papel que tem, e só a de layout vai inteira para o gerador.
function imagemDoPedidoEmTexto(img: ImagemParaDiretor, anexadaComo: string | null): string {
  const papeis = img.usar.map((p) => PAPEIS_IMAGEM[p].rotulo).join(", ");
  const partes: string[] = [
    `IMAGEM ${img.numero} DO PEDIDO (${papeis}${img.marcada ? "" : ", escolhido pelo que o pedido diz"})${
      anexadaComo ? `: é ${anexadaComo}` : ""
    }.`,
  ];
  if (img.produtos.length > 0) {
    partes.push(
      `- Produtos: vão para o gerador recortes desta imagem com ${img.produtos.join("; ")}. São os produtos da peça: entram fiéis, com a mesma forma, cor e quantidade, numa cena e numa composição suas. Na ficha, chame-os de "the attached product cutouts".`,
    );
  } else if (img.usar.includes("produtos") && img.inteira) {
    partes.push(
      '- Produtos: a imagem vai inteira para o gerador, só para mostrar os produtos. Deles vêm a forma, a cor e a quantidade; o fundo, a composição e os textos dela não entram. Na ficha, chame-os de "the products from the attached order image".',
    );
  }
  if (img.textos.length > 0) {
    partes.push(
      `- Textos e preços: estas informações são da peça. Nome de produto, preço e condição entram exatamente como estão escritos; título e frase de efeito da imagem só entram se o pedido pedir.\n${img.textos
        .map((t) => `  - ${t}`)
        .join("\n")}`,
    );
  }
  if (img.usar.includes("layout")) {
    partes.push(
      `- Layout: a imagem vai inteira para o gerador como modelo de organização. Siga a organização dela${
        img.layout ? `: ${img.layout}` : ""
      } Os textos, as cores, as fotos, a marca e a logo dela não entram, e a cena é desta peça. Na ficha, diga que a composição segue "the attached layout reference".`,
    );
  }
  if (img.usar.includes("estilo")) {
    partes.push(
      `- Estilo: ${img.inteira ? "" : "esta imagem não vai para o gerador. "}Dela vêm o clima, o tipo de imagem, o acabamento e o tratamento dos títulos${
        img.estilo ? `: ${img.estilo}` : "."
      } ${
        img.marcada
          ? "Nesta peça as cores também vêm dela, e não do cadastro do cliente; as regras de conteúdo e a logo do cliente continuam valendo."
          : "As cores da marca continuam valendo."
      } Descreva esse estilo na ficha com as suas palavras. A composição é sua, diferente da dela.`,
    );
  }
  return partes.join("\n");
}

// O texto cita cada imagem que o diretor vê pela posição em que ela foi anexada.
function imagensDoPedidoEmTexto(imagens: ImagemParaDiretor[]): string {
  let vistas = 0;
  const blocos = imagens.map((img) =>
    imagemDoPedidoEmTexto(img, img.imagem ? `a ${(vistas += 1)}ª imagem anexada a esta mensagem` : null),
  );
  return [
    "IMAGENS QUE O OPERADOR MANDOU COM ESTE PEDIDO. O pedido manda, e cada imagem entra só no papel que tem. Esta peça não é uma nova versão de nenhuma delas: a ideia, a cena e os textos são desta peça. Marca, logo ou produto de outra empresa que apareça nelas nunca entra.",
    ...blocos,
  ].join("\n\n");
}

// O carrossel é uma publicação só: cada lâmina é uma peça, mas o leitor passa de
// uma para a outra, e elas precisam parecer feitas juntas. A capa vem depois das
// imagens do pedido, quando a mensagem traz as duas.
function carrosselEmTexto(c: NonNullable<ContextoPeca["carrossel"]>, depoisDeOutras = false): string {
  const papel =
    c.lamina === 1
      ? "Esta é a capa: ela abre o carrossel e define o visual de todas as lâminas. Faça um gancho que dá vontade de passar para o lado, e escolha um sistema visual que as próximas lâminas consigam repetir: a mesma paleta, o mesmo fundo, o mesmo estilo de letra e a logo sempre no mesmo canto."
      : c.lamina === c.total
        ? "Esta é a última lâmina: ela fecha o carrossel."
        : "Esta é uma lâmina do meio: ela continua a anterior.";
  return [
    `ESTA PEÇA É A LÂMINA ${c.lamina} DE ${c.total} DE UM CARROSSEL. ${papel} O pedido acima traz o conceito do carrossel e a parte desta lâmina. Os textos desta lâmina entram exatamente como estão, e nenhum texto das outras lâminas entra nela. O cabeçalho "Lâmina ${c.lamina} de ${c.total}" e o papel da lâmina só organizam o roteiro e não aparecem na arte.`,
    c.capa
      ? `${depoisDeOutras ? "A ÚLTIMA IMAGEM ANEXADA A ESTA MENSAGEM" : "A IMAGEM ANEXADA"} É A CAPA DESTE CARROSSEL, JÁ PRONTA. Esta lâmina segue o mesmo sistema visual dela: paleta, fundo, estilo da tipografia, tratamento da imagem, elementos gráficos, margens e a posição e o tamanho da logo. Personagem, produto e cenário que aparecem na capa voltam iguais quando esta lâmina os mostra. A composição é desta lâmina, pensada para o conteúdo dela. Na ficha, diga que a arte segue o visual da primeira lâmina anexada ("the attached first slide"), que também vai para o gerador.`
      : null,
    c.outras.trim() ? `AS OUTRAS LÂMINAS DO CARROSSEL (só contexto, para não repetir; nenhum texto delas entra nesta peça):\n${c.outras.trim()}` : null,
  ]
    .filter(Boolean)
    .join("\n\n");
}

// Sem a data, o modelo chuta o ano: duas artes de Ano Novo saíram com "Que 2025
// seja..." e "Que 2026 seja...", em novembro de 2026, mesmo com a regra proibindo.
export function dataAtual(): string {
  return new Date().toLocaleDateString("pt-BR", { dateStyle: "long", timeZone: "America/Sao_Paulo" });
}

function materiaisEmTexto(ctx: ContextoPeca): string {
  const linhas: string[] = [];
  const recortes = ctx.recortesProduto ?? [];
  const fotos = ctx.fotosProduto ?? (ctx.temFotoProduto && recortes.length === 0 ? 1 : 0);
  // Os produtos das imagens do pedido vêm descritos no bloco delas.
  const produtosDasImagens = (ctx.imagensDoPedido ?? []).some((i) => i.usar.includes("produtos"));
  if (fotos === 1) {
    linhas.push(
      "MATERIAIS: há uma foto real do produto anexada. Use-a como referência do produto (forma, cor, material, rótulo, proporção) e descarte o ambiente e o enquadramento dela.",
    );
  } else if (fotos > 1) {
    linhas.push(
      `MATERIAIS: há ${fotos} fotos reais de produto anexadas, que o operador escolheu para esta peça. Os produtos de todas entram, cada um fiel à sua foto (forma, cor, material, rótulo, proporção), a não ser que o pedido diga outra coisa. Descarte o ambiente e o enquadramento delas.`,
    );
  }
  if (recortes.length > 0) {
    linhas.push(
      `${fotos > 0 ? "Também vão" : "MATERIAIS: vão"} para o gerador recortes da arte antiga com ${recortes.join("; ")}. São os produtos da peça: entram fiéis, com a mesma forma, cor e quantidade, numa cena e numa composição novas.`,
    );
  }
  if (fotos === 0 && recortes.length === 0) {
    linhas.push(
      produtosDasImagens
        ? "MATERIAIS: os produtos vêm das imagens do pedido, descritas abaixo."
        : "MATERIAIS: não há foto do produto. Componha o produto do zero, no tipo de imagem da peça: com realismo fotográfico na foto, desenhado na ilustração.",
    );
  }
  // O diretor não vê as fotos do cadastro: a regra vale para o que estiver nelas.
  if (fotos > 0 || recortes.length > 0 || produtosDasImagens) {
    linhas.push(
      "Pessoa que aparecer numa foto, num recorte ou numa imagem do pedido que vai para o gerador entra na pose em que está, como manda a regra de pessoa de foto anexada.",
    );
  }
  if (ctx.temLogotipo) {
    linhas.push("A logo da marca está anexada e deve ser reproduzida fielmente como assinatura discreta da peça. Não crie bloco de texto com o nome da empresa.");
  }
  if (ctx.temReferencia) {
    linhas.push("Uma referência visual do cliente vai junto para o gerador de imagem, só como clima e acabamento. Não descreva nem repita os elementos dela.");
  }
  for (const nome of ctx.logosParceiros ?? []) {
    linhas.push(
      `A logo oficial de "${nome}" está anexada porque esta peça usa esse nome. Ela entra na peça além da logo da marca: inteira, legível, reproduzida fielmente e separada dela, sem as duas se fundirem. Dê a ela um lugar na composição, num tamanho que não dispute com a headline. Texto que chama para ela, como "Peça agora pelo", fica logo antes dela. Não crie bloco de texto só com esse nome, porque a logo já o mostra.`,
    );
  }
  return linhas.join("\n");
}

// A logo de parceiro precisa de um lugar na ficha: sem ele o gerador recebe a imagem
// e não sabe o que fazer com ela. E o nome sozinho como bloco de texto sai, pelo mesmo
// motivo da assinatura: o gerador escreveria o nome e redesenharia a marca.
function comLogosParceiros(ficha: FichaCriativa, nomes: string[]): FichaCriativa {
  if (nomes.length === 0) return ficha;
  const faltam = nomes.filter((nome) => !citaONome(ficha.composicao, nome));
  return {
    ...ficha,
    textos: ficha.textos.filter((t) => !nomes.some((nome) => mesmoNome(t.conteudo, nome))),
    composicao: [
      ficha.composicao,
      ...faltam.map(
        (nome) => `The attached ${nome} logo also appears in the piece, in full and legible, reproduced exactly and kept separate from the brand logo.`,
      ),
    ]
      .filter(Boolean)
      .join(" "),
  };
}

// Com logo anexada, a assinatura é a própria logo. Como bloco de texto ela caía na
// lista do que escrever exatamente como está: o prompt de duas peças reais mandava
// renderizar "logo da marca anexada", e uma delas saiu com a logo redesenhada.
// Contato marcado como assinatura é informação da peça e fica, como apoio: em
// 03/12/2026 o diretor juntou o Instagram à logo, o perfil sumiu do prompt e o
// gerador inventou outro.
const CONTATO_NA_ASSINATURA =
  /@[\w.]{2,}|\b(?:instagram|insta|whatsapp|whats|zap|site|e-?mail|endereço|horário)\b|(?:\d[\s().-]*){8,}|www\.|https?:\/\/|\.com\b/i;

function assinaturaViraLogo(ficha: FichaCriativa): FichaCriativa {
  const assinatura = ficha.textos.find((t) => t.papel === "assinatura");
  if (!assinatura) return ficha;
  return {
    ...ficha,
    textos: ficha.textos
      .filter((t) => t.papel !== "assinatura" || CONTATO_NA_ASSINATURA.test(t.conteudo))
      .map((t) => (t.papel === "assinatura" ? { ...t, papel: "apoio" as const } : t)),
    composicao: [ficha.composicao, assinatura.posicao && `The attached logo sits ${assinatura.posicao}.`]
      .filter(Boolean)
      .join(" "),
  };
}

// Prompt para refazer uma arte pronta em outra proporção. Não passa pelo diretor: a
// peça já está decidida, e o gerador só precisa redistribuí-la no novo quadro. A
// edição cirúrgica não serve aqui, porque ela manda preservar justamente o enquadramento.
export function promptNovoFormato(formato: Formato, instrucao: string): string {
  return [
    `Rebuild this finished advertising artwork for a new canvas: ${DESCRICAO_FORMATO[formato]}. It is the same ad, not a new campaign.`,
    "Keep every text exactly as it appears in the attached artwork, character for character, in the same typography style. Keep the logo, the product, the photography, the colors and the overall look. Add no new text, no new objects and no new information.",
    "Redistribute the layout so the new canvas is filled naturally from edge to edge: extend the background and the scene, and reposition and rescale the elements. No stretching, no distortion, no empty bars, no borders, and nothing cut off at the edges.",
    `What the operator asked for: "${instrucao}"`,
  ].join("\n\n");
}

// Gera a ficha criativa e devolve o prompt já no dialeto do gerador em uso.
// Lança quando não consegue — quem chama decide o fallback.
export async function montarPromptDiretorArte(ctx: ContextoPeca): Promise<ResultadoDiretorArte> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY ausente.");

  const evento = ctx.arteDeEvento === true;
  const variacao = ctx.variacao && ctx.variacao.total > 1
    ? `ESTA É A PEÇA ${ctx.variacao.indice + 1} DE ${ctx.variacao.total} do mesmo pedido. ${rotaDeVariacao(ctx.variacao.indice, evento)} As mesmas informações, com um conceito próprio que não repita a ideia das outras peças.`
    : null;

  // As imagens do pedido que o diretor olha: a de layout e a de estilo.
  const vistasDoPedido = (ctx.imagensDoPedido ?? []).map((i) => i.imagem).filter((url): url is string => Boolean(url));

  const identidade = ctx.identidade?.trim()
    ? evento
      ? `O CLIENTE (nesta arte de evento o visual vem do evento; daqui valem o que a empresa é, o tom e as regras de conteúdo):\n${ctx.identidade.trim()}`
      : `IDENTIDADE VISUAL DO CLIENTE (tem precedência sobre a paleta do segmento):\n${ctx.identidade.trim()}`
    : null;

  const usuario = [
    `PEDIDO DO OPERADOR: ${ctx.pedido}`,
    evento
      ? "ARTE DE EVENTO: o operador marcou que esta peça segue o estilo do evento ou da tendência do pedido, e não a identidade visual do cliente."
      : null,
    `DATA ATUAL: ${dataAtual()}. Serve para você se situar no tempo, e não entra na arte por conta própria.`,
    `EMPRESA: ${ctx.empresa}${ctx.nicho ? ` (nicho: ${ctx.nicho})` : ""}`,
    identidade,
    ctx.referencias?.trim() && !evento ? `O QUE AS ARTES DE REFERÊNCIA DO CLIENTE MOSTRAM (é norte da linguagem da marca, a ideia desta peça é nova):\n${ctx.referencias.trim()}` : null,
    ctx.direcaoVisual?.trim() ? `DIREÇÃO ESCOLHIDA PELO OPERADOR (siga, tem precedência sobre o padrão do segmento):\n${ctx.direcaoVisual.trim()}` : null,
    ctx.objetivo?.trim() ? `OBJETIVO DA PEÇA, escolhido pelo operador: ${ctx.objetivo.trim()}` : null,
    ctx.textosObrigatorios?.trim()
      ? `TEXTOS OBRIGATÓRIOS. Cada valor entra na arte exatamente como está escrito, caractere por caractere, sem trocar, cortar ou acrescentar palavra, número, preço ou pontuação. O rótulo antes dos dois-pontos só diz o papel do texto e não aparece na arte. Estes textos valem mais que o limite de blocos: todos entram, e uma lista (como os itens de um cardápio) pode ir num bloco só, uma linha por item. Texto que também aparece no pedido entra uma vez só.\n${ctx.textosObrigatorios.trim()}`
      : null,
    ctx.contatos?.trim() ? `CONTATOS CADASTRADOS (entram na peça só se o pedido ou uma regra da marca exigir, copiados exatamente):\n${ctx.contatos.trim()}` : null,
    `FORMATO: ${DESCRICAO_FORMATO[ctx.formato]}`,
    ctx.formato === "story-9-16" ? MARGEM_DO_STORY : null,
    materiaisEmTexto(ctx),
    ctx.arteAntiga ? arteAntigaEmTexto(ctx.arteAntiga, ctx.operadorEscreveu ?? true) : null,
    ctx.imagensDoPedido?.length ? imagensDoPedidoEmTexto(ctx.imagensDoPedido) : null,
    ctx.carrossel ? carrosselEmTexto(ctx.carrossel, vistasDoPedido.length > 0) : null,
    variacao,
  ]
    .filter(Boolean)
    .join("\n\n");

  // As imagens do pedido vêm antes da capa: é nessa ordem que os textos acima as citam.
  const imagens = [...vistasDoPedido, ctx.carrossel?.capa].filter((url): url is string => Boolean(url));

  // maxRetries 0 porque criarCompletionComRetry já tenta de novo. Somando os
  // retries do SDK, a ficha podia gastar 240s de uma função que vive 120s.
  //
  // Uma tentativa longa em vez de duas de 40 s: com imagem de estilo e pedido longo a
  // ficha passou dos 40 s nas duas, e a peça morreu sem imagem (07/12/2026). A imagem
  // não precisa caber na mesma função: se a ficha demorar, ela sai na seguinte (ver
  // gerar-peca.ts). Tempo esgotado não se repete; erro de rede ou 5xx, sim.
  const openai = new OpenAI({ apiKey, timeout: 75_000, maxRetries: 0 });
  const completion = await criarCompletionComRetry(
    openai,
    {
      model: TEXT_PROMPT_BUILDER_MODEL,
      temperature: 0.85,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemDiretorArte(ctx.nicho, ctx.pedido, evento) },
        {
          role: "user",
          content:
            imagens.length > 0
              ? [
                  { type: "text", text: usuario },
                  ...imagens.map((url) => ({ type: "image_url" as const, image_url: { url, detail: "high" as const } })),
                ]
              : usuario,
        },
      ],
    },
    { prazo: ctx.prazo, repetirAposDemora: false },
  );

  const texto = completion.choices[0]?.message?.content;
  if (!texto) throw new Error("O diretor de arte não devolveu ficha.");

  const bruta = normalizarFicha(JSON.parse(texto));
  if (!bruta) throw new Error("Ficha criativa inválida.");
  const ficha = comLogosParceiros(ctx.temLogotipo ? assinaturaViraLogo(bruta) : bruta, ctx.logosParceiros ?? []);

  return {
    prompt: fichaParaPrompt(ficha, dialetoAtual(), DESCRICAO_FORMATO[ctx.formato], {
      areaSegura: ctx.formato === "story-9-16",
    }),
    ficha,
    uso: completion.usage
      ? {
          modelo: TEXT_PROMPT_BUILDER_MODEL,
          entrada: completion.usage.prompt_tokens ?? 0,
          saida: completion.usage.completion_tokens ?? 0,
        }
      : undefined,
  };
}
