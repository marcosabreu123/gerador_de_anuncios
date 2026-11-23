"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { definirPrazo } from "@/app/(app)/clientes/actions";
import { hojeSP, somarDias } from "@/lib/datas";
import { diaCurto, situacaoDoPrazo } from "@/lib/agencia/prazos";

// O prazo de entrega na tela do pedido: o selo diz se está em dia, e "Mudar" troca o
// dia ou tira o prazo. Cada escolha salva na hora.
export default function PrazoDoPedido({
  pedidoId,
  prazo,
  entregue,
}: {
  pedidoId: string;
  prazo: string | null;
  // Arte aprovada: o prazo foi cumprido, ou ao menos fechado.
  entregue: boolean;
}) {
  const [editando, setEditando] = useState(false);
  const [outroDia, setOutroDia] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, iniciar] = useTransition();
  const diaRef = useRef<HTMLInputElement>(null);

  const hoje = hojeSP();
  const amanha = somarDias(hoje, 1);
  const situacao = prazo ? situacaoDoPrazo(prazo, hoje) : null;

  // "Outro dia" abre o calendário do navegador na hora.
  useEffect(() => {
    if (!outroDia) return;
    const campo = diaRef.current;
    campo?.focus();
    try {
      campo?.showPicker?.();
    } catch {
      // Sem o calendário, o campo focado já serve.
    }
  }, [outroDia]);

  function salvar(novo: string | null) {
    setErro(null);
    const form = new FormData();
    form.set("pedido_id", pedidoId);
    if (novo) form.set("prazo", novo);
    iniciar(async () => {
      const r = await definirPrazo(form);
      if (r.erro) {
        setErro(r.erro);
        return;
      }
      setEditando(false);
      setOutroDia(false);
    });
  }

  return (
    <section className="card p-5 flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold tracking-[-0.01em]">Prazo de entrega</h2>
        <button
          type="button"
          onClick={() => {
            setEditando(!editando);
            setOutroDia(false);
            setErro(null);
          }}
          aria-expanded={editando}
          className="btn btn-ghost btn-sm"
        >
          {editando ? "Fechar" : prazo ? "Mudar" : "Definir"}
        </button>
      </div>

      {prazo && situacao ? (
        <div className="flex flex-wrap items-center gap-2">
          {entregue ? (
            <span className="badge badge-success">Entregue</span>
          ) : (
            <span className={`badge ${situacao.tom}`}>{situacao.rotulo}</span>
          )}
          {/* O selo de dia distante já mostra a data. */}
          {(entregue || situacao.urgencia === "atrasado" || situacao.dias <= 1) && (
            <span className="text-[13px] text-[var(--muted)]">
              {entregue ? "Prazo era " : ""}
              {diaCurto(prazo, hoje)}
            </span>
          )}
        </div>
      ) : (
        <p className="text-[13px] text-[var(--muted)]">Sem prazo. Com um dia marcado, a Produção avisa quando ele chega.</p>
      )}

      {editando && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Novo prazo">
            <Opcao ativo={!prazo && !outroDia} onClick={() => salvar(null)} disabled={salvando}>
              Sem prazo
            </Opcao>
            <Opcao ativo={prazo === hoje && !outroDia} onClick={() => salvar(hoje)} disabled={salvando}>
              Hoje
            </Opcao>
            <Opcao ativo={prazo === amanha && !outroDia} onClick={() => salvar(amanha)} disabled={salvando}>
              Amanhã
            </Opcao>
            <Opcao ativo={outroDia} onClick={() => setOutroDia(true)} disabled={salvando}>
              Outro dia
            </Opcao>
          </div>
          {outroDia && (
            <input
              ref={diaRef}
              type="date"
              min={hoje}
              defaultValue={prazo && prazo >= hoje ? prazo : ""}
              onChange={(e) => {
                // Digitando o ano, o Chrome avisa a cada número ("0002-11-28"): só
                // salva quando a data já é de hoje em diante.
                if (e.target.value && e.target.value >= hoje) salvar(e.target.value);
              }}
              aria-label="Dia da entrega"
              className="input"
              disabled={salvando}
            />
          )}
          {salvando && (
            <p className="flex items-center gap-2 text-[13px] text-[var(--muted)]">
              <span className="spinner" aria-hidden="true" />
              Salvando…
            </p>
          )}
        </div>
      )}

      {erro && <p className="text-[13px] text-[var(--danger)]">{erro}</p>}
    </section>
  );
}

function Opcao({
  ativo,
  onClick,
  disabled,
  children,
}: {
  ativo: boolean;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={ativo}
      className={ativo ? "chip chip-selected" : "chip"}
    >
      {children}
    </button>
  );
}
