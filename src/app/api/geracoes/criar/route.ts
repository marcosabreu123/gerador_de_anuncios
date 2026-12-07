import { after, NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { materiaisDisponiveis, tituloDoPedido } from "@/lib/ai/agente-pedido";
import { lerImagensDoPedido } from "@/lib/ai/ler-imagens-pedido";
import { imagemParaLeitura } from "@/lib/ai/ler-referencias";
import { TEXT_PROMPT_BUILDER_MODEL } from "@/lib/ai/models";
import {
  MAX_LAMINAS,
  MIN_LAMINAS,
  dividirRoteiro,
  promptDaLamina,
  resumoDoRoteiro,
  tituloDaLamina,
  type RoteiroCarrossel,
} from "@/lib/agencia/carrossel";
import { custoDaFalha, custoTextoUSD, registrarGeracao } from "@/lib/agencia/custo";
import { enfileirar } from "@/lib/agencia/fila";
import { doNossoStorage, imagensEnviadas } from "@/lib/agencia/imagens-pedido";
import {
  lerTextosObrigatorios,
  objetivoValido,
  pedidoDosCampos,
  type ObjetivoArte,
} from "@/lib/agencia/objetivos";
import { bloqueioDeGeracao, saldoDoCliente } from "@/lib/agencia/pacotes";
import { levarCustoDoRascunho, rascunhoValido } from "@/lib/agencia/rascunho";
import { transcreverPedido } from "@/lib/agencia/transcricao";
import { diaValido, hojeSP } from "@/lib/datas";
import { avisoDeSaldo } from "@/lib/ai/erros-openai";
import type { EstiloComunicacao, Formato, IntensidadeVisual, TipoImagem } from "@/lib/types";
import {
  MAX_FOTOS_PRODUTO,
  MAX_IMAGENS_PEDIDO,
  PEDIDO_SEM_TEXTO,
  type BriefingPecaManual,
  type ImagemDoPedido,
  type ModoImagemEnviada,
  type Referencia,
} from "@/lib/agencia/types";

export const runtime = "nodejs";
export const maxDuration = 120;

// Geração manual: o operador manda o pedido (texto ou áudio) com os controles
// já definidos e a produção começa. Substituiu o fluxo de "planejar lote e
// aprovar plano" — o operador conhece o cliente e prefere pedir direto.
//
// Esta rota NÃO gera imagem: cria as peças e enfileira. A geração roda no
// worker, porque cada imagem leva de 40 a 90 segundos.

const MAX_IMAGENS_POR_PEDIDO = 4;

const MODOS_VALIDOS: ModoImagemEnviada[] = ["referencia", "ajustar_arte", "melhoria_recompositiva", "nova_versao_criativa"];

const FORMATOS_VALIDOS: Formato[] = ["story-9-16", "feed-4-5", "quadrado-1-1"];
const ESTILOS_VALIDOS: EstiloComunicacao[] = [
  "premium",
  "moderno",
  "clean",
  "vibrante",
  "minimalista",
  "ia_decide",
];
const INTENSIDADES_VALIDAS: IntensidadeVisual[] = ["discreta", "equilibrada", "impactante", "ia_decide"];
const TIPOS_IMAGEM_VALIDOS: TipoImagem[] = ["foto", "grafico", "ilustracao", "ia_decide"];

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });

  // Produção é permitida a sócio e colaborador; quem não tem papel não passa.
  const { data: perfil } = await supabase
    .from("users")
    .select("papel, ativo")
    .eq("id", user.id)
    .maybeSingle();
  if (!perfil?.ativo || (perfil.papel !== "socio" && perfil.papel !== "colaborador")) {
    return NextResponse.json({ error: "Sem permissão para gerar." }, { status: 403 });
  }

  let clienteId = "";
  let prompt = "";
  let quantidade = 1;
  let formato: Formato = "feed-4-5";
  let estilo: EstiloComunicacao = "ia_decide";
  let intensidade: IntensidadeVisual = "ia_decide";
  let tipoImagem: TipoImagem = "ia_decide";
  let origem: "audio" | "texto" = "texto";
  let forcarSemSaldo = false;
  let arteBaseUrl: string | undefined;
  let modoTransformacao: ModoImagemEnviada = "referencia";
  // Até 3 fotos do cadastro. A tela antiga mandava uma só, em produtoRefId.
  let produtoRefIds: unknown = [];
  let produtoRefId: string | undefined;
  // Imagens que ajudam o pedido, cada uma com o papel dela: [{ url, usar }].
  let imagensBrutas: unknown = [];
  let objetivo: ObjetivoArte = "livre";
  // Os campos do objetivo como vieram da tela: { produto: "...", preco: "..." }.
  let camposBrutos: unknown = {};
  let arteDeEvento = false;
  // Dia em que o cliente precisa da arte. Vazio é sem prazo.
  let prazoBruto = "";
  let carrossel = false;
  let rascunho: string | null = null;

  const contentType = request.headers.get("content-type") ?? "";

  try {
    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      clienteId = String(form.get("clienteId") ?? "");
      quantidade = Number(form.get("quantidade") ?? 1);
      formato = String(form.get("formato") ?? "feed-4-5") as Formato;
      estilo = String(form.get("estilo") ?? "ia_decide") as EstiloComunicacao;
      intensidade = String(form.get("intensidade") ?? "ia_decide") as IntensidadeVisual;
      tipoImagem = String(form.get("tipoImagem") ?? "ia_decide") as TipoImagem;
      forcarSemSaldo = form.get("forcarSemSaldo") === "true";
      arteBaseUrl = (form.get("arteBaseUrl") as string) || undefined;
      modoTransformacao = (form.get("modoTransformacao") as ModoImagemEnviada) || modoTransformacao;
      produtoRefIds = JSON.parse(String(form.get("produtoRefIds") ?? "[]"));
      produtoRefId = (form.get("produtoRefId") as string) || undefined;
      imagensBrutas = JSON.parse(String(form.get("imagens") ?? "[]"));
      objetivo = objetivoValido(form.get("objetivo"));
      camposBrutos = JSON.parse(String(form.get("campos") ?? "{}"));
      arteDeEvento = form.get("arteDeEvento") === "true";
      prazoBruto = String(form.get("prazo") ?? "");
      carrossel = form.get("carrossel") === "true";
      rascunho = rascunhoValido(form.get("rascunho"));

      const audio = form.get("audio");
      if (audio instanceof File && audio.size > 0) {
        origem = "audio";
        prompt = await transcreverPedido(audio, clienteId, rascunho);
      } else {
        prompt = String(form.get("prompt") ?? "");
      }
    } else {
      const body = (await request.json()) as Record<string, unknown>;
      clienteId = String(body.clienteId ?? "");
      prompt = String(body.prompt ?? "");
      quantidade = Number(body.quantidade ?? 1);
      formato = (body.formato as Formato) ?? "feed-4-5";
      estilo = (body.estilo as EstiloComunicacao) ?? "ia_decide";
      intensidade = (body.intensidade as IntensidadeVisual) ?? "ia_decide";
      tipoImagem = (body.tipoImagem as TipoImagem) ?? "ia_decide";
      forcarSemSaldo = body.forcarSemSaldo === true;
      arteBaseUrl = (body.arteBaseUrl as string) || undefined;
      modoTransformacao = (body.modoTransformacao as ModoImagemEnviada) || modoTransformacao;
      produtoRefIds = body.produtoRefIds ?? [];
      produtoRefId = (body.produtoRefId as string) || undefined;
      imagensBrutas = body.imagens ?? [];
      objetivo = objetivoValido(body.objetivo);
      camposBrutos = body.campos ?? {};
      arteDeEvento = body.arteDeEvento === true;
      prazoBruto = String(body.prazo ?? "");
      carrossel = body.carrossel === true;
      rascunho = rascunhoValido(body.rascunho);
    }
  } catch {
    return NextResponse.json({ error: "Requisição inválida." }, { status: 400 });
  }

  // Validação no servidor, não só na tela: estes valores entram direto no
  // prompt e no tamanho da imagem.
  if (!clienteId) return NextResponse.json({ error: "Informe o cliente." }, { status: 400 });
  const obrigatorios = lerTextosObrigatorios(objetivo, camposBrutos);
  if (!obrigatorios) {
    return NextResponse.json({ error: "Um dos campos ficou longo demais para caber na arte." }, { status: 400 });
  }
  // O worker baixa estas imagens: só valem as do nosso Storage, nos papéis que a tela
  // oferece (ver imagens-pedido.ts).
  let imagens = imagensEnviadas(imagensBrutas);
  if (!imagens) {
    return NextResponse.json({ error: "Uma das imagens enviadas não serve. Envie de novo." }, { status: 400 });
  }
  if (arteBaseUrl && !doNossoStorage(arteBaseUrl)) {
    return NextResponse.json({ error: "A imagem enviada não serve. Envie de novo." }, { status: 400 });
  }
  if (!MODOS_VALIDOS.includes(modoTransformacao)) modoTransformacao = "referencia";
  // Até 23/11/2026 a referência vinha como arte-base: vira uma imagem do pedido, sem
  // papel marcado. Melhorar e criar nova arte trabalham sobre uma arte só.
  if (arteBaseUrl && modoTransformacao === "referencia") {
    if (!imagens.some((i) => i.url === arteBaseUrl)) imagens = [{ url: arteBaseUrl, usar: [] }, ...imagens].slice(0, MAX_IMAGENS_PEDIDO);
    arteBaseUrl = undefined;
  }
  if (arteBaseUrl) imagens = [];

  // Só os campos já dizem o que criar: o pedido em texto sai deles.
  if (!prompt.trim() && obrigatorios.length > 0) {
    prompt = pedidoDosCampos(objetivo, obrigatorios);
  }
  // Imagem do pedido só ajuda: sozinha, ela não diz o que criar.
  if (!prompt.trim() && !arteBaseUrl) {
    return NextResponse.json({ error: "Descreva o que você precisa (ou grave o áudio)." }, { status: 400 });
  }
  // Ajustar edita a arte enviada, e sem dizer o que mudar ela voltaria igual.
  if (arteBaseUrl && modoTransformacao === "ajustar_arte") {
    if (!prompt.trim()) return NextResponse.json({ error: "Escreva o que mudar na arte." }, { status: 400 });
    quantidade = 1;
  }
  // Com arte-base o texto é opcional: a escolha de melhorar ou recriar já diz o
  // que fazer, e a arte traz as informações da campanha.
  if (!prompt.trim() && modoTransformacao !== "referencia" && modoTransformacao !== "ajustar_arte") {
    prompt = PEDIDO_SEM_TEXTO[modoTransformacao];
  }
  // O prazo é um dia do calendário de São Paulo, como o vencimento do plano.
  const prazo = prazoBruto ? diaValido(prazoBruto) : null;
  if (prazoBruto && !prazo) return NextResponse.json({ error: "Prazo inválido." }, { status: 400 });
  if (prazo && prazo < hojeSP()) {
    return NextResponse.json({ error: "Esse prazo já passou. Escolha hoje ou um dia à frente." }, { status: 400 });
  }

  // O carrossel sai do roteiro: cada lâmina vira uma peça. Sem o roteiro dividido, a
  // tela monta antes de gerar (ver carrossel.ts).
  let roteiro: RoteiroCarrossel | null = null;
  if (carrossel) {
    if (arteBaseUrl) {
      return NextResponse.json(
        { error: "No carrossel, as imagens enviadas só ajudam o pedido: melhorar ou recriar uma arte é coisa de uma peça só." },
        { status: 400 },
      );
    }
    roteiro = dividirRoteiro(prompt);
    if (!roteiro) {
      return NextResponse.json(
        { error: "Monte o roteiro das lâminas antes de gerar o carrossel.", transcricao: origem === "audio" ? prompt : undefined },
        { status: 400 },
      );
    }
    if (roteiro.laminas.length > MAX_LAMINAS) {
      return NextResponse.json(
        { error: `O carrossel vai de ${MIN_LAMINAS} a ${MAX_LAMINAS} lâminas. Este roteiro tem ${roteiro.laminas.length}.` },
        { status: 400 },
      );
    }
    quantidade = roteiro.laminas.length;
  } else if (!Number.isInteger(quantidade) || quantidade < 1 || quantidade > MAX_IMAGENS_POR_PEDIDO) {
    return NextResponse.json(
      { error: `A quantidade precisa ser de 1 a ${MAX_IMAGENS_POR_PEDIDO}.` },
      { status: 400 },
    );
  }
  if (!FORMATOS_VALIDOS.includes(formato)) formato = "feed-4-5";
  if (!ESTILOS_VALIDOS.includes(estilo)) estilo = "ia_decide";
  if (!INTENSIDADES_VALIDAS.includes(intensidade)) intensidade = "ia_decide";
  if (!TIPOS_IMAGEM_VALIDOS.includes(tipoImagem)) tipoImagem = "ia_decide";

  const { data: cliente } = await supabase
    .from("clientes")
    .select("id, nome, ativo")
    .eq("id", clienteId)
    .maybeSingle();
  if (!cliente) return NextResponse.json({ error: "Cliente não encontrado." }, { status: 404 });
  // A tela já esconde o botão, mas a regra vale aqui também: a rota é o que
  // de fato gasta API, e um link antigo não pode produzir para quem saiu.
  if (!cliente.ativo) {
    return NextResponse.json(
      { error: "Este cliente está arquivado. Reative antes de produzir." },
      { status: 409 },
    );
  }

  // Gerar não gasta crédito (ele sai na aprovação), mas sem nenhum a arte não
  // teria como ser aprovada. Colaborador não fura a regra: produzir fiado é
  // decisão comercial, então fica com o sócio.
  const saldo = await saldoDoCliente(clienteId);
  const bloqueio = bloqueioDeGeracao(saldo);
  if (bloqueio && !(forcarSemSaldo && perfil.papel === "socio")) {
    return NextResponse.json(
      {
        error: bloqueio,
        saldoInsuficiente: true,
        disponivel: saldo.disponivel,
        necessario: 1,
        podeForcar: perfil.papel === "socio",
        // O áudio já foi transcrito: volta para a tela em vez de se perder.
        transcricao: origem === "audio" ? prompt : undefined,
      },
      { status: 402 },
    );
  }

  // As imagens do pedido são lidas uma vez, aqui: as variações e as lâminas usam a
  // mesma leitura (ver ler-imagens-pedido.ts). Sem ela a imagem iria inteira para o
  // gerador, que copiaria o layout dela, então a falha volta para a tela.
  let leituraDasImagens: { modelo: string; entrada: number; saida: number; duracaoMs: number } | null = null;
  if (imagens.length > 0) {
    const reduzidas = await Promise.all(imagens.map((i) => imagemParaLeitura(i.url)));
    if (reduzidas.some((r) => !r)) {
      return NextResponse.json({ error: "Não consegui abrir uma das imagens enviadas. Envie de novo." }, { status: 400 });
    }
    const inicio = Date.now();
    try {
      const enviadas: ImagemDoPedido[] = imagens;
      const { leituras, uso } = await lerImagensDoPedido(
        reduzidas.map((imagem, i) => ({ imagem: imagem!, usar: enviadas[i].usar })),
        prompt,
      );
      imagens = enviadas.map((imagem, i) => ({ ...imagem, leitura: leituras[i] }));
      leituraDasImagens = { ...uso, duracaoMs: Date.now() - inicio };
    } catch (e) {
      console.error("[/api/geracoes/criar] leitura das imagens:", e);
      await registrarGeracao({
        tipo: "texto",
        etapa: "criacao",
        modelo: TEXT_PROMPT_BUILDER_MODEL,
        custoUsd: custoDaFalha(e, custoTextoUSD(TEXT_PROMPT_BUILDER_MODEL, 4000, 600)),
        usageRaw: { estimado: true, ...(rascunho ? { rascunho } : {}) },
        duracaoMs: Date.now() - inicio,
        sucesso: false,
        erro: e instanceof Error ? e.message : String(e),
        clienteId,
      });
      return NextResponse.json(
        {
          error: avisoDeSaldo(e) ?? "Não consegui ler as imagens enviadas. Tente de novo.",
          transcricao: origem === "audio" ? prompt : undefined,
        },
        { status: 502 },
      );
    }
  }

  try {
    const { data: referencias } = await supabase
      .from("referencias")
      .select("*")
      .eq("cliente_id", clienteId);
    const materiais = materiaisDisponiveis((referencias ?? []) as Referencia[]);
    // Na ordem em que o operador escolheu, só fotos de produto deste cliente.
    const fotosPedidas = [...(Array.isArray(produtoRefIds) ? produtoRefIds : []), produtoRefId].filter(
      (id): id is string => typeof id === "string" && id.length > 0,
    );
    const fotosDoCliente = [...new Set(fotosPedidas)]
      .filter((id) => (referencias ?? []).some((r) => r.id === id && r.tipo === "produto"))
      .slice(0, MAX_FOTOS_PRODUTO);

    const { data: pedido, error: erroPedido } = await supabase
      .from("pedidos")
      .insert({
        cliente_id: clienteId,
        titulo: roteiro
          ? `Carrossel de ${quantidade} lâminas: ${tituloDoPedido(resumoDoRoteiro(roteiro), 1)}`
          : tituloDoPedido(prompt, quantidade),
        pedido_original: prompt,
        origem,
        status: "processando",
        criado_por: user.id,
        aprovado_em: new Date().toISOString(),
        prazo,
        carrossel: Boolean(roteiro),
      })
      .select("id")
      .single();
    if (erroPedido || !pedido) throw new Error("Falha ao registrar o pedido.");

    // O áudio e o "Melhorar minha ideia" deste formulário passam a ser deste pedido.
    if (rascunho) await levarCustoDoRascunho(rascunho, clienteId, pedido.id);
    if (leituraDasImagens) {
      await registrarGeracao({
        tipo: "texto",
        etapa: "criacao",
        modelo: leituraDasImagens.modelo,
        custoUsd: custoTextoUSD(leituraDasImagens.modelo, leituraDasImagens.entrada, leituraDasImagens.saida),
        usageRaw: { entrada: leituraDasImagens.entrada, saida: leituraDasImagens.saida, estimado: false },
        duracaoMs: leituraDasImagens.duracaoMs,
        clienteId,
        pedidoId: pedido.id,
      });
    }

    const comum = {
      formato,
      estilo,
      intensidade,
      tipoImagem,
      ...(fotosDoCliente.length > 0 ? { produtoRefIds: fotosDoCliente } : {}),
      ...(arteBaseUrl ? { arteBaseUrl, modoTransformacao } : {}),
      ...(imagens.length > 0 ? { imagensPedido: imagens } : {}),
      ...(objetivo !== "livre" ? { objetivo } : {}),
      ...(arteDeEvento ? { arteDeEvento } : {}),
    };
    const pecas: { pedido_id: string; cliente_id: string; ordem: number; titulo: string; briefing: BriefingPecaManual; status: string }[] =
      Array.from({ length: quantidade }, (_, i) => ({
        pedido_id: pedido.id,
        cliente_id: clienteId,
        ordem: i,
        titulo: roteiro
          ? tituloDaLamina(i, quantidade, roteiro.laminas[i])
          : quantidade > 1
            ? `Variação ${i + 1}`
            : "Arte",
        // No carrossel os textos dos campos já estão no roteiro, cada um na lâmina
        // dele: como obrigatórios, entrariam em todas as lâminas.
        briefing: roteiro
          ? {
              ...comum,
              prompt: promptDaLamina(roteiro, i),
              variacao: 0,
              total: 1,
              carrossel: { lamina: i + 1, total: quantidade, roteiro: prompt },
            }
          : {
              ...comum,
              prompt,
              variacao: i,
              total: quantidade,
              ...(obrigatorios.length > 0 ? { obrigatorios } : {}),
            },
        status: "pendente",
      }));

    const { data: criadas, error: erroPecas } = await supabase.from("pecas").insert(pecas).select("id, ordem");
    if (erroPecas || !criadas?.length) throw new Error("Falha ao criar as peças.");

    // No carrossel só a capa entra na fila agora: as outras lâminas seguem o visual
    // dela e entram quando ela fica pronta (ver gerar-peca.ts).
    const naFila = roteiro ? criadas.filter((p) => p.ordem === 0) : criadas;
    for (const peca of naFila) {
      await enfileirar("gerar_peca", peca.id);
    }

    // Cutuca o worker para começar agora, sem esperar o próximo tique do
    // cron. Se falhar, a tela do pedido insiste e o cron pega em até um
    // minuto — por isso não é erro.
    dispararWorker(request, naFila.length);

    return NextResponse.json({
      pedidoId: pedido.id,
      pecas: criadas.length,
      materiaisUsados: materiais,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Erro ao iniciar a geração.";
    console.error("[/api/geracoes/criar]", e);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

// Dispara uma invocação do worker por peça, para o lote começar agora e as
// peças saírem em paralelo em vez de uma por tique do cron.
//
// Vai dentro de `after()` porque um `void fetch` solto não sobrevive ao fim da
// função: a Vercel congela a instância assim que a resposta é enviada, e a
// requisição morria antes de sair. Medido em produção — a peça só começava a
// ser gerada quando o cron passava, 44s depois de ter sido enfileirada.
//
// O abort em 3s solta esta função sem matar o worker: a invocação do worker já
// foi criada e segue até o fim por conta própria, porque uma Serverless
// Function não é cancelada quando quem chamou desconecta.
function dispararWorker(request: NextRequest, invocacoes: number) {
  const base = process.env.VERCEL_URL
    ? `https://${process.env.VERCEL_URL}`
    : new URL(request.url).origin;
  const segredo = process.env.CRON_SECRET;

  after(async () => {
    await Promise.all(
      Array.from({ length: invocacoes }, () =>
        fetch(`${base}/api/fila/processar`, {
          method: "POST",
          headers: segredo ? { authorization: `Bearer ${segredo}` } : {},
          signal: AbortSignal.timeout(3000),
        }).catch(() => {
          // Esperado: o abort acima. O worker já recebeu a chamada, e de
          // todo jeito o cron e a própria tela do pedido insistem depois.
        }),
      ),
    );
  });
}
