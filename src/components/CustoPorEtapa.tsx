import { CATEGORIAS_CUSTO, totalDosCustos, type CustoPorCategoria } from "@/lib/agencia/custo-por-etapa";
import { formatarBRL } from "@/lib/agencia/types";

// Para onde foi o custo de IA: uma linha por parte, com o valor, a fatia do total e
// uma barra. Uma cor só, porque cada linha já diz o nome: a barra só compara o
// tamanho das partes. Fica num card (a trilha da barra some num fundo cinza).
export default function CustoPorEtapa({
  custos,
  soComValor = false,
  emColunas = false,
}: {
  custos: CustoPorCategoria;
  // Esconde as partes zeradas: o pedido não tem conversa de cadastro, por exemplo.
  soComValor?: boolean;
  // Num card largo, as partes vão lado a lado: a arte e o retrabalho dela numa
  // linha, o preparo na outra.
  emColunas?: boolean;
}) {
  const total = totalDosCustos(custos);
  const linhas = CATEGORIAS_CUSTO.filter((c) => !soComValor || custos[c.id] > 0);

  return (
    <div className="flex flex-col gap-3">
      <ul className={emColunas ? "grid sm:grid-cols-2 xl:grid-cols-3 gap-x-8 gap-y-3" : "flex flex-col gap-2.5"}>
        {linhas.map((c) => (
          <Linha key={c.id} rotulo={c.rotulo} ajuda={c.ajuda} valor={custos[c.id]} total={total} />
        ))}
      </ul>
      <details>
        <summary className="text-xs text-[var(--muted)] cursor-pointer hover:text-[var(--foreground)] w-fit">
          O que entra em cada parte
        </summary>
        <dl className={`mt-2 text-xs ${emColunas ? "grid sm:grid-cols-2 xl:grid-cols-3 gap-x-8 gap-y-1.5" : "flex flex-col gap-1.5"}`}>
          {linhas.map((c) => (
            <div key={c.id}>
              <dt className="font-medium">{c.rotulo}</dt>
              <dd className="text-[var(--muted)]">{c.ajuda}</dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}

function Linha({
  rotulo,
  ajuda,
  valor,
  total,
}: {
  rotulo: string;
  ajuda: string;
  valor: number;
  total: number;
}) {
  const parte = total > 0 ? valor / total : 0;
  return (
    <li className="flex flex-col gap-1" title={ajuda}>
      <div className="flex items-baseline justify-between gap-3 text-[13px]">
        <span className={valor > 0 ? "" : "text-[var(--muted)]"}>{rotulo}</span>
        <span className="tabular-nums shrink-0">
          {valor > 0 ? (
            <>
              <span className="font-medium">{formatarBRL(valor)}</span>
              <span className="text-[var(--muted)]"> · {porcentagem(parte)}</span>
            </>
          ) : (
            <span className="text-[var(--muted)]">—</span>
          )}
        </span>
      </div>
      <span className="block h-1.5 rounded-full bg-[var(--surface-muted)] overflow-hidden" aria-hidden="true">
        {/* A fatia pequena ainda aparece: 3px é o mínimo de uma parte que existe. */}
        <span
          className="block h-full rounded-full bg-[var(--accent)]"
          style={{ width: valor > 0 ? `max(${(parte * 100).toFixed(2)}%, 3px)` : 0 }}
        />
      </span>
    </li>
  );
}

function porcentagem(parte: number): string {
  if (parte > 0 && parte < 0.01) return "<1%";
  return `${Math.round(parte * 100)}%`;
}
