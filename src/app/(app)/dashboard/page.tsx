import { requireSocio } from "@/lib/auth";
import PainelDoMes from "@/components/PainelDoMes";
import { periodoDoMes, relatorioDoMes } from "@/lib/agencia/relatorio";
import { hojeSP, mesDoEndereco } from "@/lib/datas";

// O mês vem do endereço (?mes=2026-11); sem ele, o mês de hoje em São Paulo.
export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ mes?: string }> }) {
  await requireSocio();
  const { mes: mesPedido } = await searchParams;
  const hoje = hojeSP();
  const mes = mesDoEndereco(mesPedido, hoje);
  const relatorio = await relatorioDoMes(periodoDoMes(mes.chave));

  // Só o mês de hoje tem um dia de hoje para marcar no gráfico.
  const diaDeHoje = mes.chave === hoje.slice(0, 7) ? Number(hoje.slice(8, 10)) : null;

  return <PainelDoMes {...relatorio} mes={mes} hoje={diaDeHoje} />;
}
