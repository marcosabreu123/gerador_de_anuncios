import type { FichaCriativa } from "./diretor-arte";

// Traduz a ficha criativa para o dialeto de cada gerador de imagem.
//
// Os modelos não leem prompt do mesmo jeito, e a diferença é grande o bastante
// para mudar o resultado com a mesma direção de arte:
//
// - gpt-image-2 segue prosa instrucional em seções e lida bem com prompt longo.
// - FLUX.2 aceita JSON nativamente e amarra cor por hex com fidelidade alta,
//   mas NÃO tem prompt negativo — a Black Forest Labs recomenda descrever o que
//   se quer em vez do que se quer evitar.
// - Os modelos do Gemini respondem melhor a instrução conversacional direta.
// - Ideogram é construído em cima de tipografia: o texto a renderizar vem
//   primeiro e o resto é contexto.
//
// Em todos, o texto que deve aparecer na arte vai entre aspas: é a convenção
// que os geradores atuais usam para separar texto a renderizar de descrição.

export type DialetoModelo = "gpt-image" | "flux" | "gemini" | "ideogram" | "generico";

const ORDEM_PAPEIS = ["headline", "subheadline", "preco", "cta", "assinatura", "apoio"] as const;

function textosOrdenados(ficha: FichaCriativa) {
  return [...ficha.textos].sort(
    (a, b) => ORDEM_PAPEIS.indexOf(a.papel) - ORDEM_PAPEIS.indexOf(b.papel),
  );
}

const NOME_PAPEL: Record<string, string> = {
  headline: "headline",
  subheadline: "subheadline",
  preco: "price callout",
  cta: "call to action",
  assinatura: "brand signature",
  apoio: "supporting info",
};

function linhaDeTexto(t: FichaCriativa["textos"][number]): string {
  const partes = [`${NOME_PAPEL[t.papel] ?? t.papel}: "${t.conteudo}"`];
  if (t.posicao) partes.push(`placed ${t.posicao}`);
  if (t.tratamento) partes.push(t.tratamento);
  return `- ${partes.join(" — ")}`;
}

// O Instagram sai com o símbolo antes do perfil, nunca com a palavra: pedido do dono
// em 03/12/2026, para todos os clientes. O contato chega como "Instagram: perfil" do
// cadastro, do briefing ou do diretor, e o gerador escrevia a palavra na arte.
// Só vira símbolo a palavra seguida de dois-pontos ou de @: "siga no Instagram" e
// "instagram.com/..." ficam como estão.
const INSTAGRAM_COM_NOME = /\b(?:instagram|insta)\b\s*(?::\s*|\s+(?=@))(@?[A-Za-z0-9._]+)/gi;
const PERFIL_SOLTO = /(^|\s)(@[A-Za-z0-9._]+)/;

function comSimboloDoInstagram(t: FichaCriativa["textos"][number]): FichaCriativa["textos"][number] {
  const comNome = [...t.conteudo.matchAll(INSTAGRAM_COM_NOME)];
  const perfil = (comNome.at(-1)?.[1] ?? t.conteudo.match(PERFIL_SOLTO)?.[2])?.replace(/\.+$/, "");
  if (!perfil) return t;
  const simbolo = `the Instagram logo glyph (rounded-square camera outline with a circle and a small dot) drawn right before "${perfil}", in the same color as the text, never the word "Instagram"`;
  return {
    ...t,
    conteudo: t.conteudo.replace(INSTAGRAM_COM_NOME, "$1"),
    tratamento: t.tratamento ? `${t.tratamento}; ${simbolo}` : simbolo,
  };
}

// No story o Instagram cobre o alto com o nome do perfil e a base com a caixa de
// mensagem. Só a descrição do formato não bastou: no teste de 03/12/2026 o gerador
// seguiu as posições da ficha e pôs o título a 7% do topo e a logo a 97%. Por isso a
// margem vai num bloco próprio, colado ao texto, com a altura em número. O bloco não
// cita linha de contato: quando a peça não tinha contato na lista, o gerador inventava um.
// Mesmo com o bloco, o gerador pôs o título a 9% e a logo entre 87% e 96%: a ficha
// dizia "bottom safe area", e o gerador leu como a faixa de baixo. Por isso o bloco diz
// o que é a área segura, mira dentro dela e lê alto e baixo dentro dela.
// Em 04/12/2026 o dono achou a margem grande: as faixas passaram de 15% para 12% no
// alto e 10% na base, e a mira foi para 14% do topo e 12% da base. No mesmo dia, vendo
// a arte encaixada, ele pediu 30% a menos: 8% no alto e 7% na base, com a mira a 10% do
// topo e a 9% da base.
const AREA_SEGURA_DO_STORY =
  "This is an Instagram story: the app covers the top 8% of the canvas with the profile name and the bottom 7% with the message bar, so those two strips hold only background, scene or product, never a letter, an icon or the logo. The safe area is the band between 8% and 93% of the canvas height, and every text line and the logo sit inside it: the first text line starts about 10% of the height down from the top edge, and the logo and the last text line end about 9% of the height up from the bottom edge. Wherever this prompt places a text or the logo at the top, at the bottom or in a safe area, it means the top or the bottom of this band, never the strips or the edges of the canvas. Only the background, the scene and the products run into those strips and to the edges.";

function paletaEmLinha(ficha: FichaCriativa): string {
  return ficha.paleta.map((c) => `${c.hex} (${c.nome}, ${c.uso})`).join("; ");
}

// Texto que vale para qualquer modelo: a exigência de fidelidade literal.
// Sem isto o modelo reescreve preço e telefone, que é o erro mais caro aqui.
function regraDeTexto(ficha: FichaCriativa): string {
  if (ficha.textos.length === 0) return "Do not add any text, lettering or numbers to the image.";
  return [
    "Render every text string EXACTLY as written, character for character, including currency symbols, commas and accents.",
    "Do not translate, rephrase, reformat or add any text. No extra words, no invented background text, no watermark.",
    "Keep every word whole — never break a word across lines, and never let an object cover part of a letter.",
    // Uma lista de 9 especificações numa coluna estreita saiu com a letra espremida,
    // de outra largura que a do título, e foi isso que não casou com a arte.
    "Supporting text, lists and contact lines keep the typeface's normal width: never condense or squeeze the letters to fit; give a long list more room or a slightly smaller size instead.",
    ...(ficha.textos.some(ehPreco) ? [REGRA_DE_PRECO] : []),
  ].join(" ");
}

function ehPreco(t: FichaCriativa["textos"][number]): boolean {
  return t.papel === "preco" || /\d,\d{2}/.test(t.conteudo);
}

// Centavos elevados são o que produz "R$ 189,,90". Numa rodada de 17 artes, as 3
// que subiram os centavos saíram com vírgula dupla, inclusive uma que pedia
// vírgula única no prompt, e as 14 com o preço numa linha de base só saíram limpas.
const REGRA_DE_PRECO =
  "Set each price on one single baseline: the cents may be smaller, but never raised or superscripted, and the comma appears exactly once.";

// ---------------------------------------------------------------------------
// gpt-image-2 — prosa em seções
// ---------------------------------------------------------------------------
function paraGptImage(ficha: FichaCriativa, formatoDescricao: string, areaSegura = false): string {
  const blocos: string[] = [];

  blocos.push(
    `Create a professional advertising image, ${formatoDescricao}. ${ficha.estiloFotografico}. Finish: ${ficha.acabamento}.`,
  );

  if (ficha.cena) blocos.push(`SCENE\n${ficha.cena}`);
  if (ficha.produtoNaCena) blocos.push(`SUBJECT\n${ficha.produtoNaCena}`);
  if (ficha.luz) blocos.push(`LIGHTING\n${ficha.luz}`);

  if (ficha.paleta.length) blocos.push(`COLOR\nUse exactly this palette: ${paletaEmLinha(ficha)}.`);

  const camera = [ficha.camera.enquadramento, ficha.camera.lente, ficha.camera.profundidade]
    .filter(Boolean)
    .join(", ");
  if (ficha.composicao || camera) {
    blocos.push(`COMPOSITION\n${[ficha.composicao, camera].filter(Boolean).join(". ")}.`);
  }

  if (areaSegura) blocos.push(`SAFE AREA\n${AREA_SEGURA_DO_STORY}`);

  const textos = textosOrdenados(ficha);
  if (textos.length) {
    blocos.push(
      [
        "TEXT",
        ...textos.map(linhaDeTexto),
        `Typography: headline is ${ficha.tipografia.headline || "a clean bold sans-serif"}; secondary text is ${
          ficha.tipografia.secundaria || "a legible regular sans-serif"
        }.`,
        regraDeTexto(ficha),
      ].join("\n"),
    );
  } else {
    blocos.push(`TEXT\n${regraDeTexto(ficha)}`);
  }

  if (ficha.evitar.length) blocos.push(`AVOID\n${ficha.evitar.join("; ")}.`);

  return blocos.join("\n\n");
}

// ---------------------------------------------------------------------------
// FLUX.2 — JSON nativo, hex amarrado a objeto, SEM negativo
// ---------------------------------------------------------------------------
function paraFlux(ficha: FichaCriativa, formatoDescricao: string): string {
  const textos = textosOrdenados(ficha);

  // A BFL recomenda não usar prompt negativo: o que estava em "evitar" vira
  // afirmação positiva, senão o modelo tende a desenhar justamente aquilo.
  const corpo = {
    scene: [ficha.cena, `Advertising still, ${formatoDescricao}.`].filter(Boolean).join(" "),
    subjects: [
      ficha.produtoNaCena && {
        description: ficha.produtoNaCena,
        position: "primary focal point",
        action: "presented as the hero of the composition",
      },
      ...textos.map((t) => ({
        type: "text element",
        description: `the text "${t.conteudo}" rendered exactly as written`,
        position: t.posicao || "within the composition",
        treatment: t.tratamento,
      })),
    ].filter(Boolean),
    style: [ficha.estiloFotografico, ficha.acabamento].filter(Boolean).join(", "),
    color_palette: ficha.paleta.map((c) => c.hex),
    color_match: "exact",
    color_assignments: ficha.paleta.map((c) => `${c.hex} on ${c.uso}`),
    lighting: ficha.luz,
    composition: ficha.composicao,
    typography: {
      headline: ficha.tipografia.headline,
      secondary: ficha.tipografia.secundaria,
      rule: "every string reproduced character for character, each word kept whole, no additional text anywhere in the frame",
    },
    camera: {
      angle: ficha.camera.enquadramento,
      lens: ficha.camera.lente,
      depth_of_field: ficha.camera.profundidade,
    },
    // Positivo em vez de negativo, por recomendação da própria BFL.
    quality: "sharp focus on the subject, physically accurate lighting with a single identifiable source, realistic material texture, natural asymmetry, optical depth of field",
  };

  return JSON.stringify(corpo, null, 2);
}

// ---------------------------------------------------------------------------
// Gemini / Nano Banana — instrução conversacional direta
// ---------------------------------------------------------------------------
function paraGemini(ficha: FichaCriativa, formatoDescricao: string): string {
  const textos = textosOrdenados(ficha);
  const partes: string[] = [];

  partes.push(
    `Generate a professional advertising image for social media, ${formatoDescricao}. ${ficha.estiloFotografico}.`,
  );
  if (ficha.cena) partes.push(`The scene: ${ficha.cena}`);
  if (ficha.produtoNaCena) partes.push(`The subject: ${ficha.produtoNaCena}`);
  if (ficha.luz) partes.push(`Light it like this: ${ficha.luz}`);
  if (ficha.composicao) partes.push(`Lay it out like this: ${ficha.composicao}`);
  if (ficha.paleta.length) partes.push(`Stick to this palette: ${paletaEmLinha(ficha)}.`);

  if (textos.length) {
    partes.push(
      `The image must contain exactly these text elements and nothing else:\n${textos
        .map(linhaDeTexto)
        .join("\n")}\n${regraDeTexto(ficha)}`,
    );
  } else {
    partes.push(regraDeTexto(ficha));
  }

  if (ficha.evitar.length) partes.push(`Make sure the result has none of this: ${ficha.evitar.join("; ")}.`);
  if (ficha.acabamento) partes.push(`Overall finish: ${ficha.acabamento}.`);

  return partes.join("\n\n");
}

// ---------------------------------------------------------------------------
// Ideogram — tipografia primeiro
// ---------------------------------------------------------------------------
function paraIdeogram(ficha: FichaCriativa, formatoDescricao: string): string {
  const textos = textosOrdenados(ficha);
  const partes: string[] = [];

  if (textos.length) {
    partes.push(
      `Advertising poster ${formatoDescricao} with the following text rendered exactly: ${textos
        .map((t) => `"${t.conteudo}" as the ${NOME_PAPEL[t.papel] ?? t.papel}${t.posicao ? `, ${t.posicao}` : ""}`)
        .join("; ")}.`,
    );
    partes.push(
      `Typography: ${ficha.tipografia.headline || "bold clean sans-serif"} for the headline, ${
        ficha.tipografia.secundaria || "legible sans-serif"
      } for the rest. Every word whole, no extra text.`,
    );
  } else {
    partes.push(`Advertising image ${formatoDescricao}, with no text.`);
  }

  partes.push(
    [ficha.cena, ficha.produtoNaCena, ficha.luz, ficha.composicao, ficha.estiloFotografico]
      .filter(Boolean)
      .join(". "),
  );
  if (ficha.paleta.length) partes.push(`Palette: ${paletaEmLinha(ficha)}.`);

  return partes.join("\n\n");
}

export function fichaParaPrompt(
  ficha: FichaCriativa,
  dialeto: DialetoModelo,
  formatoDescricao: string,
  opcoes: { areaSegura?: boolean } = {},
): string {
  const pronta = { ...ficha, textos: ficha.textos.map(comSimboloDoInstagram) };
  switch (dialeto) {
    case "flux":
      return paraFlux(pronta, formatoDescricao);
    case "gemini":
      return paraGemini(pronta, formatoDescricao);
    case "ideogram":
      return paraIdeogram(pronta, formatoDescricao);
    case "gpt-image":
    case "generico":
    default:
      return paraGptImage(pronta, formatoDescricao, opcoes.areaSegura);
  }
}

// Prompt negativo, para os modelos que suportam. FLUX.2 não usa.
export function negativoDaFicha(ficha: FichaCriativa): string {
  return [
    ...ficha.evitar,
    "misspelled text, broken words, extra text, watermark, logo artifacts",
    "plastic sheen, uniform flat lighting, oversaturated flat background",
    "floating particles without a source, perfect symmetry, stock photo look",
  ].join(", ");
}
