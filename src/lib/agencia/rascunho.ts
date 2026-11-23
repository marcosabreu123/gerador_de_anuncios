import { createAdminClient } from "@/lib/supabase/admin";
import { sessaoValida } from "./cadastro-ia";

// O formulário de pedido nasce com um id de rascunho. O que gasta API antes de o
// pedido existir, o áudio e o "Melhorar minha ideia", entra no custo do cliente
// marcado com ele, e passa para o pedido quando o pedido é criado. Sem isso o custo
// do pedido mostrava só a direção de arte e as imagens, e o briefing ficava solto.
export const rascunhoValido = sessaoValida;

// Não lança: o pedido já foi criado, e só o detalhamento do custo dele perde.
// Admin porque `geracoes` só é gravada pelo servidor.
export async function levarCustoDoRascunho(rascunho: string, clienteId: string, pedidoId: string): Promise<void> {
  try {
    const { error } = await createAdminClient()
      .from("geracoes")
      .update({ pedido_id: pedidoId })
      .eq("cliente_id", clienteId)
      .is("pedido_id", null)
      .eq("usage_raw->>rascunho", rascunho);
    if (error) throw error;
  } catch (e) {
    console.error("[rascunho] custo do briefing não passou para o pedido:", e);
  }
}
