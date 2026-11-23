-- ============================================================================
-- PRAZOS, CARROSSEL E CUSTO POR ETAPA
-- ============================================================================
-- ADITIVO: só acrescenta colunas e preenche a etapa das gerações que já existem.
-- Nada é apagado, e o app que está no ar continua funcionando com o banco já
-- alterado. O deploy que usa estas colunas só pode ir ao ar depois deste SQL:
-- sem a coluna etapa, o registro de custo falharia em silêncio.
--
-- pedidos.prazo       dia em que o cliente precisa da arte. Nulo é sem prazo.
--                     O pedido está entregue quando a arte é aprovada: uma das
--                     variações, ou todas as lâminas no carrossel.
-- pedidos.carrossel   as peças do pedido são as lâminas de um carrossel, em ordem.
--
-- geracoes.etapa      para onde foi o custo de cada chamada de API:
--   cadastro   conversa do cadastro com IA, inclusive o áudio dela
--   audio      transcrição do áudio do pedido
--   briefing   "Melhorar minha ideia" e o roteiro do carrossel
--   leitura    leitura das artes de referência do cliente
--   criacao    primeira arte de cada peça: direção de arte e imagem
--   refacao    tudo o que veio depois da primeira arte da peça: ajustes,
--              regerações e nova tentativa de uma arte que já existia
-- A chamada que falhou guarda a etapa em que estava; o app soma as falhas à parte.
--
-- Rode no SQL Editor do Supabase. Idempotente.
-- ============================================================================

alter table public.pedidos add column if not exists prazo date;
alter table public.pedidos add column if not exists carrossel boolean not null default false;
create index if not exists idx_pedidos_prazo on public.pedidos (prazo) where prazo is not null;

alter table public.geracoes add column if not exists etapa text;

-- Etapa das gerações antigas, pelo que cada linha já diz:
--   * a conversa do cadastro é marcada com a sessão em usage_raw;
--   * sem peça, o áudio é transcrição do pedido e o texto é o "Melhorar minha ideia".
--     A leitura das referências não tinha marca e, nas linhas antigas, fica no
--     briefing: as duas vinham da mesma tela, antes de o pedido existir;
--   * com peça, é refação quando a peça já tinha uma imagem pronta antes daquela
--     chamada, e criação quando ainda não tinha.
update public.geracoes g
set etapa = case
  when g.usage_raw ? 'cadastro' then 'cadastro'
  when g.peca_id is null and g.tipo = 'transcricao' then 'audio'
  when g.peca_id is null then 'briefing'
  when exists (
    select 1
    from public.geracoes anterior
    where anterior.peca_id = g.peca_id
      and anterior.tipo = 'imagem'
      and anterior.sucesso
      and anterior.created_at < g.created_at
  ) then 'refacao'
  else 'criacao'
end
where g.etapa is null;

create index if not exists idx_geracoes_pedido on public.geracoes (pedido_id);
