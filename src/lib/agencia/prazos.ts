// Prazo de entrega do pedido: o dia em que o cliente precisa da arte, no calendário
// de São Paulo (ver lib/datas.ts). Nulo é sem prazo.
//
// Entregue é aprovado: é a arte aprovada que vai para o cliente. Num pedido comum
// basta uma, porque as variações são opções da mesma arte. No carrossel são todas
// as lâminas, porque a publicação só sai inteira. As peças do "Outro formato" não
// contam: são extras de uma arte que já existe.
//
// Sem imports de servidor: a tela do pedido usa as mesmas contas.

import { diasEntre, hojeSP } from "@/lib/datas";

export type UrgenciaPrazo = "atrasado" | "hoje" | "amanha" | "semana" | "depois";

export interface SituacaoPrazo {
  urgencia: UrgenciaPrazo;
  // Dias até o prazo. Negativo quando já passou.
  dias: number;
  rotulo: string;
  // Classe do selo: atrasado em vermelho, hoje e amanhã em amarelo, o resto neutro.
  tom: string;
}

// Pedido atrasado há mais que isso sai da Produção: ou foi entregue por fora, ou
// morreu. Continua com o selo na tela do pedido, onde o prazo pode ser tirado. É a
// mesma janela que marca o cliente como inativo.
export const DIAS_DE_ATRASO_NA_PRODUCAO = 30;

const DIAS_DA_SEMANA = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

// "sex, 28/11". O ano só aparece quando não é o deste ano.
export function diaCurto(dia: string, hoje: string = hojeSP()): string {
  const [ano, mes, d] = dia.split("-");
  const semana = DIAS_DA_SEMANA[new Date(`${dia}T12:00:00Z`).getUTCDay()];
  return `${semana}, ${d}/${mes}${ano !== hoje.slice(0, 4) ? `/${ano}` : ""}`;
}

export function situacaoDoPrazo(prazo: string, hoje: string = hojeSP()): SituacaoPrazo {
  const dias = diasEntre(hoje, prazo);
  if (dias < 0) {
    const atraso = -dias;
    return { urgencia: "atrasado", dias, rotulo: `Atrasado há ${atraso} ${atraso === 1 ? "dia" : "dias"}`, tom: "badge-danger" };
  }
  if (dias === 0) return { urgencia: "hoje", dias, rotulo: "Entrega hoje", tom: "badge-warning" };
  if (dias === 1) return { urgencia: "amanha", dias, rotulo: "Entrega amanhã", tom: "badge-warning" };
  return { urgencia: dias <= 6 ? "semana" : "depois", dias, rotulo: `Entrega ${diaCurto(prazo, hoje)}`, tom: "" };
}

interface PecaParaEntrega {
  status: string;
  // Só o que importa do briefing: se a peça é lâmina de carrossel.
  carrossel?: unknown;
}

export function pedidoEntregue(pecas: PecaParaEntrega[]): boolean {
  const laminas = pecas.filter((p) => Boolean(p.carrossel));
  if (laminas.length > 0) return laminas.every((p) => p.status === "aprovada");
  return pecas.some((p) => p.status === "aprovada");
}

// As peças como vêm do banco, com o briefing inteiro.
export function pecasParaEntrega(pecas: { status: string; briefing: unknown }[]): PecaParaEntrega[] {
  return pecas.map((p) => ({
    status: p.status,
    carrossel: (p.briefing as { carrossel?: unknown } | null)?.carrossel,
  }));
}
