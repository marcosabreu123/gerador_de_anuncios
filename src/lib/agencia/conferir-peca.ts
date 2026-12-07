import OpenAI from "openai";
import { criarCompletionComRetry } from "@/lib/ai/completions";
import { contatosParaInstrucao } from "@/lib/ai/agente-pedido";
import { TEXT_PROMPT_BUILDER_MODEL } from "@/lib/ai/models";
import { createAdminClient } from "@/lib/supabase/admin";
import { custoDaFalha, custoTextoUSD, registrarGeracao } from "./custo";
import { textosObrigatoriosEmTexto } from "./objetivos";
import type { BrandKit, BriefingPecaManual, EtapaCusto } from "./types";

// Conferência automática dos textos de uma arte pronta. A IA lê o que está escrito na
// imagem e compara com o pedido, os textos obrigatórios e os contatos do cadastro.
// Aponta só erro objetivo: letra trocada, preço ou telefone diferente, texto pedido
// que sumiu, texto cortado na borda. Gosto e layout ficam com quem aprova.
//
// Existe porque quem aprova a arte pode não ser quem pediu: em 07/12/2026 a análise
// dos pedidos mostrou erros de letra e de logo que só o dono via. Custa perto de
// US$ 0,01 por arte. Roda na fila, depois que a arte já está salva, e nunca mexe nela.

const MAX_PROBLEMAS = 5;

const SYSTEM = `Você confere artes de anúncio antes de elas irem para o cliente. Leia todos os textos visíveis na imagem e compare com o que foi pedido.

Aponte só erros objetivos:
- palavra com letra trocada, faltando ou sobrando, ou que não existe em português;
- preço, data, horário, telefone, @ do Instagram ou endereço diferente do que está no pedido, nos textos obrigatórios ou nos contatos cadastrados;
- texto obrigatório que não aparece na arte;
- texto cortado pela borda da imagem;
- texto que promete o que o pedido não disse, como preço, desconto, prazo, brinde ou frete.

Não aponte gosto, cor, layout, estilo, tamanho de letra nem a falta de um contato que o pedido não mandou pôr. Um texto que já estava na arte antes de um ajuste pode não estar na instrução: não aponte texto só por isso, só se ele tiver erro de escrita ou contradisser o pedido. O símbolo do Instagram no lugar da palavra "Instagram" está certo.

Responda em JSON: {"problemas": ["..."]}. Cada item é uma frase curta em português simples, dizendo o que está escrito na arte e o que deveria estar, como: "O telefone na arte é (94) 99123-4567, e o cadastrado é (94) 99123-4568." No máximo ${MAX_PROBLEMAS} itens, os mais graves primeiro. Sem erro, responda {"problemas": []}.`;

export async function conferirPeca(pecaId: string): Promise<void> {
  const supabase = createAdminClient();
  const { data: peca } = await supabase
    .from("pecas")
    .select("id, pedido_id, cliente_id, imagem_url, prompt_usado, briefing")
    .eq("id", pecaId)
    .maybeSingle();
  if (!peca?.imagem_url) return;

  const manual = (peca.briefing ?? {}) as BriefingPecaManual;
  // A arte mudou depois que a conferência entrou na fila: a da arte nova vem com ela.
  if (manual.conferencia?.url !== peca.imagem_url) return;

  const { data: brandKit } = await supabase
    .from("brand_kits")
    .select("*")
    .eq("cliente_id", peca.cliente_id)
    .maybeSingle();

  const versao = manual.versoes?.find((v) => v.url === peca.imagem_url);
  const etapa: EtapaCusto = (manual.versoes?.length ?? 0) > 1 ? "refacao" : "criacao";
  const ids = { pecaId: peca.id as string, pedidoId: peca.pedido_id as string, clienteId: peca.cliente_id as string };

  const usuario = [
    `PEDIDO DO OPERADOR: ${manual.prompt || "(sem texto)"}`,
    versao?.ajuste ? `AJUSTE PEDIDO NESTA VERSÃO: ${versao.ajuste}` : null,
    textosObrigatoriosEmTexto(manual.obrigatorios)
      ? `TEXTOS OBRIGATÓRIOS, que deviam estar na arte exatamente assim:\n${textosObrigatoriosEmTexto(manual.obrigatorios)}`
      : null,
    contatosParaInstrucao((brandKit as BrandKit | null) ?? null)
      ? `CONTATOS CADASTRADOS:\n${contatosParaInstrucao((brandKit as BrandKit | null) ?? null)}`
      : null,
    peca.prompt_usado
      ? `INSTRUÇÃO QUE O GERADOR DE IMAGEM RECEBEU (os textos entre aspas são os que deviam estar na arte):\n${peca.prompt_usado}`
      : null,
  ]
    .filter(Boolean)
    .join("\n\n");

  const inicio = Date.now();
  try {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error("OPENAI_API_KEY ausente.");
    const openai = new OpenAI({ apiKey, timeout: 45_000, maxRetries: 0 });
    const completion = await criarCompletionComRetry(openai, {
      model: TEXT_PROMPT_BUILDER_MODEL,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: SYSTEM },
        {
          role: "user",
          content: [
            { type: "text", text: usuario },
            { type: "image_url", image_url: { url: peca.imagem_url as string, detail: "high" } },
          ],
        },
      ],
    });

    const bruto = JSON.parse(completion.choices[0]?.message?.content ?? "{}") as { problemas?: unknown };
    const problemas = (Array.isArray(bruto.problemas) ? bruto.problemas : [])
      .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      .map((p) => p.trim())
      .slice(0, MAX_PROBLEMAS);

    const entrada = completion.usage?.prompt_tokens ?? 0;
    const saida = completion.usage?.completion_tokens ?? 0;
    await registrarGeracao({
      tipo: "texto",
      etapa,
      modelo: TEXT_PROMPT_BUILDER_MODEL,
      custoUsd: custoTextoUSD(TEXT_PROMPT_BUILDER_MODEL, entrada, saida),
      usageRaw: { entrada, saida, estimado: false, conferencia: true },
      duracaoMs: Date.now() - inicio,
      ...ids,
    });
    await gravarConferencia(pecaId, peca.imagem_url as string, { problemas, em: new Date().toISOString() });
  } catch (e) {
    console.error("[conferir-peca] a conferência não saiu:", e);
    await registrarGeracao({
      tipo: "texto",
      etapa,
      modelo: TEXT_PROMPT_BUILDER_MODEL,
      custoUsd: custoDaFalha(e, custoTextoUSD(TEXT_PROMPT_BUILDER_MODEL, 3000, 200)),
      usageRaw: { estimado: true, conferencia: true },
      duracaoMs: Date.now() - inicio,
      sucesso: false,
      erro: e instanceof Error ? e.message : String(e),
      ...ids,
    });
    await gravarConferencia(pecaId, peca.imagem_url as string, { falhou: true, em: new Date().toISOString() });
  }
}

// Relê o briefing antes de gravar: um ajuste pedido enquanto a leitura rodava não
// pode se perder, e a conferência de uma arte que já saiu de uso não vale mais.
async function gravarConferencia(
  pecaId: string,
  url: string,
  resultado: { problemas?: string[]; falhou?: boolean; em: string },
): Promise<void> {
  const supabase = createAdminClient();
  const { data: atual } = await supabase
    .from("pecas")
    .select("imagem_url, briefing")
    .eq("id", pecaId)
    .maybeSingle();
  if (!atual || atual.imagem_url !== url) return;
  const briefing = (atual.briefing ?? {}) as BriefingPecaManual;
  await supabase
    .from("pecas")
    .update({ briefing: { ...briefing, conferencia: { url, ...resultado } } })
    .eq("id", pecaId);
}

// A peça que ficou com a conferência pendente porque o job dela não chegou a rodar
// (a função morreu): a tela deixa de mostrar "Conferindo os textos…".
export async function marcarConferenciaQueFalhou(pecaId: string): Promise<void> {
  try {
    const supabase = createAdminClient();
    const { data: atual } = await supabase
      .from("pecas")
      .select("imagem_url, briefing")
      .eq("id", pecaId)
      .maybeSingle();
    const briefing = (atual?.briefing ?? {}) as BriefingPecaManual;
    if (!atual?.imagem_url || !briefing.conferencia?.pendente || briefing.conferencia.url !== atual.imagem_url) return;
    await gravarConferencia(pecaId, atual.imagem_url as string, { falhou: true, em: new Date().toISOString() });
  } catch (e) {
    console.error("[conferir-peca] falha ao marcar a conferência:", e);
  }
}
