import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { rascunhoValido } from "@/lib/agencia/rascunho";
import { transcreverPedido } from "@/lib/agencia/transcricao";
import { avisoDeSaldo } from "@/lib/ai/erros-openai";

export const runtime = "nodejs";
export const maxDuration = 60;

// Devolve em texto o áudio que o operador gravou no pedido, para a caixa de texto.
// Não gera nem melhora: o operador confere o que foi entendido e escolhe o próximo
// passo. O custo entra no rateio do cliente, marcado com o rascunho do formulário,
// e passa para o pedido quando ele for criado (ver rascunho.ts).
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
  let rascunho: string | null = null;
  let audio: File | null = null;
  try {
    const form = await request.formData();
    clienteId = String(form.get("clienteId") ?? "");
    rascunho = rascunhoValido(form.get("rascunho"));
    const arquivo = form.get("audio");
    if (arquivo instanceof File && arquivo.size > 0) audio = arquivo;
  } catch {
    return NextResponse.json({ error: "Requisição inválida." }, { status: 400 });
  }

  if (!clienteId) return NextResponse.json({ error: "Informe o cliente." }, { status: 400 });
  if (!audio) return NextResponse.json({ error: "O áudio chegou vazio. Grave de novo." }, { status: 400 });

  const { data: cliente } = await supabase.from("clientes").select("ativo").eq("id", clienteId).maybeSingle();
  if (!cliente) return NextResponse.json({ error: "Cliente não encontrado." }, { status: 404 });
  if (!cliente.ativo) {
    return NextResponse.json(
      { error: "Este cliente está arquivado. Reative antes de produzir." },
      { status: 409 },
    );
  }

  let texto: string;
  try {
    texto = (await transcreverPedido(audio, clienteId, rascunho)).trim();
  } catch (e) {
    console.error("[/api/geracoes/transcrever]", e);
    return NextResponse.json(
      { error: avisoDeSaldo(e) ?? "Não consegui ouvir o áudio. Tente de novo ou digite o pedido." },
      { status: 502 },
    );
  }
  if (!texto) {
    return NextResponse.json({ error: "Não entendi o áudio. Tente de novo ou digite o pedido." }, { status: 400 });
  }

  return NextResponse.json({ texto });
}
