import { createAdminClient } from "@/lib/supabase/admin";
import { montarPrompt, montarPromptMelhorarArteExistente } from "@/lib/ai/prompt-builder";
import { montarOrdemDeAjuste, nomeDaReferenciaDoAjuste, type UsoDaReferencia } from "@/lib/ai/ajuste-arte";
import {
  INSTRUCAO_ARTE_DE_EVENTO,
  contatosParaInstrucao,
  direcaoDosControles,
  identidadeParaInstrucao,
  instrucaoDeVariacao,
  pedidoManualParaBriefing,
} from "@/lib/ai/agente-pedido";
import {
  DESCRICAO_FORMATO,
  montarPromptDiretorArte,
  promptNovoFormato,
  type ImagemParaDiretor,
} from "@/lib/ai/diretor-arte";
import { dimensoesDaEntrada, imagemDePe, lerArte, recortarDaArte, type LeituraDaArte } from "@/lib/ai/ler-arte";
import { lerImagensDoPedido } from "@/lib/ai/ler-imagens-pedido";
import { bytesParaLeitura, imagemParaLeitura, leituraParaDiretor } from "@/lib/ai/ler-referencias";
import { PESSOA_COMO_NA_FOTO, gerarVariacoes, type EntradaImagem } from "@/lib/ai/openai-image";
import { precosComCentavos } from "@/lib/ai/precos";
import { QR_NO_PROMPT } from "@/lib/ai/qr-code";
import { IMAGE_MODEL, TAMANHO_POR_FORMATO, qualidadeParaEtapa } from "@/lib/ai/models";
import { formatoMaisProximo, formatoPedidoExplicitamente } from "@/lib/image-dimensions";
import { dividirRoteiro, outrasLaminas } from "./carrossel";
import { semSaldo } from "@/lib/ai/erros-openai";
import { custoDaFalha, custoImagemPorUso, custoImagemUSD, custoTextoUSD, registrarGeracao } from "./custo";
import { enfileirar, guardarFichaNoJob } from "./fila";
import { arteDoBriefing, fotosDoBriefing, imagensDoBriefing } from "./imagens-pedido";
import { citaOParceiro, logosParceirosCitados, mesmoNome, nomePrincipal } from "./logo-parceiro";
import { orientacaoDoObjetivo, textosObrigatoriosEmTexto } from "./objetivos";
import { colarQrDaPeca, qrDaPeca, salvarQrDaPeca } from "./qr-da-peca";
import {
  MAX_IMAGENS_AJUSTE,
  operadorEscreveu,
  type BrandKit,
  type BriefingPecaManual,
  type Cliente,
  type EtapaCusto,
  type FichaGuardada,
  type ImagemDoPedido,
  type Referencia,
  type VersaoPeca,
} from "./types";
import type { Formato } from "@/lib/types";

// Produção de UMA peça, do briefing à imagem salva. Roda no worker da fila
// (sem sessão de usuário), por isso usa o client admin em tudo.
//
// Reaproveita o motor de direção de arte que já existia (montarPrompt +
// gerarVariacoes): a remodelagem trocou quem pede e como pede, não como a
// arte é construída.

const BUCKET = process.env.NEXT_PUBLIC_SUPABASE_BUCKET ?? "produtos";

// Tempo da função do worker (ver /api/fila/processar). Em 07/12/2026 a ficha de uma
// peça levou 99 s (o diretor estourou duas vezes e o montador de reserva veio depois),
// a imagem não coube nos 120 s, e a peça falhou nas três tentativas depois de 10 min.
//
// Depois da imagem ainda vêm o QR, o Storage e o banco: uns 5 s, com folga.
const FOLGA_DEPOIS_DA_IMAGEM_MS = 12_000;
// A imagem leva de 28 a 35 s (66 gerações de 02 a 07/12/2026). Com menos que isto
// sobrando depois da ficha, ela sai na passada seguinte da fila, com a ficha guardada.
const MINIMO_PARA_A_IMAGEM_MS = 50_000;
// O montador de reserva espera até 25 s: o diretor termina antes, para ele caber.
const TEMPO_DO_MONTADOR_DE_RESERVA_MS = 30_000;
// O limite do cliente da imagem (ver openai-image.ts).
const TEMPO_MAXIMO_DA_IMAGEM_MS = 85_000;
const TEMPO_MINIMO_DA_IMAGEM_MS = 30_000;

// A ficha saiu e ficou guardada no job, mas a imagem não cabe no tempo que sobra nesta
// função: o worker devolve o job à fila sem contar tentativa (ver adiarJob).
export class ImagemFicaParaDepois extends Error {
  constructor() {
    super("A imagem sai na próxima passada da fila.");
    this.name = "ImagemFicaParaDepois";
  }
}

export interface OpcoesGerarPeca {
  // O job da fila em curso: a ficha fica guardada nele.
  jobId?: string;
  // O que uma passada anterior deste mesmo job deixou pronto.
  ficha?: FichaGuardada;
  // Hora (em Date.now()) em que a função do worker precisa ter terminado tudo.
  prazoFinalMs?: number;
}

async function baixarComoEntrada(
  url: string,
  tipo: EntradaImagem["tipo"],
  rotulo?: string,
): Promise<EntradaImagem | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const mimeType = res.headers.get("content-type") ?? "image/jpeg";
    const buf = Buffer.from(await res.arrayBuffer());
    return { base64: buf.toString("base64"), mimeType, tipo, ...(rotulo ? { rotulo } : {}) };
  } catch (e) {
    // Referência indisponível não pode derrubar a peça inteira: a arte sai
    // sem aquele material, o que é melhor do que não sair.
    console.error("[gerar-peca] falha ao baixar referência:", url, e);
    return null;
  }
}

// Na criação a logo do parceiro entra na arte. No ajuste ela vai só para consulta:
// o pedido pode ser justamente para tirá-la, e o rótulo vem antes da ordem.
function rotuloDoParceiro(nome: string, ajustando: boolean): string {
  return ajustando
    ? `a logo oficial de "${nome}", só para consulta — se a arte tiver ou passar a ter essa logo, use exatamente este desenho, sem redesenhar`
    : `a logo oficial de "${nome}", que o pedido cita — ela entra na arte inteira e legível, reproduzida exatamente como está, sem redesenhar, separada da logo da marca e sem se fundir a ela`;
}

async function baixarParceiros(
  refs: Referencia[],
  ajustando: boolean,
): Promise<{ entrada: EntradaImagem; nome: string }[]> {
  const baixadas = await Promise.all(
    refs.map(async (r) => {
      const nome = nomePrincipal(r.descricao ?? "");
      const entrada = await baixarComoEntrada(r.url, "logo_parceiro", rotuloDoParceiro(nome, ajustando));
      return entrada ? { entrada, nome } : null;
    }),
  );
  return baixadas.filter((b): b is { entrada: EntradaImagem; nome: string } => Boolean(b));
}

// Imagens que o operador anexou ao pedido de ajuste. Cada uma leva o nome que a
// ordem de edição usa para dizer o que tirar dela. Sem uma delas, a ordem citaria
// uma imagem que o gerador não recebeu, então a peça falha e a fila tenta de novo.
// De pé, porque quem escreve a ordem marca nelas as caixas que serão recortadas.
async function referenciasDoAjuste(urls: string[]): Promise<EntradaImagem[]> {
  const baixadas = await Promise.all(
    urls.map((url, i) =>
      baixarComoEntrada(
        url,
        "referencia_ajuste",
        `a ${nomeDaReferenciaDoAjuste(i + 1)}, anexada pelo operador, e não a arte a ser editada — use dela só o que a ordem abaixo indicar; texto, preço, marca e logo dela não entram na arte se a ordem não pedir`,
      ),
    ),
  );
  if (baixadas.some((b) => !b)) throw new Error("Não consegui abrir uma das imagens anexadas ao ajuste.");
  return Promise.all((baixadas as EntradaImagem[]).map(imagemDePe));
}

// Troca as imagens anexadas ao ajuste pelo que a ordem disse que vai de cada uma: o
// recorte, a imagem inteira só quando o pedido usa o layout dela, ou nada quando o
// que vem dela já está escrito na ordem. Sem a resposta do modelo, elas vão inteiras.
async function soOQueOAjusteUsa(entradas: EntradaImagem[], usos: UsoDaReferencia[] | undefined): Promise<void> {
  if (!usos) return;
  const anexadas = entradas.filter((e) => e.tipo === "referencia_ajuste");
  const novas: EntradaImagem[] = [];
  for (const [i, imagem] of anexadas.entries()) {
    const uso = usos[i];
    const nome = nomeDaReferenciaDoAjuste(i + 1);
    if (!uso) {
      novas.push(imagem);
      continue;
    }
    if (uso.vai === "nao") continue;
    if (uso.vai === "recortes") {
      const recortes = await Promise.all(
        uso.recortes.map((r, j) =>
          recortarDaArte(
            imagem,
            r,
            "referencia_ajuste",
            `${uso.recortes.length > 1 ? `o recorte ${j + 1} de ${uso.recortes.length}` : "um recorte"} da ${nome}, anexada pelo operador, e não a arte a ser editada — mostra ${r.mostra}: reproduza com a mesma forma, cores, detalhes e quantidade, no tamanho, no lugar e na luz que a ordem abaixo indicar; o fundo de onde ele saiu não entra; ${PESSOA_COMO_NA_FOTO}`,
          ),
        ),
      );
      const validos = recortes.filter((r): r is EntradaImagem => Boolean(r));
      if (validos.length > 0) {
        novas.push(...validos);
        continue;
      }
    }
    // O layout pedido, ou a rede para quando o recorte não serviu: a ordem cita a
    // imagem, e sem ela o gerador ignoraria a mudança.
    novas.push({
      ...imagem,
      rotulo:
        uso.vai === "inteira" && uso.layout
          ? `a ${nome}, anexada pelo operador, e não a arte a ser editada — o pedido usa o layout dela, como a ordem abaixo descreve; texto, preço, marca e logo dela não entram na arte se a ordem não pedir`
          : `a ${nome}, anexada pelo operador, e não a arte a ser editada — dela entra só ${uso.usar || "o que a ordem abaixo indicar"}; o fundo, a composição, os textos, a marca e a logo dela ficam de fora; ${PESSOA_COMO_NA_FOTO}`,
    });
  }
  entradas.splice(0, entradas.length, ...entradas.filter((e) => e.tipo !== "referencia_ajuste"), ...novas);
}

// Materiais do cliente que entram como imagem de entrada. Limitado de
// propósito: cada imagem extra encarece e alonga a chamada. "parceiros" são os
// nomes das logos de parceiro anexadas, que o diretor de arte precisa encaixar, e
// "fotos", quantas fotos de produto do cadastro foram.
async function materiaisDaPeca(
  manual: BriefingPecaManual,
  referencias: Referencia[],
  caminho: { ajustando: boolean; mudandoFormato: boolean; semEstiloDoCliente: boolean },
): Promise<{ entradas: EntradaImagem[]; parceiros: string[]; fotos: number }> {
  const logo = referencias.find((r) => r.tipo === "logo");

  // Logo de programa ou parceiro, como a do CNH do Brasil: só quando o pedido cita o nome.
  // Na troca de formato o gerador redesenha a peça inteira, então vale também o
  // pedido que deu origem a ela: a logo que já estava na arte volta com o desenho certo.
  const citado = caminho.mudandoFormato
    ? `${manual.prompt}\n${manual.instrucaoAjuste ?? ""}`
    : caminho.ajustando
      ? manual.instrucaoAjuste
      : manual.prompt;
  const parceiros = await baixarParceiros(logosParceirosCitados(referencias, citado), caminho.ajustando);
  const nomesParceiros = parceiros.map((p) => p.nome);
  const entradasParceiros = parceiros.map((p) => p.entrada);

  // Ajuste edita uma arte pronta: ela já traz logo e produto, e anexá-los de
  // novo só dá ao modelo motivo para redesenhar o que devia preservar. A logo
  // volta apenas quando o pedido fala dela, para ele ter o desenho certo, ou quando
  // a mudança de formato faz o gerador desenhar a peça de novo.
  //
  // Ela vai só para consulta, como a do parceiro: o pedido que fala da logo pode ser
  // para tirá-la. Com o rótulo da criação ("inclua discreta e legível"), "pode tirar o
  // carro e a logo da arte" recebia junto a ordem de pôr a logo (07/12/2026).
  if (caminho.ajustando) {
    const pedeLogo = caminho.mudandoFormato || /\b(logo|logotipo|logomarca)\b/i.test(manual.instrucaoAjuste ?? "");
    const [e, anexadas] = await Promise.all([
      logo && pedeLogo
        ? baixarComoEntrada(
            logo.url,
            "logotipo",
            caminho.mudandoFormato
              ? undefined
              : "o logotipo da marca do lojista, só para consulta — se a arte tiver ou passar a ter essa logo, inteira, transparente ou como marca d'água, use exatamente este desenho, sem redesenhar; se a ordem abaixo mandar tirar a logo, ela sai da arte",
          )
        : null,
      referenciasDoAjuste(manual.imagensAjuste ?? []),
    ]);
    return { entradas: [...(e ? [e] : []), ...entradasParceiros, ...anexadas], parceiros: nomesParceiros, fotos: 0 };
  }

  // Na ordem em que o operador escolheu. Foto apagada do cadastro depois do pedido
  // simplesmente não vai.
  const ids = fotosDoBriefing(manual);
  const produtos = ids
    .map((id) => referencias.find((r) => r.id === id && r.tipo === "produto"))
    .filter((r): r is Referencia => Boolean(r));

  // Referência de estilo só quando o pedido não traz o próprio: arte para melhorar ou
  // recriar, imagem de layout ou de estilo, ou a capa do carrossel. A que o operador
  // cadastrou manda; sem ela vale a última arte aprovada, que é como os pedidos
  // seguintes saem mais perto do que já agradou. Na arte de evento nenhuma vai: ela
  // puxaria a peça de volta para a identidade do cliente.
  const estilo = caminho.semEstiloDoCliente || manual.arteDeEvento
    ? undefined
    : (referencias.find((r) => r.tipo === "referencia_visual") ??
      referencias.find((r) => r.tipo === "arte_aprovada"));

  const [fotos, outras] = await Promise.all([
    Promise.all(
      produtos.map((p, i) =>
        baixarComoEntrada(
          p.url,
          "produto",
          produtos.length > 1
            ? `a foto real de um dos produtos da peça (foto ${i + 1} de ${produtos.length}), anexada pelo lojista — use como base fiel, preservando formato, cor e rótulo reais`
            : undefined,
        ),
      ),
    ),
    Promise.all([logo && baixarComoEntrada(logo.url, "logotipo"), estilo && baixarComoEntrada(estilo.url, "referencia")]),
  ]);
  const fotosBaixadas = fotos.filter((e): e is EntradaImagem => Boolean(e));
  return {
    entradas: [...fotosBaixadas, ...outras.filter((e): e is EntradaImagem => Boolean(e)), ...entradasParceiros],
    parceiros: nomesParceiros,
    fotos: fotosBaixadas.length,
  };
}

// Recortes das imagens do pedido numa arte. Cada um é um anexo a mais no gerador.
const MAX_RECORTES_DO_PEDIDO = 4;

// As imagens que o operador mandou com o pedido, cada uma no papel dela (ver
// ler-imagens-pedido.ts). Produtos vão recortados, o layout vai inteiro, e textos e
// estilo vão para o diretor em texto; ele olha só a de layout e a de estilo.
//
// No carrossel, os textos já estão no roteiro de cada lâmina, e da segunda lâmina em
// diante o visual vem da capa: aí só os produtos seguem.
async function usarImagensDoPedido(
  imagens: ImagemDoPedido[],
  pedido: string,
  entradas: EntradaImagem[],
  ids: { pecaId: string; pedidoId: string; clienteId: string },
  etapa: EtapaCusto,
  lamina: number | undefined,
): Promise<ImagemParaDiretor[]> {
  if (imagens.length === 0) return [];
  const baixadas = await Promise.all(imagens.map((i) => baixarComoEntrada(i.url, "recorte_pedido")));
  if (baixadas.some((b) => !b)) throw new Error("Não consegui abrir uma das imagens enviadas com o pedido.");
  const originais = await Promise.all((baixadas as EntradaImagem[]).map(imagemDePe));
  const reduzidas = await Promise.all(originais.map((o) => bytesParaLeitura(Buffer.from(o.base64, "base64"))));

  // A leitura é feita na criação do pedido. Pedido de antes dela lê aqui.
  let leituras = imagens.map((i) => i.leitura);
  if (leituras.some((l) => !l)) {
    if (reduzidas.some((r) => !r)) throw new Error("Não consegui ler uma das imagens enviadas com o pedido.");
    const inicio = Date.now();
    const { leituras: lidas, uso } = await lerImagensDoPedido(
      reduzidas.map((imagem, i) => ({ imagem: imagem!, usar: imagens[i].usar })),
      pedido,
    );
    await registrarGeracao({
      tipo: "texto",
      etapa,
      modelo: uso.modelo,
      custoUsd: custoTextoUSD(uso.modelo, uso.entrada, uso.saida),
      usageRaw: { entrada: uso.entrada, saida: uso.saida, estimado: false },
      duracaoMs: Date.now() - inicio,
      ...ids,
    });
    leituras = lidas;
  }

  let recortesUsados = 0;
  const paraDiretor: ImagemParaDiretor[] = [];
  for (const [i, imagem] of imagens.entries()) {
    const leitura = leituras[i]!;
    const numero = i + 1;
    const usar = leitura.usar.filter((p) =>
      lamina === undefined ? true : lamina > 1 ? p === "produtos" : p !== "textos",
    );
    if (usar.length === 0) continue;

    const produtos: string[] = [];
    let inteira = false;
    if (usar.includes("produtos")) {
      for (const r of leitura.produtos) {
        if (recortesUsados >= MAX_RECORTES_DO_PEDIDO) break;
        const recorte = await recortarDaArte(
          originais[i],
          r,
          "recorte_pedido",
          `um recorte da imagem ${numero} que o operador mandou com o pedido — mostra ${r.mostra}, um produto da peça: reproduza com a mesma forma, cores, rótulo e quantidade, dentro da cena descrita abaixo; o fundo de onde ele saiu não entra`,
        );
        if (!recorte) continue;
        entradas.push(recorte);
        produtos.push(r.mostra);
        recortesUsados += 1;
      }
      // Sem recorte que sirva, a imagem vai inteira só para mostrar os produtos. Com o
      // layout marcado, ela já vai inteira logo abaixo.
      if (produtos.length === 0 && !usar.includes("layout")) {
        entradas.push({
          ...originais[i],
          rotulo: `a imagem ${numero} que o operador mandou com o pedido, só para mostrar os produtos da peça — use dela os produtos, com a mesma forma, cores, rótulo e quantidade; o fundo, a composição, os textos, a marca e a logo dela não entram`,
        });
        inteira = true;
      }
    }
    if (usar.includes("layout")) {
      entradas.push({
        ...originais[i],
        tipo: "layout_pedido",
        rotulo: `a imagem ${numero} que o operador mandou com o pedido, escolhida como modelo de layout — siga a organização dela: onde ficam o título, o produto, o preço, os blocos de informação e a logo, e o tamanho de cada um; os textos, os preços, as cores, as fotos, a marca e a logo dela não entram na arte`,
      });
      inteira = true;
    }

    paraDiretor.push({
      numero,
      usar,
      marcada: imagem.usar.length > 0,
      produtos,
      textos: usar.includes("textos") ? leitura.textos : [],
      estilo: usar.includes("estilo") ? leitura.estilo : "",
      layout: usar.includes("layout") ? leitura.layout : "",
      inteira,
      // O diretor olha a de layout e a de estilo: a ficha precisa descrever o que só
      // se entende vendo.
      imagem: usar.includes("layout") || usar.includes("estilo") ? (reduzidas[i] ?? undefined) : undefined,
    });
  }
  return paraDiretor;
}

// "Criar nova arte": lê a arte em vez de anexá-la (ver ler-arte.ts) e completa as
// entradas com os recortes do que o cadastro não trouxe. Foto de produto escolhida
// pelo operador e logo cadastrada têm prioridade sobre o recorte. Devolve também o
// que mostra cada recorte de produto que entrou, para o diretor saber o que tem.
async function lerArteAntiga(
  arte: EntradaImagem,
  entradas: EntradaImagem[],
  ids: { pecaId: string; pedidoId: string; clienteId: string },
  etapa: EtapaCusto,
  // A leitura que uma passada anterior do mesmo job já fez e pagou.
  guardada?: LeituraDaArte,
): Promise<{ leitura: LeituraDaArte; recortes: string[] }> {
  let leitura = guardada;
  if (!leitura) {
    const inicio = Date.now();
    const lida = await lerArte(arte);
    leitura = lida.leitura;
    await registrarGeracao({
      tipo: "texto",
      etapa,
      modelo: lida.uso.modelo,
      custoUsd: custoTextoUSD(lida.uso.modelo, lida.uso.entrada, lida.uso.saida),
      usageRaw: { entrada: lida.uso.entrada, saida: lida.uso.saida, estimado: false },
      duracaoMs: Date.now() - inicio,
      ...ids,
    });
  }

  const recortes: string[] = [];
  if (!entradas.some((e) => e.tipo === "produto")) {
    for (const r of leitura.recortesProduto) {
      const produto = await recortarDaArte(
        arte,
        r,
        "produto",
        `um recorte da arte antiga do cliente — mostra ${r.mostra}, um produto da peça: reproduza com a mesma forma, cores, rótulo e quantidade, dentro da cena descrita abaixo; o fundo e o layout da arte antiga não entram`,
      );
      if (!produto) continue;
      entradas.push(produto);
      recortes.push(r.mostra);
    }
  }
  if (leitura.recorteLogo && !entradas.some((e) => e.tipo === "logotipo")) {
    const logo = await recortarDaArte(arte, leitura.recorteLogo, "logotipo");
    if (logo) entradas.push(logo);
  }
  return { leitura, recortes };
}

// Na nova versão os textos da arte antiga voltam para a peça, e as logos de parceiro
// que ela mostrava voltam junto, mesmo que o operador não tenha escrito o nome: numa
// arte de 27/11/2026, "Peça agora pelo" voltou sem a logo do aplicativo ao lado. A
// logo cadastrada vale mais; sem cadastro, ela vai recortada da própria arte.
async function parceirosDaArteAntiga(
  arte: EntradaImagem,
  leitura: LeituraDaArte,
  referencias: Referencia[],
  entradas: EntradaImagem[],
  parceiros: string[],
): Promise<void> {
  const naArte = [...leitura.textos, ...leitura.logosParceiros.map((l) => l.nome)].join("\n");
  const faltam = logosParceirosCitados(referencias, naArte).filter(
    (r) => !parceiros.some((nome) => mesmoNome(nome, nomePrincipal(r.descricao ?? ""))),
  );
  for (const p of await baixarParceiros(faltam, false)) {
    entradas.push(p.entrada);
    parceiros.push(p.nome);
  }

  for (const logo of leitura.logosParceiros) {
    if (parceiros.length >= 2) break;
    if (!logo.recorte) continue;
    const cadastrada = referencias.some(
      (r) => r.tipo === "logo_parceiro" && Boolean(r.descricao) && citaOParceiro(logo.nome, r.descricao!),
    );
    if (cadastrada || parceiros.some((nome) => mesmoNome(nome, logo.nome))) continue;
    const recorte = await recortarDaArte(
      arte,
      logo.recorte,
      "logo_parceiro",
      `a logo de "${logo.nome}", recortada da arte antiga do cliente — ela entra na arte inteira e legível, reproduzida exatamente como está, sem redesenhar, separada da logo da marca e sem se fundir a ela`,
    );
    if (!recorte) continue;
    entradas.push(recorte);
    parceiros.push(logo.nome);
  }
}

async function subirImagem(clienteId: string, base64: string): Promise<string> {
  const supabase = createAdminClient();
  const nome = `${crypto.randomUUID()}.png`;
  const path = `agencia/${clienteId}/${nome}`;
  const { error } = await supabase.storage
    .from(BUCKET)
    .upload(path, Buffer.from(base64, "base64"), { contentType: "image/png", upsert: false });
  if (error) {
    console.error("[gerar-peca] upload falhou:", error);
    throw new Error("Falha ao salvar a imagem no Storage.");
  }
  const { data } = supabase.storage.from(BUCKET).getPublicUrl(path);
  return data.publicUrl;
}

export interface ResultadoGeracaoPeca {
  imagemUrl: string;
  promptUsado: string;
  // Lâminas do carrossel que entraram na fila porque esta capa ficou pronta. O
  // worker dispara uma invocação para cada, e elas saem juntas.
  liberadas: number;
  // A conferência dos textos entrou na fila (ver conferir-peca.ts).
  conferencia: boolean;
}

export async function gerarPeca(pecaId: string, opcoes: OpcoesGerarPeca = {}): Promise<ResultadoGeracaoPeca> {
  const { jobId, prazoFinalMs } = opcoes;
  const ficha = jobId ? opcoes.ficha : undefined;
  const supabase = createAdminClient();

  const { data: peca } = await supabase.from("pecas").select("*").eq("id", pecaId).maybeSingle();
  if (!peca) throw new Error("Peça não encontrada.");

  const { data: cliente } = await supabase
    .from("clientes")
    .select("*")
    .eq("id", peca.cliente_id)
    .maybeSingle();
  if (!cliente) throw new Error("Cliente não encontrado.");

  const { data: brandKit } = await supabase
    .from("brand_kits")
    .select("*")
    .eq("cliente_id", peca.cliente_id)
    .maybeSingle();

  const { data: referenciasRaw } = await supabase
    .from("referencias")
    .select("*")
    .eq("cliente_id", peca.cliente_id)
    // Mais recente primeiro: logo trocada e última arte aprovada são as que valem.
    .order("created_at", { ascending: false });

  const referencias = (referenciasRaw ?? []) as Referencia[];
  await supabase.from("pecas").update({ status: "gerando", erro: null }).eq("id", pecaId);

  const manual = comAjusteDaArteEnviada((peca.briefing ?? {}) as BriefingPecaManual, referencias);
  let formato: Formato = manual.formatoNovo ?? manual.formato ?? "feed-4-5";

  // A peça que já tinha arte está sendo refeita: ajuste, nova tentativa ou outra
  // versão. O custo vai para "refação", o que a agência gastou além da primeira arte.
  const etapa: EtapaCusto = peca.imagem_url ? "refacao" : "criacao";

  // Caminhos possíveis, nesta ordem de precedência:
  //
  // 1. Ajuste — o operador pediu uma mudança numa peça entregue. Edita AQUELA imagem
  //    e preserva o resto. Pedido de outro formato refaz a peça na nova proporção.
  // 2. Melhorar arte-base — ele subiu uma peça pronta, que vai anexada.
  // 3. Criação do zero pelo diretor de arte. "Criar nova arte" cai aqui: a arte
  //    enviada é lida, não anexada, e o diretor recria a campanha com o que ela dizia.
  //    As imagens do pedido também: cada uma entra no papel dela, e o pedido manda.
  //
  // O ajuste vem primeiro porque é o mais específico: a peça de um ajuste
  // pode ter nascido de uma arte-base, e nesse caso o que vale é a imagem que
  // ele está olhando agora, não a que originou a peça.
  const ajustando = Boolean(manual.ajusteSobreUrl && manual.instrucaoAjuste);
  let mudandoFormato = ajustando && Boolean(manual.formatoNovo);
  // A arte que veio com o pedido, e não uma que o app gerou: ela tem o tamanho que tiver.
  const ajustandoArteEnviada = ajustando && manual.ajusteSobreUrl === manual.arteBaseUrl;
  const imagensPedido = ajustando ? [] : imagensDoBriefing(manual);
  const urlDeEntrada = ajustando ? manual.ajusteSobreUrl : arteDoBriefing(manual);
  const transformandoArte = Boolean(urlDeEntrada);
  const novaVersao = !ajustando && transformandoArte && manual.modoTransformacao === "nova_versao_criativa";
  // O QR de verdade, se a peça tiver um, é procurado enquanto o prompt é escrito.
  const qrPromessa = qrDaPeca(manual, referencias, ajustando);

  // Lâmina de carrossel criada do zero. Da segunda em diante ela leva a capa pronta,
  // que dá o visual: por isso a referência de estilo do cliente fica de fora, ela
  // puxaria a lâmina para outro lado. No ajuste a própria lâmina já é a base.
  const lamina = !ajustando ? manual.carrossel : undefined;
  const capa = lamina && lamina.lamina > 1 ? await capaDoCarrossel(peca.pedido_id) : null;

  // Imagem de layout ou de estilo dá o tom da peça. Sem leitura, a imagem antiga sem
  // papel conta como estilo, que é o que a leitura escolhe quando o pedido não diz nada.
  const estiloDoPedido = imagensPedido.some((i) =>
    (i.leitura?.usar ?? (i.usar.length > 0 ? i.usar : ["estilo"])).some((p) => p === "layout" || p === "estilo"),
  );

  const { entradas, parceiros, fotos } = await materiaisDaPeca(manual, referencias, {
    ajustando,
    mudandoFormato,
    semEstiloDoCliente: transformandoArte || Boolean(capa) || estiloDoPedido,
  });

  const ids = { pecaId: peca.id, pedidoId: peca.pedido_id, clienteId: peca.cliente_id };
  const imagensDoPedido = await usarImagensDoPedido(
    imagensPedido,
    manual.prompt,
    entradas,
    ids,
    etapa,
    lamina?.lamina,
  );

  let capaParaDiretor: string | undefined;
  if (capa) {
    const [entrada, paraDiretor] = await Promise.all([
      baixarComoEntrada(capa, "capa_carrossel"),
      imagemParaLeitura(capa),
    ]);
    if (!entrada || !paraDiretor) throw new Error("Não consegui abrir a capa do carrossel.");
    entradas.push(entrada);
    capaParaDiretor = paraDiretor;
  }

  let arteAntiga: LeituraDaArte | undefined;
  let recortesDaArte: string[] = [];
  if (urlDeEntrada) {
    let base = await baixarComoEntrada(urlDeEntrada, "base");
    if (!base) throw new Error("Não consegui ler a arte usada como base.");
    // A arte enviada para ajustar sai no formato dela, como faz o ajuste de uma peça
    // pronta. Outro formato só quando o pedido escreve qual.
    if (ajustandoArteEnviada) {
      base = await imagemDePe(base);
      const dimensoes = await dimensoesDaEntrada(base);
      const daArte = dimensoes ? formatoMaisProximo(dimensoes) : null;
      if (daArte && (!manual.formatoNovo || manual.formatoNovo === daArte)) {
        formato = daArte;
        mudandoFormato = false;
      }
    }
    base = { ...base, tipo: mudandoFormato ? "arte_novo_formato" : ajustando ? "base" : "arte_melhorar" };
    if (novaVersao) {
      const arte = await imagemDePe(base);
      const lida = await lerArteAntiga(arte, entradas, ids, etapa, ficha?.arteAntiga);
      arteAntiga = lida.leitura;
      recortesDaArte = lida.recortes;
      // Se a ficha estourar o tempo, a próxima tentativa não paga a leitura de novo.
      if (jobId && !ficha?.arteAntiga) {
        await guardarFichaNoJob(jobId, { arteAntiga, criadaEm: new Date().toISOString() });
      }
      await parceirosDaArteAntiga(arte, arteAntiga, referencias, entradas, parceiros);
    } else {
      // A arte-base vai na frente: é a referência principal da geração.
      entradas.unshift(base);
    }
  }

  // O que de fato foi anexado manda, não o que o cadastro promete: se a
  // referência não baixou, o prompt não pode prometer foto ao modelo.
  const anexos = {
    temFotoProduto: entradas.some((e) => e.tipo === "produto"),
    temLogotipo: entradas.some((e) => e.tipo === "logotipo"),
    temReferencia: entradas.some((e) => e.tipo === "referencia"),
  };

  const briefing = pedidoManualParaBriefing(manual, cliente as Cliente, (brandKit as BrandKit) ?? null, anexos);
  const arteDoAjuste = entradas.find((e) => e.tipo === "base");

  // 1) Prompt (custo de texto). Com a ficha guardada por uma passada anterior deste job,
  // ela vale como está: só as imagens do ajuste são recortadas de novo, que é de graça.
  const inicioPrompt = Date.now();
  const fichaPronta = ficha?.prompt ? ficha : undefined;
  if (fichaPronta && arteDoAjuste) await soOQueOAjusteUsa(entradas, fichaPronta.usosDoAjuste);
  let usosDoAjuste: UsoDaReferencia[] | undefined;
  const {
    prompts,
    uso,
    reserva,
  }: { prompts: string[]; uso?: { modelo: string; entrada: number; saida: number }; reserva?: boolean } = fichaPronta
    ? { prompts: [fichaPronta.prompt!], reserva: fichaPronta.reserva }
    : mudandoFormato
    ? { prompts: [promptNovoFormato(formato, manual.instrucaoAjuste!)], uso: undefined }
    : arteDoAjuste
      ? await montarOrdemDeAjuste(
          arteDoAjuste,
          manual.instrucaoAjuste!,
          entradas.filter((e) => e.tipo === "referencia_ajuste"),
        ).then(async (r) => {
          usosDoAjuste = r.referencias;
          await soOQueOAjusteUsa(entradas, r.referencias);
          return { prompts: [r.prompt], uso: r.uso };
        })
      : transformandoArte && !novaVersao
        ? await montarPromptMelhorarArteExistente({
            direcao: "personalizado",
            ordem: operadorEscreveu(manual.prompt) ? manual.prompt : undefined,
            formatoSaida: DESCRICAO_FORMATO[formato],
            instrucaoUsuario: [
              manual.arteDeEvento && INSTRUCAO_ARTE_DE_EVENTO,
              identidadeParaInstrucao(cliente as Cliente, (brandKit as BrandKit) ?? null, {
                evento: manual.arteDeEvento,
              }),
              direcaoDosControles(manual),
              orientacaoDoObjetivo(manual.objetivo) && `Objetivo da peça: ${orientacaoDoObjetivo(manual.objetivo)}`,
              textosObrigatoriosEmTexto(manual.obrigatorios) &&
                `Textos obrigatórios, que entram na arte exatamente como estão escritos:\n${textosObrigatoriosEmTexto(manual.obrigatorios)}`,
              instrucaoDeVariacao(manual.variacao, manual.total, manual.arteDeEvento),
            ]
              .filter(Boolean)
              .join("\n\n"),
          }).then((r) => ({ prompts: [r.prompt], uso: r.uso }))
        : await criarComDiretorArte(manual, cliente as Cliente, (brandKit as BrandKit) ?? null, {
            ...anexos,
            fotosProduto: fotos,
            recortesProduto: recortesDaArte,
            briefingLegado: briefing,
            arteAntiga,
            imagensDoPedido,
            logosParceiros: parceiros,
            carrossel: lamina
              ? {
                  lamina: lamina.lamina,
                  total: lamina.total,
                  outras: outrasDoRoteiro(lamina.roteiro, lamina.lamina - 1),
                  capa: capaParaDiretor,
                }
              : undefined,
            prazo: prazoFinalMs === undefined ? undefined : prazoFinalMs - TEMPO_DO_MONTADOR_DE_RESERVA_MS,
          });

  // O novo formato não chama modelo de texto, então não há custo a registrar. A ficha
  // guardada já foi registrada na passada que a fez.
  if (!mudandoFormato && !fichaPronta) {
    // Tokens reais quando a chamada respondeu; a estimativa só entra quando o
    // prompt veio do fallback determinístico (sem chamada, logo sem custo real).
    const modeloTexto = uso?.modelo ?? "gpt-5.4";
    await registrarGeracao({
      tipo: "texto",
      etapa,
      modelo: modeloTexto,
      custoUsd: uso
        ? custoTextoUSD(modeloTexto, uso.entrada, uso.saida)
        : custoTextoUSD(modeloTexto, 3000, 1200),
      usageRaw: {
        ...(uso ? { entrada: uso.entrada, saida: uso.saida, estimado: false } : { estimado: true }),
        // O diretor de arte falhou e o prompt veio do montador de reserva.
        ...(reserva ? { reserva: true } : {}),
      },
      duracaoMs: Date.now() - inicioPrompt,
      pecaId: peca.id,
      pedidoId: peca.pedido_id,
      clienteId: peca.cliente_id,
    });
  }

  // A ficha fica no job antes da imagem: se a imagem ficar para a passada seguinte ou
  // falhar, a próxima tentativa não refaz nem paga o texto.
  if (jobId && !fichaPronta) {
    await guardarFichaNoJob(jobId, {
      prompt: prompts[0],
      ...(usosDoAjuste ? { usosDoAjuste } : {}),
      ...(arteAntiga ? { arteAntiga } : {}),
      ...(reserva ? { reserva } : {}),
      criadaEm: new Date().toISOString(),
    });
  }

  // 2) Imagem
  // Preço sem centavos sai com eles, venha do pedido, da arte lida ou do modelo de
  // texto (ver precos.ts). Com o QR original em mãos, o desenho do gerador precisa
  // sair limpo para ser achado e coberto (ver qr-code.ts).
  const qr = await qrPromessa;

  // O tempo que sobra nesta função. Pouco para a imagem: ela sai na passada seguinte,
  // que começa na hora. Com a ficha guardada a imagem é tentada sempre, então o job
  // não volta à fila duas vezes seguidas.
  const resta = prazoFinalMs === undefined ? undefined : prazoFinalMs - FOLGA_DEPOIS_DA_IMAGEM_MS - Date.now();
  if (jobId && !fichaPronta && resta !== undefined && resta < MINIMO_PARA_A_IMAGEM_MS) {
    throw new ImagemFicaParaDepois();
  }

  const promptDaImagem = [precosComCentavos(prompts[0]), qr.original ? QR_NO_PROMPT : ""].filter(Boolean).join("\n\n");
  // Só o ajuste copia a tipografia que já está na arte. Melhorar, recriar ou mudar de
  // formato desenha layout e texto de novo: é criação, não edição. Ver models.ts.
  const qualidade = qualidadeParaEtapa(ajustando && !mudandoFormato ? "edicao" : "final");
  const inicioImagem = Date.now();
  let imagens;
  try {
    imagens = await gerarVariacoes({
      prompts: [promptDaImagem],
      imagens: entradas,
      tamanho: TAMANHO_POR_FORMATO[formato],
      qualidade,
      tempoMaximoMs:
        resta === undefined
          ? undefined
          : Math.min(TEMPO_MAXIMO_DA_IMAGEM_MS, Math.max(TEMPO_MINIMO_DA_IMAGEM_MS, resta)),
    });
  } catch (e) {
    await registrarGeracao({
      tipo: "imagem",
      etapa,
      modelo: IMAGE_MODEL,
      qualidade,
      tamanho: TAMANHO_POR_FORMATO[formato],
      custoUsd: custoDaFalha(e, custoImagemUSD(IMAGE_MODEL, qualidade)),
      duracaoMs: Date.now() - inicioImagem,
      sucesso: false,
      erro: e instanceof Error ? e.message : String(e),
      pecaId: peca.id,
      pedidoId: peca.pedido_id,
      clienteId: peca.cliente_id,
    });
    throw e;
  }

  await registrarGeracao({
    tipo: "imagem",
    etapa,
    modelo: IMAGE_MODEL,
    qualidade,
    tamanho: TAMANHO_POR_FORMATO[formato],
    custoUsd: imagens[0].uso
      ? custoImagemPorUso(IMAGE_MODEL, imagens[0].uso)
      : custoImagemUSD(IMAGE_MODEL, qualidade),
    usageRaw: imagens[0].uso ? { ...imagens[0].uso, estimado: false } : { estimado: true },
    duracaoMs: Date.now() - inicioImagem,
    pecaId: peca.id,
    pedidoId: peca.pedido_id,
    clienteId: peca.cliente_id,
  });

  // O QR que o gerador desenhou não abre: o original vai por cima (ver qr-code.ts).
  const comQr = await colarQrDaPeca(imagens[0].base64, qr);
  // Gerar não gasta crédito: ele sai quando a arte é aprovada (ver aprovarPeca).
  const imagemUrl = await subirImagem(peca.cliente_id, comQr.base64);
  const qrSalvo = await salvarQrDaPeca(peca.cliente_id, qr);

  // Relê o briefing: o operador pode ter pedido outro ajuste enquanto esta arte saía.
  const { data: atual } = await supabase.from("pecas").select("briefing").eq("id", pecaId).maybeSingle();
  const briefingFinal: BriefingPecaManual = {
    ...((atual?.briefing ?? manual) as BriefingPecaManual),
    formato,
    versoes: versoesComANova(peca, {
      url: imagemUrl,
      criadaEm: new Date().toISOString(),
      formato,
      ajuste: ajustando ? manual.instrucaoAjuste : undefined,
      ...(ajustando && manual.imagensAjuste?.length ? { imagensAjuste: manual.imagensAjuste } : {}),
      promptUsado: imagens[0].promptUsado,
    }),
    // A leitura dos textos desta arte nova entra na fila logo abaixo.
    conferencia: { url: imagemUrl, pendente: true },
  };
  delete briefingFinal.formatoNovo;
  if (qr.tirado) delete briefingFinal.qrCode;
  else if (qrSalvo) briefingFinal.qrCode = { url: qrSalvo };

  await supabase
    .from("pecas")
    .update({
      status: "gerada",
      imagem_url: imagemUrl,
      prompt_usado: imagens[0].promptUsado,
      // Aviso de uma arte pronta, como o do QR que não pôde ser trocado.
      erro: comQr.aviso,
      briefing: briefingFinal,
    })
    .eq("id", pecaId);

  const conferencia = await porNaFilaAConferencia(peca.id, briefingFinal, imagemUrl);

  // A capa ficou pronta: as lâminas que ainda não têm arte entram na fila agora, com
  // ela anexada. Na primeira vez são todas; numa capa refeita, só as que falharam
  // esperando por ela. Antes de encerrar o pedido, senão ele fecharia com as lâminas
  // paradas.
  const liberadas = lamina?.lamina === 1 ? await liberarLaminas(peca.pedido_id, peca.id) : 0;

  await encerrarPedidoSePronto(peca.pedido_id);

  return { imagemUrl, promptUsado: imagens[0].promptUsado, liberadas, conferencia };
}

// A leitura dos textos da arte (ver conferir-peca.ts) vai para a fila depois que a
// peça já está salva, para o job nunca achar a imagem de antes. Uma tentativa só: a
// conferência é ajuda, e falhar nela não pode mexer na arte. Nunca lança.
async function porNaFilaAConferencia(
  pecaId: string,
  briefing: BriefingPecaManual,
  imagemUrl: string,
): Promise<boolean> {
  try {
    await enfileirar("conferir_peca", pecaId, undefined, { maxTentativas: 1 });
    return true;
  } catch (e) {
    console.error("[gerar-peca] a conferência não entrou na fila:", e);
    await createAdminClient()
      .from("pecas")
      .update({ briefing: { ...briefing, conferencia: { url: imagemUrl, falhou: true } } })
      .eq("id", pecaId);
    return false;
  }
}

// O roteiro inteiro está na peça; o diretor recebe as outras lâminas só como contexto.
function outrasDoRoteiro(roteiro: string, indice: number): string {
  const dividido = dividirRoteiro(roteiro);
  return dividido ? outrasLaminas(dividido, indice) : "";
}

// A capa do carrossel é a lâmina 1 do mesmo pedido. Sem a capa pronta a lâmina não
// sai: ela seguiria um visual que ainda não existe, e o carrossel ficaria desencontrado.
async function capaDoCarrossel(pedidoId: string): Promise<string> {
  const { data } = await createAdminClient()
    .from("pecas")
    .select("imagem_url, briefing")
    .eq("pedido_id", pedidoId)
    .order("ordem");
  const capa = (data ?? []).find((p) => {
    const b = p.briefing as BriefingPecaManual | null;
    return b?.carrossel?.lamina === 1 && !b.adaptadaDe;
  });
  if (!capa?.imagem_url) throw new Error("A capa do carrossel ainda não saiu. As outras lâminas saem depois dela.");
  return capa.imagem_url as string;
}

// Põe na fila as lâminas que ainda não têm arte: as que esperavam a capa e as que
// falharam porque a capa falhou antes (ver marcarPecaComErro no worker).
//
// Nunca lança: a capa já foi salva, e um erro aqui faria o worker tentar a capa de
// novo, pagando outra imagem. Lâmina que ficar sem fila sai pelo "Tentar de novo".
async function liberarLaminas(pedidoId: string, capaId: string): Promise<number> {
  try {
    return await porNaFilaAsLaminas(pedidoId, capaId);
  } catch (e) {
    console.error("[carrossel] lâminas não entraram na fila:", e);
    return 0;
  }
}

async function porNaFilaAsLaminas(pedidoId: string, capaId: string): Promise<number> {
  const supabase = createAdminClient();
  const { data: irmas } = await supabase
    .from("pecas")
    .select("id, status, briefing")
    .eq("pedido_id", pedidoId)
    .neq("id", capaId)
    .is("imagem_url", null)
    .in("status", ["pendente", "erro"]);
  const laminas = (irmas ?? []).filter((p) => (p.briefing as BriefingPecaManual | null)?.carrossel);
  if (laminas.length === 0) return 0;

  // Lâmina que já tem job na fila não ganha outro: geraria duas vezes.
  const { data: naFila } = await supabase
    .from("fila_jobs")
    .select("referencia_id")
    .eq("tipo", "gerar_peca")
    .in(
      "referencia_id",
      laminas.map((p) => p.id),
    )
    .in("status", ["pendente", "processando"]);
  const jaNaFila = new Set((naFila ?? []).map((j) => j.referencia_id as string));

  let liberadas = 0;
  for (const p of laminas) {
    if (jaNaFila.has(p.id)) continue;
    try {
      await enfileirar("gerar_peca", p.id);
      await supabase.from("pecas").update({ status: "pendente", erro: null }).eq("id", p.id);
      liberadas += 1;
    } catch {
      // Sem job a lâmina ficaria "Na fila" para sempre. Em erro, o "Tentar de novo" a põe na fila.
      await supabase
        .from("pecas")
        .update({ status: "erro", erro: "Não consegui pôr esta lâmina na fila. Use o Tentar de novo." })
        .eq("id", p.id);
    }
  }
  return liberadas;
}

// Rede de segurança do carrossel: lâmina pendente, sem arte e sem job, com a capa
// pronta há mais de 3 minutos. Só acontece se a liberação falhou logo depois de a
// capa sair (ver liberarLaminas). Os 3 minutos deixam a liberação normal terminar
// antes, para nenhuma lâmina ser gerada duas vezes. O worker chama a cada passada;
// sem lâmina pendente, é uma consulta só.
export async function religarLaminasParadas(): Promise<number> {
  try {
    const supabase = createAdminClient();
    const { data: pendentes, error } = await supabase
      .from("pecas")
      .select("id, pedido_id, carrossel:briefing->carrossel")
      .eq("status", "pendente")
      .is("imagem_url", null)
      .not("briefing->carrossel", "is", null)
      .limit(50);
    if (error) throw error;
    const laminas = (pendentes ?? []).filter((p) => ((p.carrossel as { lamina?: number } | null)?.lamina ?? 1) > 1);
    if (laminas.length === 0) return 0;

    const { data: capas, error: erroCapas } = await supabase
      .from("pecas")
      .select("pedido_id, briefing")
      .in("pedido_id", [...new Set(laminas.map((p) => p.pedido_id as string))])
      .not("imagem_url", "is", null);
    if (erroCapas) throw erroCapas;
    const limite = Date.now() - 3 * 60_000;
    const prontasHaTempo = new Set(
      (capas ?? [])
        .filter((c) => {
          const b = c.briefing as BriefingPecaManual | null;
          if (b?.carrossel?.lamina !== 1 || b.adaptadaDe) return false;
          const saiu = b.versoes?.at(-1)?.criadaEm;
          return !saiu || Date.parse(saiu) < limite;
        })
        .map((c) => c.pedido_id as string),
    );
    const paradas = laminas.filter((p) => prontasHaTempo.has(p.pedido_id as string));
    if (paradas.length === 0) return 0;

    const { data: naFila, error: erroFila } = await supabase
      .from("fila_jobs")
      .select("referencia_id")
      .eq("tipo", "gerar_peca")
      .in(
        "referencia_id",
        paradas.map((p) => p.id as string),
      )
      .in("status", ["pendente", "processando"]);
    if (erroFila) throw erroFila;
    const comJob = new Set((naFila ?? []).map((j) => j.referencia_id as string));

    let religadas = 0;
    for (const p of paradas) {
      if (comJob.has(p.id as string)) continue;
      await enfileirar("gerar_peca", p.id as string);
      religadas += 1;
    }
    return religadas;
  } catch (e) {
    console.error("[carrossel] falha ao religar lâminas paradas:", e);
    return 0;
  }
}

// "Ajustar esta arte" é um ajuste sobre a arte enviada com o pedido: o que o operador
// escreveu é a mudança, e as fotos de produto escolhidas vão como imagens do ajuste.
// Depois da primeira arte a peça segue como qualquer outra, e o próximo ajuste parte
// da imagem dela.
function comAjusteDaArteEnviada(manual: BriefingPecaManual, referencias: Referencia[]): BriefingPecaManual {
  if (manual.ajusteSobreUrl || manual.modoTransformacao !== "ajustar_arte" || !manual.arteBaseUrl) return manual;
  const fotos = fotosDoBriefing(manual)
    .map((id) => referencias.find((r) => r.id === id && r.tipo === "produto")?.url)
    .filter((url): url is string => Boolean(url))
    .slice(0, MAX_IMAGENS_AJUSTE);
  const formatoNovo = formatoPedidoExplicitamente(manual.prompt);
  return {
    ...manual,
    ajusteSobreUrl: manual.arteBaseUrl,
    instrucaoAjuste: manual.prompt,
    ...(fotos.length > 0 ? { imagensAjuste: fotos } : {}),
    ...(formatoNovo ? { formatoNovo } : {}),
  };
}

// Peça criada antes de existir a lista começa pela imagem que já tinha.
function versoesComANova(
  peca: { imagem_url: string | null; prompt_usado: string | null; created_at: string; briefing: unknown },
  nova: VersaoPeca,
): VersaoPeca[] {
  const manual = (peca.briefing ?? {}) as BriefingPecaManual;
  const versoes = manual.versoes ?? [];
  if (versoes.length > 0 || !peca.imagem_url) return [...versoes, nova];
  return [
    {
      url: peca.imagem_url,
      criadaEm: peca.created_at,
      formato: manual.formato ?? "feed-4-5",
      promptUsado: peca.prompt_usado ?? undefined,
    },
    nova,
  ];
}

// Pedido concluído quando nenhuma peça segue pendente/gerando. Vale também para
// a peça que falhou de vez: sem isso o pedido ficaria "processando" para sempre.
export async function encerrarPedidoSePronto(pedidoId: string): Promise<void> {
  const supabase = createAdminClient();
  const { data: restantes } = await supabase
    .from("pecas")
    .select("id")
    .eq("pedido_id", pedidoId)
    .in("status", ["pendente", "gerando"]);

  if (!restantes || restantes.length === 0) {
    await supabase
      .from("pedidos")
      .update({ status: "concluido", concluido_em: new Date().toISOString() })
      .eq("id", pedidoId);
  }
}

// Criação do zero pelo diretor de arte. O prompt antigo (montarPrompt) fica
// como rede: se o diretor falhar — API fora, JSON quebrado, ficha vazia — a
// peça ainda sai, em vez de o cliente ficar sem entrega.
async function criarComDiretorArte(
  manual: BriefingPecaManual,
  cliente: Cliente,
  brandKit: BrandKit | null,
  ctx: {
    temFotoProduto: boolean;
    temLogotipo: boolean;
    temReferencia: boolean;
    fotosProduto: number;
    recortesProduto: string[];
    briefingLegado: Parameters<typeof montarPrompt>[0];
    arteAntiga?: LeituraDaArte;
    imagensDoPedido: ImagemParaDiretor[];
    logosParceiros: string[];
    carrossel?: { lamina: number; total: number; outras: string; capa?: string };
    prazo?: number;
  },
): Promise<{ prompts: string[]; uso?: { modelo: string; entrada: number; saida: number }; reserva?: boolean }> {
  const evento = manual.arteDeEvento === true;
  try {
    const r = await montarPromptDiretorArte({
      empresa: cliente.nome,
      nicho: cliente.nicho,
      // Com os centavos já no pedido, o diretor desenha o preço com eles.
      pedido: precosComCentavos(manual.prompt),
      identidade: identidadeParaInstrucao(cliente, brandKit, { evento }),
      // Só a guardada: reler aqui gastaria o tempo que a peça precisa para sair. Na
      // arte de evento ela fica de fora, porque descreve o visual da marca.
      referencias: brandKit?.direcao_arte && !evento ? leituraParaDiretor(brandKit.direcao_arte) : undefined,
      arteDeEvento: evento,
      direcaoVisual: direcaoDosControles(manual),
      objetivo: orientacaoDoObjetivo(manual.objetivo),
      textosObrigatorios: precosComCentavos(textosObrigatoriosEmTexto(manual.obrigatorios) ?? "") || undefined,
      contatos: contatosParaInstrucao(brandKit),
      formato: manual.formato ?? "feed-4-5",
      temFotoProduto: ctx.temFotoProduto,
      temLogotipo: ctx.temLogotipo,
      temReferencia: ctx.temReferencia,
      fotosProduto: ctx.fotosProduto,
      recortesProduto: ctx.recortesProduto,
      variacao: { indice: manual.variacao ?? 0, total: manual.total ?? 1 },
      arteAntiga: ctx.arteAntiga,
      operadorEscreveu: operadorEscreveu(manual.prompt),
      imagensDoPedido: ctx.imagensDoPedido,
      logosParceiros: ctx.logosParceiros,
      carrossel: ctx.carrossel,
      prazo: ctx.prazo,
    });
    return { prompts: [r.prompt], uso: r.uso };
  } catch (e) {
    // Sem saldo o montador antigo e a imagem também falhariam: o aviso sai já.
    if (semSaldo(e)) throw e;
    // O montador antigo não conhece os textos da arte lida nem os das imagens do
    // pedido: a fila tentar de novo é melhor do que entregar uma peça sem as
    // informações do cliente.
    if (ctx.arteAntiga || ctx.imagensDoPedido.some((i) => i.textos.length > 0)) throw e;
    console.error("[gerar-peca] diretor de arte falhou, usando o montador antigo:", e);
    return { ...(await montarPrompt(ctx.briefingLegado)), reserva: true };
  }
}
