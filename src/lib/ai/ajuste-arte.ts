import OpenAI from "openai";
import { TEXT_PROMPT_BUILDER_MODEL } from "./models";
import { normalizarRecortesDescritos } from "./recortes";
import type { EntradaImagem } from "./openai-image";
import type { PromptGerado } from "./prompt-builder";
import type { RecorteDescrito } from "@/lib/agencia/types";

// Ordem de edição do botão de ajuste: o que o operador pediu muda, e o resto da
// arte fica como está.
//
// Quem escreve a ordem VÊ a arte. A versão anterior só lia o prompt que gerou a
// peça e mandava ao gerador uma lista de trinta itens a preservar, mais um bloco de
// realismo de comida. A arte voltava igual, sem erro nenhum: testado com "eu queria
// o entregador em formato de desenho", ele só mudou com ordem curta e qualidade
// "medium". Por isso aqui a mudança vem primeiro e o que fica cabe numa frase.
//
// As imagens anexadas ao ajuste não vão inteiras para o gerador: ele copia o layout
// de tudo o que recebe inteiro. Num teste de 23/11/2026, "use esses copos
// como referência… organize tudo isso" com outra arte anexada devolveu uma cópia
// dela. Quem escreve a ordem já vê as imagens, então ela mesma marca o que recortar
// de cada uma, e só o recorte segue.
//
// Só o recorte não bastou. No teste real de 24/11, com os copos recortados, a ordem
// ainda trouxe por escrito o título, os cards de preço e a faixa da imagem anexada,
// porque "pareciam combinar" com o pedido. A regra de que de cada imagem entra só o
// que o pedido nomeia abre as regras das referências; com ela, a arte ficou a mesma
// e só os copos mudaram.
//
// Em 07/12/2026, numa autoescola, duas ordens erraram o alvo. "Trocar pra uma fonte mais
// bonita" virou só o parágrafo, numa serifada "mais elegante" igual à anterior, com o
// título travado no "manter". E "deixe apenas o símbolo da auto escola transparente,
// adicione também do lado direito" virou losangos vazios, "sem textos e sem carro",
// quando o símbolo era a marca d'água que já estava na arte.
//
// Na mesma noite, "tire os dois losangos vazios e coloque do lado direito o mesmo símbolo
// transparente" virou uma cópia no lugar de cada losango, do tamanho deles e uma sobre o
// céu, longe da parte clara em que fica a marca da esquerda. Agora tirar e pôr são
// mudanças separadas, e a cópia leva as medidas e o fundo do original.

const SYSTEM_AJUSTE = `Você é o finalizador de uma agência de publicidade. Recebe uma arte pronta e o pedido de mudança do operador, e escreve a ordem de edição que vai para o gerador de imagem.

O gerador refaz a imagem inteira a partir da arte. Ordem vaga faz ele devolver a arte igual, e ordem ampla faz ele mexer no que já estava certo. Escreva curto e concreto.

Responda SOMENTE com um objeto JSON:
{
  "mudanca": "como a arte deve ficar depois da edição",
  "manter": "o que fica igual",
  "referencias": [
    {
      "vai": "recorte",
      "usar": "o que o pedido traz desta imagem",
      "recortes": [{ "mostra": "o que este recorte mostra", "x": 0.1, "y": 0.4, "largura": 0.5, "altura": 0.3 }]
    }
  ]
}

Em "mudanca":
- Cubra tudo o que o pedido mandou e nada além disso.
- Olhe a arte e nomeie cada elemento como ele aparece nela, dizendo onde está.
- Quando o pedido cita algo que já está na arte, como "o símbolo transparente" ou "a marca d'água", é aquele elemento, com o desenho que ele tem nela: diga onde ele está e o que mostra. "Deixe apenas X" tira o resto que o pedido citou e mantém X como está. Não troque o desenho por uma versão vazia, só com o contorno, sem os textos ou sem a figura.
- Cópia de um elemento da arte, como "adicione também do outro lado" ou "coloque do lado direito o mesmo X", é uma cópia só, com o mesmo desenho, a mesma transparência e o mesmo tamanho do original, a não ser que o pedido diga outra quantidade ou outro tamanho. Diga quanto da largura e da altura da arte o original ocupa, como "cerca de 45% da largura e 40% da altura da arte", e peça a cópia com essas medidas. Ela vai no lado pedido, sobre o mesmo tipo de fundo do original (se ele está na parte clara, ela também) e na mesma camada dele (se ele fica por trás dos textos e enfeites, ela também), sem espelhar o desenho.
- Tirar e pôr são mudanças separadas. O que sai deixa no lugar o fundo que está em volta. O que entra vai aonde o pedido manda, na quantidade que ele diz, e singular é um só. Só ponha o novo no lugar do que saiu quando o pedido disser "no lugar", "troque" ou "substitua": tirar dois itens não traz duas cópias.
- Descreva o resultado, não a intenção. "Em formato de desenho" vira "ilustração 2D de desenho animado, com contorno preto marcado, cores chapadas e sombras simples". "Fundo mais escuro" diz qual fundo e o quanto.
- Pedido de tamanho sem número vira número: "maior" é cerca de 30% maior, e "um pouco maior" é cerca de 15%.
- Troca de letra ou fonte que não diz qual texto vale para o título e para os outros textos. A letra nova é de outra família, bem diferente da atual, descrita pelo desenho, como "cursiva caligráfica de traço fino" ou "serifada de alto contraste": "mais elegante" na mesma família volta igual.
- Texto novo vai entre aspas, exatamente como o operador escreveu, dizendo qual texto da arte ele substitui ou onde ele entra. Preço novo leva os centavos: "R$ 14" vira "R$ 14,00".
- Só entra texto que o operador escreveu ou que o pedido mandou tirar de uma imagem. Pedido de tema sem texto, como "a promoção é para Black Friday", mostra o tema com as palavras do pedido, num título ou selo que a arte já tem, sem frase nova.
- Inclua só o que deixaria a cena errada se não mudasse junto: o entregador em desenho leva junto a moto em que ele está.
- Use o espaço livre da arte. Só mova algo se o que foi pedido não couber. Mova texto primeiro: foto, pessoa e produto só saem do lugar se o pedido falar deles ou se for o único jeito.
- Texto nunca cai em cima de pessoa, produto ou outro texto.
- Pedido de estilo sem alvo, como "mais clean" ou "mais premium", mexe em fundo, efeitos e respiro. Produto, acompanhamento, texto e logo continuam na arte.
- Pedido de organizar, arrumar ou encaixar, como "organize tudo isso", vale para a arte que está sendo editada: os elementos dela, e o que entrar nela, ganham lugar, e ela continua sendo a mesma arte, com o fundo, as cores, o estilo e o desenho dos preços e das ofertas dela.
- Comida só deixa de parecer de verdade se o pedido mandar.

Em "manter":
- Uma frase curta, de até 30 palavras, com as partes da arte que ficam iguais. Por exemplo: o fundo, os demais textos, a logo, e a posição e o tamanho do que não mudou.
- Não cite nada que esteja em "mudanca".
- Não copie os textos da arte.

Quando vierem imagens de referência do ajuste:
- Elas mostram o que o operador quer trazer para a arte, como um produto, uma pessoa, um objeto, um texto ou um jeito de desenhar.
- De cada imagem entra só o que o pedido nomeia, e nada mais. Em "use esses copos", vêm os copos: o título, as frases, os preços, os cards, as faixas, os selos, as cores, o fundo e o lugar da logo dela ficam de fora, mesmo quando parecem combinar com o pedido. A arte editada continua com os textos, o desenho e a organização dela.
- "referencias" tem um item por imagem, na ordem em que chegaram, e diz o que vai de cada uma para o gerador:
  - "recorte": produto, pessoa ou objeto da imagem que entra na arte. Marque em "recortes" a caixa de cada coisa que o pedido quer, com as frações da imagem, de 0 a 1, com x e y no canto superior esquerdo. Itens juntos, como três copos lado a lado, vão numa caixa só; coisas em lugares diferentes da imagem vão em caixas separadas, no máximo 3. A caixa cobre a coisa inteira e não pega título, preço ou texto da imagem; o rótulo impresso no produto faz parte dele. "mostra" diz o que está na caixa, com a quantidade, como "três copos de açaí com granola".
  - "inteira": só quando o pedido manda seguir o layout, a composição ou o modelo da imagem, como "nesse layout", "igual a essa" ou "nesse modelo". Aí a arte passa a seguir a organização dela.
  - "nao": o pedido só usa um texto, um preço, uma cor, um clima ou um jeito de desenhar da imagem, ou não usa nada dela. Escreva na "mudanca", com palavras, o que vem dela: o texto e o preço entre aspas, exatamente como estão, e o estilo descrito como resultado. Essa imagem não vai para o gerador, então a mudança não cita o nome dela.
- Uma imagem com produto e com texto que o pedido quer vai como "recorte", e o texto entra escrito na "mudanca".
- Na "mudanca", chame cada imagem que vai para o gerador pelo nome com que ela chega, como "imagem de referência 1 do ajuste", e diga o que vem dela: "os três copos de açaí da imagem de referência 1 do ajuste".
- Produto, pessoa ou objeto trazido de uma referência mantém a forma, as cores, a quantidade e os detalhes que tem nela, no tamanho e na luz da arte.
- Pessoa trazida de uma referência vai na pose da foto, com cabeça, braços, mãos e pernas na mesma posição, e com o mesmo rosto, cabelo, corpo e roupa. A mudança diz onde ela entra e o tamanho, e não descreve outra pose, gesto ou ação para ela.
- Sem imagens de referência, "referencias" é [].`;

// O nome com que cada imagem anexada ao ajuste chega ao gerador e a quem escreve a
// ordem. É por ele que a ordem diz o que tirar de cada uma.
export function nomeDaReferenciaDoAjuste(numero: number): string {
  return `imagem de referência ${numero} do ajuste`;
}

// O que vai de cada imagem anexada para o gerador. "inteira" com layout false é a
// rede: a ordem cita a imagem, mas não deu recorte que sirva.
export type UsoDaReferencia =
  | { vai: "recortes"; usar: string; recortes: RecorteDescrito[] }
  | { vai: "inteira"; usar: string; layout: boolean }
  | { vai: "nao" };

export interface OrdemDeAjuste extends PromptGerado {
  // Ausente quando a ordem não veio do modelo: as imagens vão inteiras, como antes.
  referencias?: UsoDaReferencia[];
}

function ordemDeEdicao(mudanca: string, manter: string, comReferencias: boolean): string {
  // Com referências anexadas, "esta arte" fica ambíguo: são várias imagens.
  return `Edite ${comReferencias ? "a imagem base" : "esta arte"}. Mudança obrigatória: ${mudanca}

Essa mudança é o motivo da edição: ela precisa aparecer no resultado.

Mantenha igual: ${manter}`;
}

// "imagem de referência 1 do ajuste" sem pegar a 10 nem a 11.
function citaAReferencia(texto: string, numero: number): boolean {
  return new RegExp(`imagem de refer[eê]ncia ${numero}(?!\\d)`, "i").test(texto);
}

export function usosDasReferencias(bruto: unknown, quantas: number, mudanca: string): UsoDaReferencia[] {
  const lista = Array.isArray(bruto) ? bruto : [];
  return Array.from({ length: quantas }, (_, i): UsoDaReferencia => {
    const item = (lista[i] ?? {}) as Record<string, unknown>;
    const usar = typeof item.usar === "string" ? item.usar.trim() : "";
    if (item.vai === "inteira") return { vai: "inteira", usar, layout: true };
    // A mudança que cita a imagem precisa dela: sem o anexo, o gerador ignora a ordem.
    if (item.vai === "nao" && !citaAReferencia(mudanca, i + 1)) return { vai: "nao" };
    const recortes = normalizarRecortesDescritos(item.recortes, usar);
    return recortes.length > 0 ? { vai: "recortes", usar, recortes } : { vai: "inteira", usar, layout: false };
  });
}

export async function montarOrdemDeAjuste(
  arte: EntradaImagem,
  pedido: string,
  // Imagens que o operador anexou ao ajuste, na ordem dos nomes (1, 2, 3).
  referencias: EntradaImagem[] = [],
): Promise<OrdemDeAjuste> {
  const comReferencias = referencias.length > 0;
  const fallback = ordemDeEdicao(
    comReferencias ? `${pedido} (as imagens de referência do ajuste mostram o que o pedido cita)` : pedido,
    "tudo o que o pedido não citou, inclusive os demais textos, a logo e a posição dos elementos.",
    comReferencias,
  );
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return { prompt: fallback, usouFallback: true };

  // Sem repetição: 30s aqui mais os 85s da imagem cabem nos 120s do worker, e a
  // ordem levou até 15s nos testes. Se falhar, o pedido vai como veio.
  const openai = new OpenAI({ apiKey, timeout: 30_000, maxRetries: 0 });
  try {
    const completion = await openai.chat.completions.create({
      model: TEXT_PROMPT_BUILDER_MODEL,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: SYSTEM_AJUSTE },
        {
          role: "user",
          content: [
            { type: "text", text: `PEDIDO DO OPERADOR:\n${pedido}` },
            ...(comReferencias ? [{ type: "text" as const, text: "ARTE A EDITAR:" }] : []),
            {
              type: "image_url",
              image_url: { url: `data:${arte.mimeType};base64,${arte.base64}`, detail: "high" },
            },
            ...referencias.flatMap((r, i) => [
              { type: "text" as const, text: `${nomeDaReferenciaDoAjuste(i + 1).toUpperCase()}:` },
              {
                type: "image_url" as const,
                image_url: { url: `data:${r.mimeType};base64,${r.base64}`, detail: "high" as const },
              },
            ]),
          ],
        },
      ],
    });

    const uso = {
      modelo: TEXT_PROMPT_BUILDER_MODEL,
      entrada: completion.usage?.prompt_tokens ?? 0,
      saida: completion.usage?.completion_tokens ?? 0,
    };
    const resposta = JSON.parse(completion.choices[0]?.message?.content ?? "{}") as Record<string, unknown>;
    const { mudanca, manter } = resposta;
    if (typeof mudanca !== "string" || !mudanca.trim()) return { prompt: fallback, usouFallback: true, uso };

    return {
      prompt: ordemDeEdicao(
        mudanca.trim(),
        typeof manter === "string" && manter.trim() ? manter.trim() : "o resto da arte.",
        comReferencias,
      ),
      usouFallback: false,
      uso,
      referencias: usosDasReferencias(resposta.referencias, referencias.length, mudanca),
    };
  } catch (e) {
    console.error("[ajuste-arte] falha ao escrever a ordem, usando o pedido como veio:", e);
    return { prompt: fallback, usouFallback: true };
  }
}
