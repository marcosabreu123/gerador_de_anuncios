import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { contatosParaInstrucao, identidadeParaInstrucao } from "@/lib/ai/agente-pedido";
import { imagemParaLeitura } from "@/lib/ai/ler-referencias";
import { melhorarIdeia } from "@/lib/ai/melhorar-ideia";
import { TEXT_PROMPT_BUILDER_MODEL } from "@/lib/ai/models";
import { MAX_LAMINAS, MIN_LAMINAS } from "@/lib/agencia/carrossel";
import { custoDaFalha, custoTextoUSD, registrarGeracao } from "@/lib/agencia/custo";
import { leituraEmDia } from "@/lib/agencia/leitura-referencias";
import {
  DEFINICAO_OBJETIVO,
  lerTextosObrigatorios,
  objetivoValido,
  textosObrigatoriosEmTexto,
  type ObjetivoArte,
} from "@/lib/agencia/objetivos";
import { rascunhoValido } from "@/lib/agencia/rascunho";
import { transcreverPedido } from "@/lib/agencia/transcricao";
import type { BrandKit, Cliente, Referencia } from "@/lib/agencia/types";

export const runtime = "nodejs";
export const maxDuration = 120;

// Devolve o briefing sugerido para a ideia do operador, em texto ou áudio.
//
// Não cria pedido nem consome pacote: o que vale é o texto que ele aprovar e
// mandar gerar em /api/geracoes/criar. O custo da chamada entra no rateio do
// cliente, marcado com o rascunho do formulário, e passa para o pedido quando ele
// for criado (ver rascunho.ts).
//
// Com "laminas", o briefing vira o roteiro de um carrossel (ver carrossel.ts).
export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });

  // Gasta API: mesma exigência de /api/geracoes/criar.
  const { data: perfil } = await supabase
    .from("users")
    .select("papel, ativo")
    .eq("id", user.id)
    .maybeSingle();
  if (!perfil?.ativo || (perfil.papel !== "socio" && perfil.papel !== "colaborador")) {
    return NextResponse.json({ error: "Sem permissão para gerar." }, { status: 403 });
  }

  let clienteId = "";
  let ideia = "";
  let anterior: string | undefined;
  let imagemUrl: string | undefined;
  let audio: File | null = null;
  let objetivo: ObjetivoArte = "livre";
  let camposBrutos: unknown = {};
  let arteDeEvento = false;
  let laminas: number | undefined;
  let rascunho: string | null = null;

  try {
    if ((request.headers.get("content-type") ?? "").includes("multipart/form-data")) {
      const form = await request.formData();
      clienteId = String(form.get("clienteId") ?? "");
      ideia = String(form.get("ideia") ?? "");
      imagemUrl = (form.get("imagemUrl") as string) || undefined;
      objetivo = objetivoValido(form.get("objetivo"));
      camposBrutos = JSON.parse(String(form.get("campos") ?? "{}"));
      arteDeEvento = form.get("arteDeEvento") === "true";
      laminas = Number(form.get("laminas") ?? 0) || undefined;
      rascunho = rascunhoValido(form.get("rascunho"));
      const arquivo = form.get("audio");
      if (arquivo instanceof File && arquivo.size > 0) audio = arquivo;
    } else {
      const body = (await request.json()) as Record<string, unknown>;
      clienteId = String(body.clienteId ?? "");
      ideia = String(body.ideia ?? "");
      anterior = (body.anterior as string) || undefined;
      imagemUrl = (body.imagemUrl as string) || undefined;
      objetivo = objetivoValido(body.objetivo);
      camposBrutos = body.campos ?? {};
      arteDeEvento = body.arteDeEvento === true;
      laminas = Number(body.laminas ?? 0) || undefined;
      rascunho = rascunhoValido(body.rascunho);
    }
  } catch {
    return NextResponse.json({ error: "Requisição inválida." }, { status: 400 });
  }

  if (!clienteId) return NextResponse.json({ error: "Informe o cliente." }, { status: 400 });
  if (laminas !== undefined && (!Number.isInteger(laminas) || laminas < MIN_LAMINAS || laminas > MAX_LAMINAS)) {
    return NextResponse.json(
      { error: `O carrossel precisa ter de ${MIN_LAMINAS} a ${MAX_LAMINAS} lâminas.` },
      { status: 400 },
    );
  }
  const obrigatorios = lerTextosObrigatorios(objetivo, camposBrutos);
  if (!obrigatorios) {
    return NextResponse.json({ error: "Um dos campos ficou longo demais para caber na arte." }, { status: 400 });
  }
  if (!ideia.trim() && !audio && obrigatorios.length === 0) {
    return NextResponse.json({ error: "Escreva ou grave a ideia primeiro." }, { status: 400 });
  }

  const { data: clienteRaw } = await supabase.from("clientes").select("*").eq("id", clienteId).maybeSingle();
  if (!clienteRaw) return NextResponse.json({ error: "Cliente não encontrado." }, { status: 404 });
  const cliente = clienteRaw as Cliente;
  if (!cliente.ativo) {
    return NextResponse.json(
      { error: "Este cliente está arquivado. Reative antes de produzir." },
      { status: 409 },
    );
  }

  const [{ data: brandKitRaw }, { data: referenciasRaw }] = await Promise.all([
    supabase.from("brand_kits").select("*").eq("cliente_id", clienteId).maybeSingle(),
    supabase.from("referencias").select("*").eq("cliente_id", clienteId).order("created_at", { ascending: false }),
  ]);
  const brandKit = (brandKitRaw as BrandKit) ?? null;

  if (audio) {
    try {
      // Soma ao que já estava digitado: o operador pode ter começado escrevendo.
      ideia = [ideia.trim(), await transcreverPedido(audio, clienteId, rascunho)].filter(Boolean).join("\n");
    } catch (e) {
      console.error("[/api/geracoes/melhorar-ideia] transcrição:", e);
      return NextResponse.json({ error: "Não consegui ouvir o áudio. Tente de novo ou digite a ideia." }, { status: 502 });
    }
    if (!ideia.trim()) {
      return NextResponse.json({ error: "Não entendi o áudio. Tente de novo ou digite a ideia." }, { status: 400 });
    }
  }

  // Normalmente já está pronta: a tela de criação dispara a leitura ao abrir.
  const [referencias, imagemDoPedido] = await Promise.all([
    leituraEmDia(cliente, brandKit, (referenciasRaw ?? []) as Referencia[]),
    imagemUrl ? imagemParaLeitura(imagemUrl) : null,
  ]);

  // O objetivo e os campos vão junto da ideia: a sugestão parte deles e a conferência
  // de fidelidade conhece os preços e as datas que vieram por ali. Para a tela volta
  // só o que o operador escreveu ou falou.
  const textos = textosObrigatoriosEmTexto(obrigatorios);
  const ideiaCompleta = [
    ideia.trim(),
    objetivo !== "livre" ? `Objetivo da peça: ${DEFINICAO_OBJETIVO[objetivo].rotulo}.` : "",
    textos ? `Textos que o operador preencheu e que entram na arte exatamente assim:\n${textos}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const inicio = Date.now();
  try {
    const { briefing, faltou, avisos, uso } = await melhorarIdeia({
      ideia: ideiaCompleta,
      identidade: identidadeParaInstrucao(cliente, brandKit, { evento: arteDeEvento }),
      contatos: contatosParaInstrucao(brandKit),
      referencias,
      imagemDoPedido: imagemDoPedido ?? undefined,
      anterior,
      arteDeEvento,
      laminas,
    });

    await registrarGeracao({
      tipo: "texto",
      etapa: "briefing",
      modelo: uso.modelo,
      custoUsd: custoTextoUSD(uso.modelo, uso.entrada, uso.saida),
      usageRaw: { entrada: uso.entrada, saida: uso.saida, estimado: false, ...(rascunho ? { rascunho } : {}) },
      duracaoMs: Date.now() - inicio,
      clienteId,
    });

    return NextResponse.json({ ideia, briefing, faltou, avisos });
  } catch (e) {
    console.error("[/api/geracoes/melhorar-ideia]", e);
    // Falha também custa. Sem usage na resposta, estima pelo consumo medido.
    await registrarGeracao({
      tipo: "texto",
      etapa: "briefing",
      modelo: TEXT_PROMPT_BUILDER_MODEL,
      custoUsd: custoDaFalha(e, custoTextoUSD(TEXT_PROMPT_BUILDER_MODEL, 1800, 250)),
      usageRaw: { estimado: true, ...(rascunho ? { rascunho } : {}) },
      duracaoMs: Date.now() - inicio,
      sucesso: false,
      erro: e instanceof Error ? e.message : String(e),
      clienteId,
    });
    // A ideia volta junto: se veio de áudio, a transcrição não pode se perder.
    return NextResponse.json(
      { error: "Não consegui melhorar agora. Você pode gerar com o seu texto.", ideia },
      { status: 500 },
    );
  }
}
