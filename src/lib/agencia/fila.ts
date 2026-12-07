import { createAdminClient } from "@/lib/supabase/admin";
import type { FichaGuardada, FilaJob, TipoJob } from "./types";

// Fila de jobs em tabela, processada por um worker acionado por cron.
//
// Por que existe: um lote de 5 imagens leva de 3 a 8 minutos (cada geração
// com gpt-image-2 custa 40-90s, medido ao vivo neste projeto). Isso não cabe
// numa request da Vercel, nem com maxDuration no teto. Com a fila, o operador
// aprova o lote e pode fechar o notebook — o trabalho continua.
//
// Usa o client admin de propósito: o worker roda a partir do cron, sem sessão
// de usuário, então não há auth.uid() para as policies de RLS avaliarem.

const LIMITE_PADRAO = 3;

export async function enfileirar(
  tipo: TipoJob,
  referenciaId: string,
  payload?: Record<string, unknown>,
  opcoes: { maxTentativas?: number } = {},
): Promise<void> {
  const supabase = createAdminClient();
  const { error } = await supabase.from("fila_jobs").insert({
    tipo,
    referencia_id: referenciaId,
    payload: payload ?? null,
    ...(opcoes.maxTentativas ? { max_tentativas: opcoes.maxTentativas } : {}),
  });
  if (error) {
    console.error("[fila] falha ao enfileirar:", error);
    throw new Error("Não foi possível enfileirar o trabalho.");
  }
}

// Job ainda por fazer ou em curso para esta peça. Pedido repetido não pode pôr
// outro: os dois rodariam e pagariam a imagem duas vezes. A conferência da arte
// não conta: ela não impede um ajuste.
export async function temJobAberto(referenciaId: string): Promise<boolean> {
  const { data, error } = await createAdminClient()
    .from("fila_jobs")
    .select("id")
    .eq("referencia_id", referenciaId)
    .eq("tipo", "gerar_peca")
    .in("status", ["pendente", "processando"])
    .limit(1);
  if (error) throw new Error("Não consegui consultar a fila.");
  return (data ?? []).length > 0;
}

// Reserva um job para processamento. O `.eq("status", "pendente")` dentro do
// próprio UPDATE é o que impede dois workers de pegarem o mesmo job quando
// duas execuções do cron se sobrepõem — mesma ideia do débito atômico de
// crédito do modelo antigo.
export async function reservarProximoJob(): Promise<FilaJob | null> {
  const supabase = createAdminClient();

  const { data: candidatos } = await supabase
    .from("fila_jobs")
    .select("*")
    .eq("status", "pendente")
    .lte("agendado_para", new Date().toISOString())
    .order("created_at", { ascending: true })
    .limit(LIMITE_PADRAO);

  for (const candidato of candidatos ?? []) {
    const { data: reservado } = await supabase
      .from("fila_jobs")
      .update({
        status: "processando",
        iniciado_em: new Date().toISOString(),
        tentativas: candidato.tentativas + 1,
      })
      .eq("id", candidato.id)
      .eq("status", "pendente")
      .select("*")
      .maybeSingle();

    if (reservado) return reservado as FilaJob;
  }

  return null;
}

export async function concluirJob(id: string): Promise<void> {
  const supabase = createAdminClient();
  await supabase
    .from("fila_jobs")
    .update({ status: "concluido", concluido_em: new Date().toISOString() })
    .eq("id", id);
}

// Falha com retry. Volta para "pendente" enquanto houver tentativa sobrando,
// com espera crescente — uma instabilidade momentânea da OpenAI não deve
// queimar a peça de um cliente pagante.
//
// `definitivo` encerra antes das tentativas acabarem: saldo zerado e recusa do
// filtro de conteúdo dariam o mesmo erro nas próximas (ver erros-openai.ts).
export async function falharJob(job: FilaJob, erro: string, opcoes: { definitivo?: boolean } = {}): Promise<void> {
  const supabase = createAdminClient();
  const esgotou = opcoes.definitivo === true || job.tentativas >= job.max_tentativas;

  if (esgotou) {
    await supabase
      .from("fila_jobs")
      .update({ status: "erro", erro, concluido_em: new Date().toISOString() })
      .eq("id", job.id);
    return;
  }

  const esperaMs = job.tentativas * 60_000;
  await supabase
    .from("fila_jobs")
    .update({
      status: "pendente",
      erro,
      agendado_para: new Date(Date.now() + esperaMs).toISOString(),
    })
    .eq("id", job.id);
}

// A ficha saiu, mas não sobrou tempo para a imagem nesta função: o job volta para a
// fila na hora, sem contar tentativa, e a passada seguinte faz só a imagem, com a
// ficha guardada (ver guardarFichaNoJob). Não entra em laço: com a ficha guardada,
// gerarPeca sempre tenta a imagem.
export async function adiarJob(job: FilaJob): Promise<void> {
  await createAdminClient()
    .from("fila_jobs")
    .update({
      status: "pendente",
      tentativas: Math.max(0, job.tentativas - 1),
      agendado_para: new Date().toISOString(),
      erro: null,
    })
    .eq("id", job.id)
    .eq("status", "processando");
}

export function fichaDoJob(job: FilaJob): FichaGuardada | undefined {
  const ficha = (job.payload as { ficha?: FichaGuardada } | null)?.ficha;
  return ficha && typeof ficha === "object" ? ficha : undefined;
}

// Guarda no job o que já está pronto antes da imagem. Nunca lança: perder a ficha
// só custa refazê-la na próxima tentativa.
export async function guardarFichaNoJob(jobId: string, ficha: FichaGuardada): Promise<void> {
  try {
    const supabase = createAdminClient();
    const { data } = await supabase.from("fila_jobs").select("payload").eq("id", jobId).maybeSingle();
    const payload = (data?.payload ?? {}) as Record<string, unknown>;
    const { error } = await supabase
      .from("fila_jobs")
      .update({ payload: { ...payload, ficha } })
      .eq("id", jobId);
    if (error) console.error("[fila] a ficha não foi guardada:", error.message);
  } catch (e) {
    console.error("[fila] a ficha não foi guardada:", e);
  }
}

// Jobs travados em "processando" (ex.: a function morreu no meio). Sem isso
// eles ficariam parados para sempre, e o lote nunca concluiria.
//
// Três minutos bastam porque nenhuma função vive mais de 120s: passado isso, o
// job está morto com certeza. Cada reserva já conta uma tentativa, então quem
// esgotou sai da fila em vez de voltar. Sem esse limite, uma peça que sempre
// estoura o tempo gastaria na OpenAI para sempre sem entregar nada.
export async function destravarJobsAbandonados(
  minutos = 3,
): Promise<{ religados: number; esgotados: FilaJob[] }> {
  const supabase = createAdminClient();
  const limite = new Date(Date.now() - minutos * 60_000).toISOString();

  const { data: presos } = await supabase
    .from("fila_jobs")
    .select("*")
    .eq("status", "processando")
    .lt("iniciado_em", limite);

  let religados = 0;
  const esgotados: FilaJob[] = [];

  for (const job of (presos ?? []) as FilaJob[]) {
    const esgotou = job.tentativas >= job.max_tentativas;
    const { data: liberado } = await supabase
      .from("fila_jobs")
      .update(
        esgotou
          ? {
              status: "erro",
              erro: "Processamento interrompido em todas as tentativas",
              concluido_em: new Date().toISOString(),
            }
          : { status: "pendente", erro: "Reiniciado após processamento interrompido" },
      )
      .eq("id", job.id)
      .eq("status", "processando")
      .select("id")
      .maybeSingle();

    if (!liberado) continue;
    if (esgotou) esgotados.push(job);
    else religados += 1;
  }

  return { religados, esgotados };
}
