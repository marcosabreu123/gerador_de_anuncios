import { APIConnectionTimeoutError, APIError, OpenAIError } from "openai";

// O que deu errado numa chamada à OpenAI, em termos que o operador entende. Até
// 07/12/2026 a tela mostrava o texto cru em inglês ("429 You exceeded your current
// quota...", "Request timed out."), e nada tratava o saldo zerado: a fila repetia
// cada peça três vezes sem chance de sair.
export type TipoFalhaOpenAI = "sem_saldo" | "recusa" | "demora" | "ocupada" | "instavel";

const CODIGOS_SEM_SALDO = new Set(["insufficient_quota", "billing_hard_limit_reached", "billing_not_active"]);
const TEXTO_SEM_SALDO = /exceeded your current quota|billing hard limit|billing details|insufficient[_ ]quota/i;
const TEXTO_DE_RECUSA = /moderation|safety system|content[_ ]policy|content_filter/i;

// O erro da OpenAI que está por trás de `e`. O gerador de imagem embrulha o erro
// original num Error em português, com o original em `cause` (ver openai-image.ts).
export function erroDaApi(e: unknown): Error | null {
  let atual: unknown = e;
  for (let i = 0; i < 5 && atual; i++) {
    if (atual instanceof OpenAIError || (atual instanceof Error && atual.name === "RecusaModeloError")) return atual;
    atual = atual instanceof Error ? atual.cause : undefined;
  }
  return null;
}

// Erro que não veio da OpenAI (imagem que não abriu, Storage fora) devolve null:
// a mensagem dele já é do app e já está em português.
export function tipoDaFalha(e: unknown): TipoFalhaOpenAI | null {
  const erro = erroDaApi(e);
  if (!erro) return null;
  if (erro.name === "RecusaModeloError" || erro.name === "ContentFilterFinishReasonError") return "recusa";
  if (erro instanceof APIConnectionTimeoutError) return "demora";
  if (!(erro instanceof APIError)) return null;
  const codigo = `${erro.code ?? ""} ${erro.type ?? ""}`;
  if (CODIGOS_SEM_SALDO.has(erro.code ?? "") || CODIGOS_SEM_SALDO.has(erro.type ?? "") || TEXTO_SEM_SALDO.test(erro.message)) {
    return "sem_saldo";
  }
  if (erro.status === 429) return "ocupada";
  if (erro.status === 400 && TEXTO_DE_RECUSA.test(`${codigo} ${erro.message}`)) return "recusa";
  if (erro.status === undefined || erro.status >= 500) return "instavel";
  return null;
}

export function semSaldo(e: unknown): boolean {
  return tipoDaFalha(e) === "sem_saldo";
}

// Saldo zerado e recusa do filtro de conteúdo dão o mesmo resultado na segunda e na
// terceira tentativa: repetir só atrasa o aviso ao operador.
export function naoAdiantaRepetir(e: unknown): boolean {
  const tipo = tipoDaFalha(e);
  return tipo === "sem_saldo" || tipo === "recusa";
}

export const AVISO_SEM_SALDO =
  "O saldo da OpenAI acabou e nenhuma arte sai até a recarga. Avise o dono; depois da recarga, tente de novo.";

// Para as telas que chamam a OpenAI na hora (melhorar a ideia, ouvir o áudio, ler as
// imagens): sem saldo o aviso é esse; com qualquer outro erro, o texto da própria tela.
export function avisoDeSaldo(e: unknown): string | null {
  return semSaldo(e) ? AVISO_SEM_SALDO : null;
}

// O texto que fica na peça. `vaiTentarDeNovo`: a fila ainda tem tentativa e o operador
// não precisa fazer nada. `comArte`: a peça já tinha arte, então o que falhou foi um
// ajuste, e o caminho é pedir o ajuste de novo (o Tentar de novo não aparece).
export function mensagemParaOperador(
  e: unknown,
  { vaiTentarDeNovo, comArte }: { vaiTentarDeNovo: boolean; comArte: boolean },
): string {
  const refazer = comArte ? "peça o ajuste de novo" : "clique em Tentar de novo";
  switch (tipoDaFalha(e)) {
    case "sem_saldo":
      return `O saldo da OpenAI acabou e nenhuma arte sai até a recarga. Avise o dono; depois da recarga, ${refazer}.`;
    case "recusa":
      return `A OpenAI recusou este pedido no filtro de conteúdo. Troque a palavra ou a imagem que pode ter causado isso e ${comArte ? "peça o ajuste de novo" : "gere de novo"}.`;
    case "demora":
      return vaiTentarDeNovo
        ? "A OpenAI demorou para responder. O app já está tentando de novo, sem precisar fazer nada."
        : `A OpenAI demorou demais em todas as tentativas. Espere alguns minutos e ${refazer}.`;
    case "ocupada":
      return vaiTentarDeNovo
        ? "A OpenAI está com muitos pedidos agora. O app tenta de novo em instantes, sem precisar fazer nada."
        : `A OpenAI ficou ocupada em todas as tentativas. Espere alguns minutos e ${refazer}.`;
    case "instavel":
      return vaiTentarDeNovo
        ? "A OpenAI ficou instável agora. O app já está tentando de novo, sem precisar fazer nada."
        : `A OpenAI ficou instável em todas as tentativas. Espere alguns minutos e ${refazer}.`;
    default:
      return e instanceof Error ? e.message : String(e);
  }
}
