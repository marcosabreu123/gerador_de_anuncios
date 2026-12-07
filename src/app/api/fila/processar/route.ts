import { after, NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { mensagemParaOperador, naoAdiantaRepetir } from "@/lib/ai/erros-openai";
import { conferirPeca, marcarConferenciaQueFalhou } from "@/lib/agencia/conferir-peca";
import {
  adiarJob,
  concluirJob,
  destravarJobsAbandonados,
  falharJob,
  fichaDoJob,
  reservarProximoJob,
} from "@/lib/agencia/fila";
import {
  ImagemFicaParaDepois,
  encerrarPedidoSePronto,
  gerarPeca,
  religarLaminasParadas,
} from "@/lib/agencia/gerar-peca";
import type { BriefingPecaManual } from "@/lib/agencia/types";

export const runtime = "nodejs";
// 120s é o teto que este projeto aceita: medido em produção, 300 fazia a
// função falhar na partida (HTTP 500 imediato) enquanto 60 e 120 respondiam
// normalmente. É o mesmo valor já usado em /api/adjust.
export const maxDuration = 120;

// Orçamento de tempo próprio, abaixo do maxDuration: o worker para de pegar
// job novo quando o tempo restante não comporta mais uma peça. Sem isso a
// plataforma mataria o processo no meio de uma geração — e aí a peça ficaria
// travada em "gerando" com o crédito já gasto na OpenAI.
//
// Com 120s de teto e uma peça levando cerca de 60s, cabe UMA peça por invocação.
// O lote anda em paralelo porque o pedido e a tela disparam uma invocação por
// peça; o cron de minuto em minuto é a rede para o que sobrar.
const ORCAMENTO_MS = 100_000;
const RESERVA_POR_PECA_MS = 95_000;
// Até quando a peça pode usar a função, com 10 s de margem antes dos 120 s. A ficha e
// a imagem se medem por aqui: o que não couber sai na passada seguinte (ver gerar-peca.ts).
const PRAZO_DA_PECA_MS = 110_000;

// A função morreu no meio em todas as tentativas (ver destravarJobsAbandonados).
const ESGOTOU_O_TEMPO = Symbol("esgotou o tempo");

function textoDoTempoEsgotado(comArte: boolean): string {
  return comArte
    ? "Ele passou do tempo em todas as tentativas. Peça o ajuste de novo, com uma mudança de cada vez."
    : "A arte passou do tempo em todas as tentativas e não saiu. Clique em Tentar de novo. Se falhar outra vez, encurte o pedido ou tire uma das imagens dele.";
}

// Worker da fila. Acionado pelo cron da Vercel (ver vercel.json) e também
// manualmente logo após a aprovação de um pedido, para o lote começar na
// hora em vez de esperar o próximo minuto.
export async function POST(request: NextRequest) {
  const autorizado = await verificarAcesso(request);
  if (!autorizado) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }

  const inicio = Date.now();
  const { religados, esgotados } = await destravarJobsAbandonados();
  for (const job of esgotados) {
    // A conferência que morreu no meio não mexe na arte: só some o "Conferindo".
    if (job.tipo === "conferir_peca") await marcarConferenciaQueFalhou(job.referencia_id);
    else await marcarPecaComErro(job.referencia_id, true, ESGOTOU_O_TEMPO);
  }
  const processados: { jobId: string; tipo: string; ok: boolean; adiada?: boolean; erro?: string }[] = [];
  // Lâminas de carrossel que entraram na fila porque a capa ficou pronta. As que
  // ficaram paradas numa liberação que falhou entram aqui também.
  let liberadas = await religarLaminasParadas();
  // Imagens que ficaram para a passada seguinte e conferências que entraram na fila:
  // cada uma ganha uma invocação, para não esperar o próximo minuto do cron.
  let seguintes = 0;

  // A primeira iteração sempre roda: com o orçamento apertado de 120s, a
  // checagem de tempo sozinha nunca liberaria nem uma peça, e a fila ficaria
  // parada para sempre.
  let primeiraRodada = true;
  while (primeiraRodada || Date.now() - inicio < ORCAMENTO_MS - RESERVA_POR_PECA_MS) {
    primeiraRodada = false;
    const job = await reservarProximoJob();
    if (!job) break;

    try {
      if (job.tipo === "gerar_peca") {
        const feita = await gerarPeca(job.referencia_id, {
          jobId: job.id,
          ficha: fichaDoJob(job),
          prazoFinalMs: inicio + PRAZO_DA_PECA_MS,
        });
        liberadas += feita.liberadas;
        if (feita.conferencia) seguintes += 1;
      } else if (job.tipo === "conferir_peca") {
        await conferirPeca(job.referencia_id);
      } else {
        throw new Error(`Tipo de job desconhecido: ${job.tipo}`);
      }
      await concluirJob(job.id);
      processados.push({ jobId: job.id, tipo: job.tipo, ok: true });
    } catch (e) {
      if (e instanceof ImagemFicaParaDepois) {
        await adiarJob(job);
        seguintes += 1;
        processados.push({ jobId: job.id, tipo: job.tipo, ok: true, adiada: true });
        continue;
      }
      const erro = e instanceof Error ? e.message : String(e);
      console.error(`[fila] job ${job.id} falhou:`, e);
      // O texto técnico fica no job; a peça recebe o que o operador entende e o que fazer.
      const definitivo = job.tentativas >= job.max_tentativas || naoAdiantaRepetir(e);
      await falharJob(job, erro, { definitivo });
      if (job.tipo === "gerar_peca") await marcarPecaComErro(job.referencia_id, definitivo, e);
      processados.push({ jobId: job.id, tipo: job.tipo, ok: false, erro });
    }
  }

  // As lâminas saem juntas, uma invocação para cada, como as peças de um pedido novo.
  if (liberadas + seguintes > 0) dispararWorker(request, liberadas + seguintes);

  return NextResponse.json({
    destravados: religados,
    esgotados: esgotados.length,
    processados: processados.length,
    detalhes: processados,
    duracaoMs: Date.now() - inicio,
  });
}

// Deixa a peça em erro só quando as tentativas acabaram — enquanto houver
// retry pendente ela volta para "pendente", senão o operador veria um erro
// que o próprio sistema ainda vai resolver sozinho.
//
// Não há crédito a devolver: ele só sai na aprovação, e peça sem arte não é aprovada.
//
// `falha` é o erro da geração, traduzido aqui para o operador (ver erros-openai.ts), ou
// ESGOTOU_O_TEMPO, quando a função morreu no meio em todas as tentativas.
async function marcarPecaComErro(pecaId: string, definitivo: boolean, falha: unknown) {
  try {
    const supabase = createAdminClient();
    const { data: peca } = await supabase
      .from("pecas")
      .select("pedido_id, imagem_url, briefing")
      .eq("id", pecaId)
      .maybeSingle();
    if (!peca) return;

    const comArte = Boolean(peca.imagem_url);
    const erro =
      falha === ESGOTOU_O_TEMPO
        ? textoDoTempoEsgotado(comArte)
        : mensagemParaOperador(falha, { vaiTentarDeNovo: !definitivo, comArte });

    // Peça que já tem imagem só pode ter falhado num ajuste, e a entrega de antes
    // continua valendo: não vira erro e o botão "Tentar de novo" não aparece para
    // recriar do zero uma arte que estava boa.
    if (definitivo && peca.imagem_url) {
      await supabase
        .from("pecas")
        .update({ status: "gerada", erro: `O ajuste não saiu e a arte anterior foi mantida. ${erro}` })
        .eq("id", pecaId);
    } else {
      await supabase
        .from("pecas")
        .update({ status: definitivo ? "erro" : "pendente", erro })
        .eq("id", pecaId);
    }

    // A capa do carrossel não saiu: as outras lâminas, que esperavam por ela, não têm
    // como sair. Ficam em erro para o pedido fechar, e "Tentar de novo" na capa as
    // põe de volta na fila quando ela ficar pronta (ver liberarLaminas).
    if (definitivo && !peca.imagem_url && (peca.briefing as BriefingPecaManual | null)?.carrossel?.lamina === 1) {
      const { data: irmas } = await supabase
        .from("pecas")
        .select("id, briefing")
        .eq("pedido_id", peca.pedido_id)
        .eq("status", "pendente")
        .is("imagem_url", null);
      const esperando = (irmas ?? [])
        .filter((p) => (p.briefing as BriefingPecaManual | null)?.carrossel)
        .map((p) => p.id as string);
      if (esperando.length > 0) {
        await supabase
          .from("pecas")
          .update({ status: "erro", erro: "A capa não saiu. Tente a capa de novo: esta lâmina sai depois dela." })
          .in("id", esperando);
      }
    }

    if (definitivo) await encerrarPedidoSePronto(peca.pedido_id);
  } catch (e) {
    console.error("[fila] falha ao marcar peça com erro:", e);
  }
}

// Mesma cutucada de /api/geracoes/criar: uma invocação por peça, dentro de after()
// para sobreviver ao fim desta resposta. Se não sair, o cron e a tela do pedido
// pegam as lâminas em até um minuto.
function dispararWorker(request: NextRequest, invocacoes: number) {
  const base = process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : new URL(request.url).origin;
  const segredo = process.env.CRON_SECRET;
  after(async () => {
    await Promise.all(
      Array.from({ length: invocacoes }, () =>
        fetch(`${base}/api/fila/processar`, {
          method: "POST",
          headers: segredo ? { authorization: `Bearer ${segredo}` } : {},
          signal: AbortSignal.timeout(3000),
        }).catch(() => {}),
      ),
    );
  });
}

// Aceita duas origens: o cron da Vercel (Bearer CRON_SECRET) e um operador
// logado disparando o processamento pela interface.
async function verificarAcesso(request: NextRequest): Promise<boolean> {
  const segredo = process.env.CRON_SECRET;
  const header = request.headers.get("authorization");
  if (segredo && header === `Bearer ${segredo}`) return true;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return false;

  const { data: perfil } = await supabase
    .from("users")
    .select("papel, ativo")
    .eq("id", user.id)
    .maybeSingle();
  return Boolean(perfil?.ativo && (perfil.papel === "socio" || perfil.papel === "colaborador"));
}

// O cron da Vercel chama via GET.
export async function GET(request: NextRequest) {
  return POST(request);
}
