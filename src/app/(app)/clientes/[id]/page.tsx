import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertTriangle, Check, ChevronRight, ImagePlus, Plus, X } from "lucide-react";
import { ehSocio, requireOperador } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import Abas, { type Aba } from "@/components/Abas";
import BotaoEnviar from "@/components/BotaoEnviar";
import type { RenovacaoPlano } from "@/components/CamposPlano";
import CustoPorEtapa from "@/components/CustoPorEtapa";
import NavegacaoDoMes, { AvisoMesVazio } from "@/components/NavegacaoDoMes";
import PlanoDoCliente from "@/components/PlanoDoCliente";
import UploadMaterial from "@/components/UploadMaterial";
import { Avatar, CabecalhoPagina, EstadoVazio, SeloStatus, TituloCard } from "@/components/ui";
import { diasEntre, formatarDia, mesDoEndereco } from "@/lib/datas";
import {
  JANELA_PADRAO,
  SELO_SITUACAO,
  prazoDoPlano,
  precosSugeridos,
  situacaoDoPlano,
} from "@/lib/agencia/cobrancas";
import { custoDoCliente, type CustoDoPeriodo } from "@/lib/agencia/custo-do-cliente";
import { saldoDoCliente } from "@/lib/agencia/pacotes";
import { pedidoEntregue, situacaoDoPrazo } from "@/lib/agencia/prazos";
import { periodoDoMes } from "@/lib/agencia/relatorio";
import { situacaoDoCliente, textoDoUltimoPedido, diasDesde } from "@/lib/agencia/situacao-cliente";
import {
  alternarArquivoCliente,
  alternarTesteCliente,
  atualizarCliente,
  removerReferencia,
  salvarBrandKit,
} from "../actions";
import {
  TIPOS_REFERENCIA,
  formatarBRL,
  type BrandKit,
  type Cliente,
  type Pacote,
  type Pagamento,
  type Peca,
  type Pedido,
  type Referencia,
  type TipoReferencia,
} from "@/lib/agencia/types";

export default async function ClientePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ renovar?: string; mes?: string }>;
}) {
  const { id } = await params;
  const { renovar, mes: mesPedido } = await searchParams;
  const { perfil } = await requireOperador();
  const supabase = await createClient();

  const { data: clienteRaw } = await supabase.from("clientes").select("*").eq("id", id).maybeSingle();
  if (!clienteRaw) notFound();
  const cliente = clienteRaw as Cliente;
  // Colaborador produz, mas não vê nem mexe em dinheiro: plano, valor e
  // pagamento são gestão. Os créditos ele vê, porque é informação operacional —
  // precisa saber se pode gerar.
  const gestao = ehSocio(perfil);

  const [
    { data: brandKitRaw },
    { data: referenciasRaw },
    { data: pagamentosRaw },
    { data: precosRaw },
    { data: pedidosRaw },
    { data: artesRaw },
    saldo,
  ] = await Promise.all([
    supabase.from("brand_kits").select("*").eq("cliente_id", id).maybeSingle(),
    supabase.from("referencias").select("*").eq("cliente_id", id).order("created_at", { ascending: false }),
    gestao
      ? supabase.from("pagamentos").select("*").eq("cliente_id", id).order("created_at", { ascending: false })
      : { data: [] },
    // Últimos planos da agência: dão o preço sugerido quando o cliente nunca teve
    // um plano daquela duração.
    gestao
      ? supabase
          .from("pacotes")
          .select("tipo, meses, valor_centavos, status")
          .order("created_at", { ascending: false })
          .limit(200)
      : { data: [] },
    // Com as peças, para saber se o pedido com prazo já foi entregue.
    supabase
      .from("pedidos")
      .select("*, pecas(status, carrossel:briefing->carrossel)")
      .eq("cliente_id", id)
      .order("created_at", { ascending: false })
      .limit(10),
    // Galeria do cliente: tudo que já foi entregue a ele. Antes isso só
    // existia dentro de cada pedido, então para ver o histórico de uma
    // empresa era preciso abrir pedido por pedido.
    supabase
      .from("pecas")
      .select("id, pedido_id, titulo, imagem_url, status, created_at")
      .eq("cliente_id", id)
      .not("imagem_url", "is", null)
      .order("created_at", { ascending: false })
      .limit(18),
    saldoDoCliente(id),
  ]);
  // Custo é dado de gestão: o colaborador nem consulta. O mês da aba Custo vem do
  // endereço (?mes=2026-11#custo); sem ele, o mês de hoje.
  const mesCusto = mesDoEndereco(mesPedido);
  const custo = gestao ? await custoDoCliente(supabase, id, periodoDoMes(mesCusto.chave)) : null;

  const brandKit = (brandKitRaw as BrandKit) ?? null;
  const referencias = (referenciasRaw ?? []) as Referencia[];
  const pagamentos = (pagamentosRaw ?? []) as Pagamento[];
  const artes = (artesRaw ?? []) as Pick<Peca, "id" | "pedido_id" | "titulo" | "imagem_url" | "status" | "created_at">[];
  const pedidos = (pedidosRaw ?? []) as (Pedido & { pecas: { status: string; carrossel: unknown }[] | null })[];
  const logo = referencias.find((r) => r.tipo === "logo")?.url;
  const leitura = brandKit?.direcao_arte ?? null;

  const { plano, hoje } = saldo;
  const diasDoPlano = plano?.validade ? diasEntre(hoje, plano.validade) : null;
  const situacao = situacaoDoPlano(diasDoPlano, JANELA_PADRAO);
  const semSaldoPorVencimento = saldo.disponivel === 0 && Boolean(saldo.planoVencidoEm);
  // "Renovar" repete um plano deste cliente; id de outro cliente é ignorado.
  const planoRenovado = renovar ? saldo.pacotes.find((p) => p.id === renovar && p.tipo === "tempo") : undefined;
  const renovacao: RenovacaoPlano | null = planoRenovado
    ? {
        id: planoRenovado.id,
        nome: planoRenovado.nome,
        meses: planoRenovado.meses ?? 1,
        qtdImagens: planoRenovado.qtd_imagens,
        valorCentavos: planoRenovado.valor_centavos,
      }
    : null;
  const precos = precosSugeridos(saldo.pacotes, (precosRaw ?? []) as Pacote[]);
  const linkRenovar = plano && `/clientes/${id}?renovar=${plano.id}#plano`;
  // Sair do teste é começar a pagar: só com plano em dia.
  const planoEmDia = Boolean(plano?.validade && plano.validade >= hoje);

  // Os pedidos vêm do mais novo: o primeiro é o último pedido do cliente.
  const ultimoPedido = pedidos[0]?.created_at ?? null;
  const situacaoCliente = situacaoDoCliente(cliente, ultimoPedido, hoje);

  // Cliente arquivado não recebe pedido novo: reative antes, para não produzir
  // no lugar errado por engano.
  const novoPedido = cliente.ativo && (
    <Link href={`/clientes/${id}/nova-geracao`} className="btn btn-primary">
      <Plus size={16} aria-hidden="true" />
      Novo pedido
    </Link>
  );

  const visaoGeral = (
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_380px] gap-4 items-start">
      {/* ---------------- Galeria ---------------- */}
      <section className="card p-5 flex flex-col gap-4">
        <TituloCard
          titulo="Artes deste cliente"
          acoes={artes.length > 0 && <span className="text-xs text-[var(--muted)]">{artes.length} mais recentes</span>}
        />
        {artes.length === 0 ? (
          <EstadoVazio
            icone={ImagePlus}
            titulo="Nenhuma arte ainda"
            descricao="As artes entregues para este cliente ficam guardadas aqui."
            acao={novoPedido}
          />
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
            {artes.map((arte) => (
              <Link
                key={arte.id}
                href={`/pedidos/${arte.pedido_id}`}
                className="relative block rounded-[10px] overflow-hidden bg-[var(--surface-muted)] group"
                title={arte.titulo ?? "Arte"}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={arte.imagem_url!}
                  alt={arte.titulo ?? "Arte"}
                  loading="lazy"
                  className="w-full aspect-[4/5] object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                />
                {/* Um selo de texto aqui cobriria o título da própria arte. */}
                {arte.status === "aprovada" && (
                  <span
                    title="Aprovada"
                    className="absolute top-1.5 right-1.5 flex items-center justify-center w-6 h-6 rounded-full bg-black/60 text-white"
                  >
                    <Check size={14} strokeWidth={3} aria-hidden="true" />
                    <span className="sr-only">Aprovada</span>
                  </span>
                )}
              </Link>
            ))}
          </div>
        )}
      </section>

      {/* ---------------- Pedidos ---------------- */}
      <section className="card p-5 flex flex-col gap-3">
        <TituloCard titulo="Pedidos recentes" />
        {pedidos.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">Nenhum pedido ainda.</p>
        ) : (
          <ul className="flex flex-col -mx-2">
            {pedidos.map((pedido) => (
              <li key={pedido.id}>
                <Link
                  href={`/pedidos/${pedido.id}`}
                  className="flex items-center justify-between gap-3 rounded-lg px-2 py-2 hover:bg-[var(--surface-muted)] transition-colors"
                >
                  <span className="text-sm truncate">{pedido.titulo ?? "Pedido"}</span>
                  <span className="flex items-center gap-1 shrink-0">
                    <SeloPrazo pedido={pedido} hoje={hoje} />
                    <SeloStatus status={pedido.status} />
                    <ChevronRight size={14} className="text-[var(--muted)]" aria-hidden="true" />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );

  const identidade = (
    <form action={salvarBrandKit} className="flex flex-col gap-4">
      <input type="hidden" name="cliente_id" value={id} />
      <p className="text-sm text-[var(--muted)]">
        Cores e regras a IA cumpre à risca. Tipografia, tom e estilo são um norte: escreva pouco, ou deixe em branco
        que ela tira isso das referências.
      </p>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <section className="card p-5 flex flex-col gap-3">
          <TituloCard titulo="Marca" />
          <Campo rotulo="Cores primárias">
            <input name="cores_primarias" defaultValue={brandKit?.cores_primarias ?? ""} className="input" placeholder="Ex: vermelho #D32F2F e amarelo #FBC02D" />
          </Campo>
          <Campo rotulo="Cores secundárias">
            <input name="cores_secundarias" defaultValue={brandKit?.cores_secundarias ?? ""} className="input" />
          </Campo>
          <Campo rotulo="Tipografia">
            <input name="tipografia" defaultValue={brandKit?.tipografia ?? ""} className="input" placeholder="A forma da letra: geométrica, condensada, serifada, slab..." />
          </Campo>
          <Campo rotulo="Tom de voz">
            <input name="tom_de_voz" defaultValue={brandKit?.tom_de_voz ?? ""} className="input" placeholder="Ex: descontraído e direto" />
          </Campo>
        </section>

        <section className="card p-5 flex flex-col gap-3">
          <TituloCard titulo="Direção das artes" />
          <Campo rotulo="Estilo visual">
            <textarea name="estilo_visual" defaultValue={brandKit?.estilo_visual ?? ""} className="input min-h-[76px] resize-y" placeholder="Em poucas palavras: vibrante, minimalista, sofisticado..." />
          </Campo>
          <Campo rotulo="Regras obrigatórias (uma por linha)">
            <textarea
              name="regras_obrigatorias"
              defaultValue={(brandKit?.regras_obrigatorias ?? []).join("\n")}
              className="input min-h-[76px] resize-y"
              placeholder={"sempre mostrar o WhatsApp\nsempre usar a logo"}
            />
          </Campo>
          <Campo rotulo="Regras proibidas (uma por linha)">
            <textarea
              name="regras_proibidas"
              defaultValue={(brandKit?.regras_proibidas ?? []).join("\n")}
              className="input min-h-[76px] resize-y"
              placeholder={"nunca usar fundo roxo\nnunca mostrar concorrente"}
            />
          </Campo>
        </section>

        <section className="card p-5 flex flex-col gap-3">
          <TituloCard titulo="Contato nas artes" />
          <Campo rotulo="WhatsApp">
            <input name="whatsapp" defaultValue={brandKit?.whatsapp ?? ""} className="input" />
          </Campo>
          <Campo rotulo="Endereço">
            <input name="endereco" defaultValue={brandKit?.endereco ?? ""} className="input" />
          </Campo>
          <Campo rotulo="Horário">
            <input name="horario_funcionamento" defaultValue={brandKit?.horario_funcionamento ?? ""} className="input" />
          </Campo>
          <Campo rotulo="Instagram">
            <input name="instagram" defaultValue={brandKit?.instagram ?? ""} className="input" />
          </Campo>
        </section>
      </div>

      <BotaoEnviar className="btn btn-primary self-start">Salvar identidade</BotaoEnviar>
    </form>
  );

  const materiais = (
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_380px] gap-4 items-start">
      <section className="card p-5 flex flex-col gap-4">
        <TituloCard
          titulo="Materiais do cliente"
          descricao="Logo e fotos entram na geração. Artes aprovadas viram padrão e reduzem retrabalho nos próximos pedidos."
        />

        {referencias.length === 0 ? (
          <EstadoVazio
            icone={ImagePlus}
            titulo="Nenhum material ainda"
            descricao="Envie a logo e as fotos dos produtos para as artes saírem com a cara da empresa."
          />
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-3">
            {referencias.map((ref) => (
              <li key={ref.id} className="relative group flex flex-col gap-1.5 min-w-0">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={ref.url}
                  alt={ref.descricao ?? ref.tipo}
                  loading="lazy"
                  className="w-full aspect-square object-contain rounded-[10px] bg-[var(--surface-muted)]"
                />
                <span className="text-xs text-[var(--muted)] truncate">
                  {TIPOS_REFERENCIA[ref.tipo as TipoReferencia]?.label ?? ref.tipo}
                </span>
                {/* O nome é o que aciona a logo de parceiro: precisa estar à vista. */}
                {ref.tipo === "logo_parceiro" && ref.descricao && (
                  <span className="-mt-1 text-xs font-medium truncate" title={`Entra quando o pedido citar ${ref.descricao}`}>
                    {ref.descricao}
                  </span>
                )}
                <form action={removerReferencia} className="absolute top-1.5 right-1.5">
                  <input type="hidden" name="id" value={ref.id} />
                  <input type="hidden" name="cliente_id" value={id} />
                  <button
                    type="submit"
                    title="Remover"
                    className="flex items-center justify-center w-7 h-7 rounded-lg bg-black/60 text-white lg:opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
                  >
                    <X size={14} aria-hidden="true" />
                    <span className="sr-only">Remover</span>
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="flex flex-col gap-4">
        <section className="card p-5 flex flex-col gap-3">
          <TituloCard titulo="Enviar material" />
          <UploadMaterial clienteId={id} />
        </section>

        {leitura && (
          <section className="card p-5 flex flex-col gap-3">
            <TituloCard
              titulo="O que a IA entendeu das referências"
              descricao="Ela lê as imagens sozinha, e relê quando você abre um novo pedido depois de trocar alguma."
            />
            <dl className="flex flex-col gap-2.5">
              <Entendimento rotulo="O negócio" texto={leitura.negocio} />
              <Entendimento rotulo="O que a marca costuma dizer" texto={leitura.mensagens} />
              <Entendimento rotulo="Como a marca fala" texto={leitura.voz} />
              <Entendimento rotulo="Como a marca aparece" texto={leitura.visual} />
            </dl>
          </section>
        )}
      </div>
    </div>
  );

  const custoDoMesVazio =
    custo && mesCusto.seguinte === null && custo.mes.total === 0 && custo.mes.geradas === 0 && custo.mes.aprovadas === 0;

  const custoAba = custo && (
    <div className="flex flex-col gap-4">
      {custoDoMesVazio && <AvisoMesVazio base={`/clientes/${id}`} mes={mesCusto} ancora="custo" />}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">
        <ResumoDeCusto
          titulo={
            // A seta encosta na margem do card, alinhada com o valor de baixo.
            <div className="-ml-2.5">
              <NavegacaoDoMes base={`/clientes/${id}`} mes={mesCusto} ancora="custo" />
            </div>
          }
          periodo={custo.mes}
        />
        <ResumoDeCusto titulo="Desde o cadastro" periodo={custo.tudo} />
      </div>

      <section className="card p-5 flex flex-col gap-3">
        <TituloCard
          titulo="Custo por pedido"
          descricao="Os pedidos recentes, com o briefing, as variações, os ajustes e as falhas de cada um."
        />
        {pedidos.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">Nenhum pedido ainda.</p>
        ) : (
          <div className="overflow-x-auto -mx-2">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-[13px] text-[var(--muted)] text-left">
                  <th className="font-normal px-2 py-1.5">Pedido</th>
                  <th className="font-normal px-2 py-1.5 text-right">Aprovadas</th>
                  <th className="font-normal px-2 py-1.5 text-right">Custo</th>
                  <th className="font-normal px-2 py-1.5 text-right whitespace-nowrap">Por arte aprovada</th>
                </tr>
              </thead>
              <tbody>
                {pedidos.map((pedido) => {
                  const doPedido = custo.porPedido.get(pedido.id) ?? { custo: 0, aprovadas: 0 };
                  return (
                    <tr key={pedido.id} className="border-t border-[var(--border)]">
                      <td className="px-2 py-2 max-w-0 w-full">
                        <Link href={`/pedidos/${pedido.id}`} className="block truncate hover:underline">
                          {pedido.titulo ?? "Pedido"}
                        </Link>
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">{doPedido.aprovadas}</td>
                      <td className="px-2 py-2 text-right tabular-nums whitespace-nowrap">
                        {doPedido.custo > 0 ? formatarBRL(doPedido.custo) : "—"}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums whitespace-nowrap">
                        {doPedido.aprovadas > 0 ? formatarBRL(doPedido.custo / doPedido.aprovadas) : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {custo.semPedido > 0 && (
          <p className="text-xs text-[var(--muted)]">
            Mais {formatarBRL(custo.semPedido)} fora de pedido: a conversa do cadastro, a leitura das referências e os
            briefings que não viraram pedido. Entram no custo por arte aprovada do cliente.
          </p>
        )}
      </section>
    </div>
  );

  const financeiro = (
    <PlanoDoCliente clienteId={id} saldo={saldo} pagamentos={pagamentos} precos={precos} renovacao={renovacao} />
  );

  const dados = (
    <div className={`grid grid-cols-1 gap-4 items-start ${gestao ? "xl:grid-cols-[minmax(0,1fr)_380px]" : ""}`}>
      <form action={atualizarCliente} className="card p-5 flex flex-col gap-4">
        <input type="hidden" name="id" value={id} />
        <TituloCard titulo="Dados do cliente" />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Campo rotulo="Nome">
            <input name="nome" defaultValue={cliente.nome} className="input" />
          </Campo>
          <Campo rotulo="Nicho">
            <input name="nicho" defaultValue={cliente.nicho ?? ""} className="input" />
          </Campo>
          <Campo rotulo="Contato">
            <input name="contato_nome" defaultValue={cliente.contato_nome ?? ""} className="input" />
          </Campo>
          <Campo rotulo="Telefone">
            <input name="contato_telefone" defaultValue={cliente.contato_telefone ?? ""} className="input" />
          </Campo>
        </div>
        <Campo rotulo="Sobre a empresa">
          <textarea
            name="observacoes"
            defaultValue={cliente.observacoes ?? ""}
            className="input min-h-[76px] resize-y"
            placeholder="O que ela faz, para quem e como a pessoa compra. A IA lê isto antes de criar qualquer arte."
          />
        </Campo>
        <BotaoEnviar className="btn btn-outline self-start">Salvar dados</BotaoEnviar>
      </form>

      {gestao && (
        <div className="flex flex-col gap-4">
          {/* Teste é decisão comercial: quem a agência atende sem cobrar, para
              experimentar. Produz sem usar crédito e fica fora do dinheiro.
              Sair do teste é começar a pagar: sem plano em dia, o caminho é
              registrar o primeiro, que já tira o cliente do teste. */}
          {cliente.em_teste && !planoEmDia ? (
            <section className="card p-5 flex flex-col items-start gap-3">
              <TituloCard
                titulo="Cliente em teste"
                descricao="Não usa crédito e fica fora da receita e das cobranças. O custo dele aparece à parte no Painel. Quando ele começar a pagar, registre o primeiro plano: isso tira o cliente do teste."
              />
              <a href="#plano" className="btn btn-outline">
                Registrar plano
              </a>
            </section>
          ) : (
            <form action={alternarTesteCliente} className="card p-5 flex flex-col items-start gap-3">
              <input type="hidden" name="id" value={id} />
              <TituloCard
                titulo={cliente.em_teste ? "Cliente em teste" : "Atender em teste"}
                descricao={
                  cliente.em_teste
                    ? "Não usa crédito e fica fora da receita e das cobranças. Ele já tem plano em dia: dá para tirar do teste."
                    : "Para quem a agência atende sem cobrar. Ele produz sem usar crédito e sai da receita e das cobranças. O custo dele aparece à parte no Painel."
                }
              />
              <BotaoEnviar className="btn btn-outline">{cliente.em_teste ? "Tirar do teste" : "Marcar como teste"}</BotaoEnviar>
            </form>
          )}

          {/* Arquivar é decisão comercial (o cliente saiu), então fica com o
              sócio. Não apaga nada: o histórico continua valendo no relatório. */}
          <form action={alternarArquivoCliente} className="card p-5 flex flex-col items-start gap-3">
            <input type="hidden" name="id" value={id} />
            <TituloCard
              titulo={cliente.ativo ? "Arquivar cliente" : "Reativar cliente"}
              descricao={
                cliente.ativo
                  ? "Sai da Produção e da carteira. Pedidos, peças e planos continuam guardados."
                  : "Este cliente está arquivado. Reativar devolve ele à lista de ativos."
              }
            />
            <BotaoEnviar className="btn btn-outline">{cliente.ativo ? "Arquivar" : "Reativar"}</BotaoEnviar>
          </form>
        </div>
      )}
    </div>
  );

  const abas: Aba[] = [
    { id: "geral", rotulo: "Visão geral", conteudo: visaoGeral },
    { id: "identidade", rotulo: "Identidade visual", conteudo: identidade },
    { id: "materiais", rotulo: "Materiais", conteudo: materiais },
    ...(gestao ? [{ id: "plano", rotulo: "Plano e pagamentos", conteudo: financeiro }] : []),
    ...(custoAba ? [{ id: "custo", rotulo: "Custo", conteudo: custoAba }] : []),
    { id: "dados", rotulo: "Dados", conteudo: dados },
  ];

  return (
    <main className="pagina flex flex-col gap-6">
      <CabecalhoPagina
        voltar={{ href: "/producao", rotulo: "Produção" }}
        inicio={<Avatar nome={cliente.nome} src={logo} tamanho={52} />}
        titulo={cliente.nome}
        descricao={cliente.nicho ?? "Nicho não informado"}
        acoes={
          <>
            {situacaoCliente === "arquivado" && <span className="badge badge-warning">Arquivado</span>}
            {situacaoCliente === "em_teste" && (
              <span className="badge badge-accent" title="Não usa crédito e fica fora da receita e das cobranças">
                Em teste
              </span>
            )}
            {/* Todo cliente que paga precisa de plano. */}
            {gestao && cliente.ativo && !cliente.em_teste && !plano && (
              <a href="#plano" className="badge badge-warning" title="Registre o primeiro plano na aba Plano e pagamentos">
                Sem plano
              </a>
            )}
            {situacaoCliente === "inativo" && (
              <span className="badge badge-warning" title={textoDoUltimoPedido(diasDesde(ultimoPedido, hoje))}>
                Inativo
              </span>
            )}
            {/* Vencido sem saldo já tem o aviso logo abaixo. Cliente em teste não é cobrado. */}
            {cliente.ativo &&
              !cliente.em_teste &&
              plano &&
              (situacao === "vencendo" || (situacao === "vencido" && !semSaldoPorVencimento)) && (
                <span className={`badge ${SELO_SITUACAO[situacao].tom}`} title={plano.nome}>
                  Plano {prazoDoPlano(diasDoPlano!).toLowerCase()}
                </span>
              )}
            {/* Cliente em teste não usa crédito: o saldo dele não diz nada agora. */}
            {!saldo.emTeste && (
              <span
                className={`badge ${saldo.disponivel === 0 ? "badge-danger" : ""}`}
                title="Créditos disponíveis. Cada arte aprovada usa 1."
              >
                {saldo.disponivel === 0
                  ? "Sem crédito"
                  : `${saldo.disponivel} ${saldo.disponivel === 1 ? "crédito" : "créditos"}`}
              </span>
            )}
            {novoPedido}
          </>
        }
      />

      {saldo.disponivel === 0 && cliente.ativo && !saldo.emTeste && (
        <div className="card p-4 flex flex-wrap items-start gap-3">
          <AlertTriangle size={18} className="text-[var(--danger)] shrink-0 mt-0.5" aria-hidden="true" />
          <div className="flex-1 min-w-[220px]">
            <p className="font-medium text-sm">
              {semSaldoPorVencimento ? `Plano vencido em ${formatarDia(saldo.planoVencidoEm!)}` : "Cliente sem crédito"}
            </p>
            <p className="text-[13px] text-[var(--muted)] mt-0.5">
              {semSaldoPorVencimento
                ? gestao
                  ? "A geração fica bloqueada até renovar. Se a renovação já foi combinada, dá para gerar mesmo assim."
                  : "A geração fica bloqueada até um sócio renovar o plano."
                : gestao
                  ? "Registre um plano antes de produzir, ou gere mesmo assim se o pagamento já foi combinado."
                  : "Avise um sócio para registrar o plano. Sem crédito, a geração fica bloqueada."}
            </p>
          </div>
          {gestao && semSaldoPorVencimento && linkRenovar && (
            <Link href={linkRenovar} scroll={false} className="btn btn-outline btn-sm">
              Renovar plano
            </Link>
          )}
          {gestao && !plano && (
            <a href="#plano" className="btn btn-outline btn-sm">
              Registrar plano
            </a>
          )}
        </div>
      )}

      <Abas abas={abas} />
    </main>
  );
}

// O custo de um período: o total, quanto saiu por arte aprovada e para onde foi.
// O título tem a altura das setas de mês, para os valores dos dois cards ficarem
// na mesma linha.
function ResumoDeCusto({ titulo, periodo }: { titulo: React.ReactNode; periodo: CustoDoPeriodo }) {
  return (
    <section className="card p-5 flex flex-col gap-4">
      <div>
        <div className="min-h-9 flex items-center text-[13px] text-[var(--muted)]">{titulo}</div>
        <p className="text-2xl font-semibold tracking-tight mt-1 tabular-nums">{formatarBRL(periodo.total)}</p>
        <p className="text-xs text-[var(--muted)] mt-1.5">
          {periodo.aprovadas > 0
            ? `${formatarBRL(periodo.total / periodo.aprovadas)} por arte aprovada. ${periodo.aprovadas} ${
                periodo.aprovadas === 1 ? "aprovada" : "aprovadas"
              } de ${periodo.geradas} ${periodo.geradas === 1 ? "gerada" : "geradas"}.`
            : periodo.geradas > 0
              ? `${periodo.geradas} ${periodo.geradas === 1 ? "arte gerada" : "artes geradas"}, nenhuma aprovada ainda.`
              : "Nenhuma arte ainda."}
        </p>
      </div>
      {periodo.total > 0 ? (
        <CustoPorEtapa custos={periodo.custos} />
      ) : (
        <p className="text-sm text-[var(--muted)]">Nenhum custo de geração.</p>
      )}
    </section>
  );
}

// O prazo do pedido na lista: só enquanto ele não foi entregue.
function SeloPrazo({
  pedido,
  hoje,
}: {
  pedido: Pedido & { pecas: { status: string; carrossel: unknown }[] | null };
  hoje: string;
}) {
  // As peças já vêm com o carrossel tirado do briefing (ver a consulta acima).
  if (!pedido.prazo || pedidoEntregue(pedido.pecas ?? [])) return null;
  const situacao = situacaoDoPrazo(pedido.prazo, hoje);
  return <span className={`badge ${situacao.tom}`}>{situacao.rotulo}</span>;
}

function Campo({ rotulo, children }: { rotulo: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col">
      <span className="label">{rotulo}</span>
      {children}
    </label>
  );
}

function Entendimento({ rotulo, texto }: { rotulo: string; texto: string }) {
  if (!texto) return null;
  return (
    <div>
      <dt className="text-[13px] font-medium">{rotulo}</dt>
      <dd className="text-[13px] text-[var(--muted)] mt-0.5">{texto}</dd>
    </div>
  );
}
