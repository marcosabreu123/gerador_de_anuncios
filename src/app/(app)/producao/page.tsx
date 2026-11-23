import { ehSocio, requireOperador } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { todasAsLinhas } from "@/lib/supabase/todas-as-linhas";
import ListaProducao, { type ClienteCard, type SeloCard } from "@/components/ListaProducao";
import { mesAtual } from "@/lib/agencia/relatorio";
import {
  JANELA_PADRAO,
  imagensDisponiveis,
  montarLinhas,
  prazoDoPlano,
  situacaoDoPlano,
} from "@/lib/agencia/cobrancas";
import { DIAS_DE_ATRASO_NA_PRODUCAO, pedidoEntregue, situacaoDoPrazo } from "@/lib/agencia/prazos";
import { diasDesde, filtroDaProducao, situacaoDoCliente, ultimosPedidos } from "@/lib/agencia/situacao-cliente";
import { hojeSP, somarDias } from "@/lib/datas";
import type { Cliente, Pacote, Pagamento } from "@/lib/agencia/types";

// Onde as artes são feitas: os clientes, o que está em produção e o que espera
// aprovação. Acessível a sócio E colaborador. O que muda por papel é o que
// aparece dentro do cliente (plano e pagamentos só para sócio).
export default async function ProducaoPage({ searchParams }: { searchParams: Promise<{ filtro?: string }> }) {
  const { perfil } = await requireOperador();
  const socio = ehSocio(perfil);
  const supabase = await createClient();
  const periodo = mesAtual();
  const filtro = filtroDaProducao((await searchParams).filtro);
  // Mesmo dia da tela do cliente e da cobrança (ver lib/datas.ts).
  const hoje = hojeSP();

  // Tudo em consultas agregadas em vez de uma por card — com 100 clientes,
  // uma consulta por card deixaria a página inutilizável.
  const [
    { data: clientesRaw },
    { data: pacotesRaw },
    { data: aprovadas },
    { data: prontas },
    { data: pedidosAtivos },
    { data: logos },
    { data: abertos },
    ultimos,
    { data: comPrazo },
  ] = await Promise.all([
    supabase.from("clientes").select("*").order("ativo", { ascending: false }).order("nome"),
    supabase.from("pacotes").select("*"),
    // Em páginas: com 20 a 50 clientes, as artes do mês passam das 1000 linhas que uma
    // consulta traz (ver todas-as-linhas.ts).
    todasAsLinhas((de, ate) =>
      supabase
        .from("pecas")
        .select("cliente_id")
        .eq("status", "aprovada")
        .gte("aprovada_em", periodo.inicio)
        .lte("aprovada_em", periodo.fim)
        .order("id")
        .range(de, ate),
    ),
    // Prontas esperando aprovação, de qualquer mês: é trabalho parado.
    todasAsLinhas((de, ate) =>
      supabase.from("pecas").select("cliente_id").eq("status", "gerada").order("id").range(de, ate),
    ),
    supabase.from("pedidos").select("cliente_id").in("status", ["processando", "planejado"]),
    supabase.from("referencias").select("cliente_id, url").eq("tipo", "logo"),
    // Cobrança é do sócio: o colaborador nem consulta os pagamentos.
    socio ? supabase.from("pagamentos").select("*").eq("status", "pendente") : { data: [] },
    ultimosPedidos(supabase),
    // Pedidos com prazo, com as peças para saber se já foram entregues. Atrasado há
    // mais de 30 dias sai daqui (ver prazos.ts).
    todasAsLinhas((de, ate) =>
      supabase
        .from("pedidos")
        .select("cliente_id, prazo, pecas(status, carrossel:briefing->carrossel)")
        .not("prazo", "is", null)
        .gte("prazo", somarDias(hoje, -DIAS_DE_ATRASO_NA_PRODUCAO))
        .order("id")
        .range(de, ate),
    ),
  ]);

  const clientes = (clientesRaw ?? []) as Cliente[];
  const pacotes = (pacotesRaw ?? []) as Pacote[];

  const pacotesPorCliente = new Map<string, Pacote[]>();
  for (const p of pacotes) {
    const lista = pacotesPorCliente.get(p.cliente_id);
    if (lista) lista.push(p);
    else pacotesPorCliente.set(p.cliente_id, [p]);
  }

  const contar = (linhas: { cliente_id: string }[] | null) => {
    const n = new Map<string, number>();
    for (const l of linhas ?? []) n.set(l.cliente_id, (n.get(l.cliente_id) ?? 0) + 1);
    return n;
  };
  const aprovadasPorCliente = contar(aprovadas);
  const prontasPorCliente = contar(prontas);
  const emAndamento = new Set((pedidosAtivos ?? []).map((p) => p.cliente_id));
  const logoPorCliente = new Map((logos ?? []).map((l) => [l.cliente_id, l.url as string]));

  // O prazo mais perto de cada cliente, entre os pedidos ainda sem entrega.
  const prazoPorCliente = new Map<string, { prazo: string; pedidos: number }>();
  for (const p of (comPrazo ?? []) as { cliente_id: string; prazo: string; pecas: { status: string; carrossel: unknown }[] | null }[]) {
    if (pedidoEntregue(p.pecas ?? [])) continue;
    const atual = prazoPorCliente.get(p.cliente_id);
    if (!atual) prazoPorCliente.set(p.cliente_id, { prazo: p.prazo, pedidos: 1 });
    else prazoPorCliente.set(p.cliente_id, { prazo: p.prazo < atual.prazo ? p.prazo : atual.prazo, pedidos: atual.pedidos + 1 });
  }

  // A mesma conta da aba Clientes, para o card não discordar dela. Cliente em
  // teste ou arquivado não é cobrado.
  const selosDeCobranca = new Map<string, SeloCard[]>();
  if (socio) {
    const linhas = montarLinhas({
      clientes: clientes.filter((c) => c.ativo && !c.em_teste),
      pacotes: pacotes.filter((p) => p.tipo === "tempo" && p.status !== "cancelado"),
      pagamentos: (abertos ?? []) as Pagamento[],
      logos: new Map(),
      hoje,
    });
    for (const l of linhas) {
      const selos: SeloCard[] = [];
      const plano = situacaoDoPlano(l.dias, JANELA_PADRAO);
      if (plano === "sem_plano") selos.push({ rotulo: "Sem plano", tom: "badge-warning" });
      if (plano === "vencido") selos.push({ rotulo: "Plano vencido", tom: "badge-danger" });
      if (plano === "vencendo" && l.dias !== null) selos.push({ rotulo: prazoDoPlano(l.dias), tom: "badge-warning" });
      if (l.pagamento === "pendente") selos.push({ rotulo: "Pagamento pendente", tom: "badge-warning" });
      if (selos.length > 0) selosDeCobranca.set(l.clienteId, selos);
    }
  }

  const cards: ClienteCard[] = clientes.map((c) => {
    const ultimo = ultimos.get(c.id) ?? null;
    const prazo = prazoPorCliente.get(c.id);
    return {
      id: c.id,
      nome: c.nome,
      nicho: c.nicho,
      logo: logoPorCliente.get(c.id) ?? null,
      situacao: situacaoDoCliente(c, ultimo, hoje),
      diasSemPedido: diasDesde(ultimo, hoje),
      saldo: imagensDisponiveis(pacotesPorCliente.get(c.id) ?? [], hoje),
      aprovadasNoMes: aprovadasPorCliente.get(c.id) ?? 0,
      paraAprovar: prontasPorCliente.get(c.id) ?? 0,
      temPedidoEmAndamento: emAndamento.has(c.id),
      cobranca: selosDeCobranca.get(c.id) ?? [],
      prazo: prazo ? { ...situacaoDoPrazo(prazo.prazo, hoje), pedidos: prazo.pedidos } : null,
    };
  });

  return (
    <main className="pagina flex flex-col gap-6">
      {/* A chave remonta a lista quando um link abre outro filtro pelo endereço. */}
      <ListaProducao key={filtro} clientes={cards} filtroInicial={filtro} podeCadastrar={socio} />
    </main>
  );
}
