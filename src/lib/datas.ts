// Datas de calendário no fuso de São Paulo, como texto AAAA-MM-DD.
//
// Vencimento é um dia, não um instante: o plano que vence em 10/12 vale o dia 10
// inteiro no relógio de quem atende. Em UTC, depois das 21h a data já virou e o
// plano venceria três horas antes. O banco usa o mesmo dia (schema-cobrancas.sql).

const PARTES_SP = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Sao_Paulo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function hojeSP(agora: Date = new Date()): string {
  const partes = Object.fromEntries(PARTES_SP.formatToParts(agora).map((p) => [p.type, p.value]));
  return `${partes.year}-${partes.month}-${partes.day}`;
}

// Aceita só um dia que existe: "2026-02-30" volta nulo.
export function diaValido(texto: string | null | undefined): string | null {
  if (!texto || !/^\d{4}-\d{2}-\d{2}$/.test(texto)) return null;
  const data = new Date(`${texto}T00:00:00Z`);
  return !Number.isNaN(data.getTime()) && data.toISOString().slice(0, 10) === texto ? texto : null;
}

// O mesmo dia N meses depois. Se o mês de chegada não tem esse dia, fica o
// último dele: 31/01 + 1 mês = 28/02 (29 no ano bissexto).
export function somarMeses(dia: string, meses: number): string {
  const [ano, mes, d] = dia.split("-").map(Number);
  const ultimoDoMes = new Date(Date.UTC(ano, mes - 1 + meses + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ano, mes - 1 + meses, Math.min(d, ultimoDoMes))).toISOString().slice(0, 10);
}

// O dia N dias depois (ou antes, com N negativo).
export function somarDias(dia: string, dias: number): string {
  const [ano, mes, d] = dia.split("-").map(Number);
  return new Date(Date.UTC(ano, mes - 1, d + dias)).toISOString().slice(0, 10);
}

// Dias de `de` até `ate`. Negativo quando `ate` já passou.
export function diasEntre(de: string, ate: string): number {
  return Math.round((Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / 86_400_000);
}

export function formatarDia(dia: string): string {
  const [ano, mes, d] = dia.split("-");
  return `${d}/${mes}/${ano}`;
}

// ---------- Mês escolhido (Painel e Financeiro) ----------

const MES_E_ANO = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });
const SO_O_MES = new Intl.DateTimeFormat("pt-BR", { month: "long", timeZone: "UTC" });

// "novembro de 2026", ou só "novembro".
export function nomeDoMes(chave: string, comAno = true): string {
  const [ano, mes] = chave.split("-").map(Number);
  return (comAno ? MES_E_ANO : SO_O_MES).format(new Date(Date.UTC(ano, mes - 1, 1)));
}

export interface MesEscolhido {
  chave: string; // AAAA-MM
  ano: string;
  inicio: string; // AAAA-MM-DD
  fim: string; // AAAA-MM-DD
  rotulo: string; // "novembro de 2026"
  anterior: string; // AAAA-MM
  // Nulo no mês de hoje: o futuro ainda não tem nada.
  seguinte: string | null;
}

function chaveDoMes(ano: number, mes: number): string {
  const data = new Date(Date.UTC(ano, mes - 1, 1));
  return `${data.getUTCFullYear()}-${String(data.getUTCMonth() + 1).padStart(2, "0")}`;
}

// O mês do endereço (?mes=2026-10). Fora do formato ou depois de hoje, vale o
// mês de hoje em São Paulo.
export function mesDoEndereco(valor: string | undefined, hoje: string = hojeSP()): MesEscolhido {
  const mesDeHoje = hoje.slice(0, 7);
  const pedido = /^\d{4}-(0[1-9]|1[0-2])$/.test(valor ?? "") && valor! <= mesDeHoje ? valor! : mesDeHoje;
  const [ano, mes] = pedido.split("-").map(Number);
  const ultimoDia = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  const seguinte = chaveDoMes(ano, mes + 1);
  return {
    chave: pedido,
    ano: String(ano),
    inicio: `${pedido}-01`,
    fim: `${pedido}-${String(ultimoDia).padStart(2, "0")}`,
    rotulo: nomeDoMes(pedido),
    anterior: chaveDoMes(ano, mes - 1),
    seguinte: seguinte <= mesDeHoje ? seguinte : null,
  };
}
