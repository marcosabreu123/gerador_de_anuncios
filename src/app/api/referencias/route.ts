import { revalidatePath } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import type { TipoReferencia } from "@/lib/agencia/types";

export const runtime = "nodejs";

// Mesma exigência das telas de cliente: operador ativo.
async function operador() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { supabase, erro: NextResponse.json({ error: "Não autenticado." }, { status: 401 }) };

  const { data: perfil } = await supabase
    .from("users")
    .select("papel, ativo")
    .eq("id", user.id)
    .maybeSingle();
  if (!perfil?.ativo || (perfil.papel !== "socio" && perfil.papel !== "colaborador")) {
    return { supabase, erro: NextResponse.json({ error: "Sem permissão." }, { status: 403 }) };
  }
  return { supabase, erro: null };
}

// A página do cliente e a tela de criação mostram os materiais.
function revalidarMateriais(clienteId: string) {
  revalidatePath(`/clientes/${clienteId}`);
  revalidatePath(`/clientes/${clienteId}/nova-geracao`);
}

const TIPOS_VALIDOS: TipoReferencia[] = ["logo", "produto", "arte_aprovada", "referencia_visual", "logo_parceiro"];

// Registra um material já enviado ao Storage pelo navegador (ver
// UploadMaterial). Rota em vez de Server Action porque o upload acontece no
// cliente e precisa de uma resposta para saber se deu certo antes de limpar
// o formulário. Devolve o material registrado: a tela de criação já o mostra
// selecionado, sem recarregar a página.
export async function POST(request: NextRequest) {
  const { supabase, erro } = await operador();
  if (erro) return erro;

  let body: { clienteId?: string; tipo?: string; url?: string; descricao?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Requisição inválida." }, { status: 400 });
  }

  const tipo = (body.tipo ?? "referencia_visual") as TipoReferencia;
  if (!body.clienteId || !body.url) {
    return NextResponse.json({ error: "Dados incompletos." }, { status: 400 });
  }
  if (!TIPOS_VALIDOS.includes(tipo)) {
    return NextResponse.json({ error: "Tipo de material inválido." }, { status: 400 });
  }
  // Sem o nome, a logo de parceiro nunca seria acionada (ver logo-parceiro.ts).
  if (tipo === "logo_parceiro" && !body.descricao?.trim()) {
    return NextResponse.json({ error: "Escreva o nome que aciona a logo." }, { status: 400 });
  }

  const { data: referencia, error } = await supabase
    .from("referencias")
    .insert({
      cliente_id: body.clienteId,
      tipo,
      url: body.url,
      descricao: body.descricao?.trim() || null,
    })
    .select("*")
    .single();

  if (error || !referencia) {
    console.error("[/api/referencias]", error);
    return NextResponse.json({ error: "Falha ao registrar o material." }, { status: 500 });
  }

  revalidarMateriais(body.clienteId);
  return NextResponse.json({ ok: true, referencia });
}

// Tira um material do cadastro do cliente, como o botão da página dele. A tela de
// criação usa para trocar as fotos de produto sem sair dela. O arquivo fica no
// Storage: as artes antigas que usaram a foto continuam abrindo.
export async function DELETE(request: NextRequest) {
  const { supabase, erro } = await operador();
  if (erro) return erro;

  let body: { id?: string; clienteId?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Requisição inválida." }, { status: 400 });
  }
  if (!body.id || !body.clienteId) return NextResponse.json({ error: "Dados incompletos." }, { status: 400 });

  // O cliente vai no filtro: um id de outro cliente não apaga nada.
  const { data: apagadas, error } = await supabase
    .from("referencias")
    .delete()
    .eq("id", body.id)
    .eq("cliente_id", body.clienteId)
    .select("id");
  if (error) {
    console.error("[/api/referencias] DELETE", error);
    return NextResponse.json({ error: "Não consegui tirar o material." }, { status: 500 });
  }
  if (!apagadas?.length) return NextResponse.json({ error: "Material não encontrado." }, { status: 404 });

  revalidarMateriais(body.clienteId);
  return NextResponse.json({ ok: true });
}
