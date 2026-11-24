import type { SupabaseClient } from "@supabase/supabase-js";
import type { EstiloComunicacao, Formato, IntensidadeVisual, TipoImagem } from "@/lib/types";
import { MAX_LAMINAS } from "./carrossel";
import { arteDoBriefing, fotosDoBriefing, imagensDoBriefing } from "./imagens-pedido";
import { pedidoDosCampos, type ObjetivoArte } from "./objetivos";
import {
  operadorEscreveu,
  type BriefingPecaManual,
  type ImagemDoPedido,
  type ModoImagemEnviada,
  type Pedido,
} from "./types";

// Um pedido antigo aberto de novo pelo botão "Repetir pedido": texto e controles
// voltam como estavam, e o operador muda só o que quiser.
export interface PedidoParaRepetir {
  titulo: string;
  prompt: string;
  quantidade: number;
  formato: Formato;
  estilo: EstiloComunicacao;
  intensidade: IntensidadeVisual;
  tipoImagem: TipoImagem;
  // Até 3 fotos do cadastro, na ordem escolhida.
  produtoRefIds: string[];
  // As imagens do pedido com os papéis marcados. A leitura fica para trás: o texto
  // pode mudar, e a criação lê de novo.
  imagens: ImagemDoPedido[];
  // A arte que o pedido melhorou ou recriou, quando foi esse o pedido.
  arteBaseUrl: string | null;
  modoTransformacao: ModoImagemEnviada;
  objetivo: ObjetivoArte;
  // Os campos do objetivo como a tela guarda: { produto: "...", preco: "..." }.
  campos: Record<string, string>;
  arteDeEvento: boolean;
  // Carrossel: o texto é o roteiro inteiro e a quantidade, o número de lâminas.
  carrossel: boolean;
}

// O pedido antigo como estava: o texto do operador e os controles da primeira peça.
// Pedido de outro cliente não serve, mesmo que o id venha no link.
export async function pedidoParaRepetir(
  supabase: SupabaseClient,
  pedidoId: string,
  clienteId: string,
): Promise<PedidoParaRepetir | null> {
  const [{ data: pedidoRaw }, { data: pecas }] = await Promise.all([
    supabase.from("pedidos").select("*").eq("id", pedidoId).eq("cliente_id", clienteId).maybeSingle(),
    supabase.from("pecas").select("briefing").eq("pedido_id", pedidoId).order("ordem"),
  ]);
  const pedido = pedidoRaw as Pedido | null;
  const primeira = (pecas?.[0]?.briefing ?? null) as BriefingPecaManual | null;
  if (!pedido || !primeira) return null;

  const texto = pedido.pedido_original ?? primeira.prompt ?? "";
  const carrossel = Boolean(pedido.carrossel || primeira.carrossel);
  const objetivo = primeira.objetivo ?? "livre";
  const obrigatorios = primeira.obrigatorios ?? [];
  // Pedido feito só pelos campos: o texto foi montado com eles e voltaria repetido.
  const soCampos = obrigatorios.length > 0 && texto === pedidoDosCampos(objetivo, obrigatorios);
  const arte = arteDoBriefing(primeira) ?? null;
  return {
    titulo: pedido.titulo ?? "sem título",
    // "Melhorar esta arte" sem texto guarda uma frase pronta no lugar do pedido.
    prompt: operadorEscreveu(texto) && !soCampos ? texto : "",
    // As adaptações de "Outro formato" não foram pedidas na tela: não contam.
    quantidade: Math.min(
      Math.max((pecas ?? []).filter((p) => !(p.briefing as BriefingPecaManual | null)?.adaptadaDe).length, 1),
      carrossel ? MAX_LAMINAS : 4,
    ),
    // Um ajuste pode ter trocado o formato depois: vale o da primeira versão.
    formato: primeira.versoes?.[0]?.formato ?? primeira.formato ?? "feed-4-5",
    estilo: primeira.estilo ?? "ia_decide",
    intensidade: primeira.intensidade ?? "ia_decide",
    tipoImagem: primeira.tipoImagem ?? "ia_decide",
    produtoRefIds: fotosDoBriefing(primeira),
    imagens: imagensDoBriefing(primeira).map(({ url, usar }) => ({ url, usar })),
    arteBaseUrl: arte,
    // Arte-base sem modo é de antes de o modo existir, e sempre foi melhorada.
    modoTransformacao: arte ? (primeira.modoTransformacao ?? "melhoria_recompositiva") : "referencia",
    objetivo,
    campos: Object.fromEntries(obrigatorios.map((t) => [t.campo, t.valor])),
    arteDeEvento: primeira.arteDeEvento === true,
    carrossel,
  };
}
