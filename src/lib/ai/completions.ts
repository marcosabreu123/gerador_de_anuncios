import { APIConnectionTimeoutError, type OpenAI } from "openai";
import type {
  ChatCompletion,
  ChatCompletionCreateParamsNonStreaming,
} from "openai/resources/chat/completions";
import { naoAdiantaRepetir } from "./erros-openai";

// Recusa do modelo (guardrail de conteúdo) é um modo de falha bem diferente
// de "a API caiu" ou "o conteúdo não é JSON válido" — não deve ser tratada
// como se fosse texto normal indo pro JSON.parse do chamador.
export class RecusaModeloError extends Error {
  constructor() {
    super("O modelo se recusou a responder a essa solicitação.");
    this.name = "RecusaModeloError";
  }
}

export interface OpcoesCompletion {
  // Hora (em Date.now()) até a qual a resposta precisa chegar. Cada tentativa espera
  // só o que falta, para quem chama ainda ter tempo de seguir depois.
  prazo?: number;
  // Falso quando o tempo esgotado tende a se repetir com a mesma entrada: a ficha com
  // imagem de estilo e pedido longo passou dos 40 s duas vezes seguidas em 07/12/2026,
  // e a segunda tentativa só gastou o tempo que a imagem precisava.
  repetirAposDemora?: boolean;
}

// Menos que isto não dá para uma resposta do modelo: a tentativa nem começa.
const MINIMO_POR_TENTATIVA_MS = 8_000;

// Chamada de chat completion com 1 retry automático. Falha transiente de
// rede/API (timeout, 5xx) não deve virar erro cru pro usuário já na primeira
// tentativa — só depois da segunda falha o chamador cai no fallback dele.
// Não faz parse do conteúdo aqui: cada chamador extrai/interpreta o texto
// (JSON ou texto livre) do jeito que precisa, com seu próprio try/catch e
// fallback específico — falha de API e falha de parse nunca se misturam.
//
// Saldo zerado e recusa não se resolvem tentando de novo, e saem na hora.
export async function criarCompletionComRetry(
  openai: OpenAI,
  params: ChatCompletionCreateParamsNonStreaming,
  opcoes: OpcoesCompletion = {},
): Promise<ChatCompletion> {
  let ultimoErro: unknown;
  for (let tentativa = 0; tentativa < 2; tentativa++) {
    const resta = opcoes.prazo === undefined ? undefined : opcoes.prazo - Date.now();
    if (resta !== undefined && resta < MINIMO_POR_TENTATIVA_MS) {
      ultimoErro ??= new Error("Não sobrou tempo para a resposta do modelo.");
      break;
    }
    try {
      const completion = await openai.chat.completions.create(
        params,
        resta === undefined ? undefined : { timeout: Math.min(resta, openai.timeout) },
      );
      if (completion.choices[0]?.message?.refusal) {
        throw new RecusaModeloError();
      }
      return completion;
    } catch (e) {
      ultimoErro = e;
      if (e instanceof RecusaModeloError || naoAdiantaRepetir(e)) throw e;
      if (opcoes.repetirAposDemora === false && e instanceof APIConnectionTimeoutError) throw e;
    }
  }
  throw ultimoErro;
}
