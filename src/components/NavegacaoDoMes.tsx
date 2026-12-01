import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { MesEscolhido } from "@/lib/datas";

// Setas para trocar de mês pelo endereço (?mes=AAAA-MM), no Painel e no
// Financeiro. Para a frente, só até o mês de hoje.
export default function NavegacaoDoMes({ base, mes }: { base: string; mes: MesEscolhido }) {
  return (
    <nav aria-label="Mês" className="flex items-center gap-1">
      <Link href={`${base}?mes=${mes.anterior}`} className="btn btn-ghost btn-icone" aria-label="Mês anterior">
        <ChevronLeft size={16} aria-hidden="true" />
      </Link>
      <span className="text-sm font-medium min-w-[9.5rem] text-center first-letter:uppercase inline-block">
        {mes.rotulo}
      </span>
      {mes.seguinte ? (
        <Link href={`${base}?mes=${mes.seguinte}`} className="btn btn-ghost btn-icone" aria-label="Mês seguinte">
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
