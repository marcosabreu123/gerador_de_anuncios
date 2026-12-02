import Link from "next/link";
import { CalendarClock, ChevronLeft, ChevronRight } from "lucide-react";
import { nomeDoMes, type MesEscolhido } from "@/lib/datas";

// Troca de mês pelo endereço (?mes=AAAA-MM): no Painel, no Financeiro e na aba
// Custo do cliente.

interface Props {
  base: string;
  mes: MesEscolhido;
  // A aba que precisa continuar aberta, como "custo". Com ela, trocar de mês não
  // rola a página para o topo, porque as setas ficam no meio da página.
  ancora?: string;
}

function enderecoDoMes(base: string, chave: string, ancora?: string): string {
  return `${base}?mes=${chave}${ancora ? `#${ancora}` : ""}`;
}

// Setas com o mês no meio. Para a frente, só até o mês de hoje.
export default function NavegacaoDoMes({ base, mes, ancora }: Props) {
  return (
    <nav aria-label="Mês" className="flex items-center gap-1">
      <Link
        href={enderecoDoMes(base, mes.anterior, ancora)}
        scroll={!ancora}
        className="btn btn-ghost btn-icone"
        aria-label="Mês anterior"
      >
        <ChevronLeft size={16} aria-hidden="true" />
      </Link>
      <span className="text-sm font-medium min-w-[9.5rem] text-center first-letter:uppercase inline-block">
        {mes.rotulo}
      </span>
      {mes.seguinte ? (
        <Link
          href={enderecoDoMes(base, mes.seguinte, ancora)}
          scroll={!ancora}
          className="btn btn-ghost btn-icone"
          aria-label="Mês seguinte"
        >
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      ) : (
        <span className="btn btn-ghost btn-icone opacity-35 pointer-events-none" aria-hidden="true">
          <ChevronRight size={16} />
        </span>
      )}
    </nav>
  );
}

// O mês que acabou de virar abre zerado. Sem o aviso, parecia que o custo tinha
// sumido e ninguém lembrava que dava para voltar um mês.
export function AvisoMesVazio({ base, mes, ancora }: Props) {
  return (
    <div className="card px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <p className="flex items-center gap-2.5 text-sm">
        <CalendarClock size={16} className="text-[var(--muted)] shrink-0" aria-hidden="true" />
        Nenhuma arte gerada em {nomeDoMes(mes.chave, false)} ainda, por isso o custo está zerado.
      </p>
      <Link
        href={enderecoDoMes(base, mes.anterior, ancora)}
        scroll={!ancora}
        className="btn btn-outline btn-sm shrink-0 self-start sm:self-auto"
      >
        Ver {nomeDoMes(mes.anterior, false)}
      </Link>
    </div>
  );
}
