"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ImagePlus, Mic, Minus, Sparkles, Square, WandSparkles } from "lucide-react";
import { lerRespostaJSON } from "@/lib/fetch-json";
import GerandoMensagem from "@/components/GerandoMensagem";
import { TituloCard } from "@/components/ui";
import { enviarImagemParaStorage } from "@/lib/upload-storage";
import { formatarDia, hojeSP, somarDias } from "@/lib/datas";
import type { DataProxima } from "@/lib/agencia/calendario";
import { MAX_LAMINAS, MIN_LAMINAS, dividirRoteiro, nomeDaLamina, quantasLaminas } from "@/lib/agencia/carrossel";
import { diaCurto } from "@/lib/agencia/prazos";
import { DEFINICAO_OBJETIVO, MAX_CARACTERES_CAMPO, OBJETIVOS, type ObjetivoArte } from "@/lib/agencia/objetivos";
import type { PedidoParaRepetir } from "@/lib/agencia/repetir-pedido";
import type { ModoImagemEnviada, Referencia } from "@/lib/agencia/types";
import type { EstiloComunicacao, Formato, IntensidadeVisual, TipoImagem } from "@/lib/types";

// Tela de produção. O operador escreve ou fala o pedido, ajusta os controles
// e manda gerar — sem etapa intermediária de aprovar plano.
//
// Os controles existem porque o agente não deve adivinhar o que é decisão do
// operador: quantidade, formato e intensidade são escolha de quem conhece o
// cliente. O que o agente faz é ler o perfil da empresa (identidade, nicho,
// regras, materiais) e traduzir o pedido em direção de arte.
//
// "Melhorar minha ideia" é opcional: a IA sugere um briefing, e ele só entra no
// pedido se o operador aprovar. Quem não quiser continua gerando direto.

// Abaixo disso quase sempre falta o que vender, para quem ou o que fazer.
const PALAVRAS_DE_IDEIA_CURTA = 12;

interface SugestaoDeBriefing {
  // Null quando a IA considerou que a ideia já está boa.
  briefing: string | null;
  faltou: string[];
  avisos: string[];
}

const QUANTIDADES = [1, 2, 3, 4] as const;
const LAMINAS = Array.from({ length: MAX_LAMINAS - MIN_LAMINAS + 1 }, (_, i) => MIN_LAMINAS + i);
// Cabe a capa, três lâminas de conteúdo e o fechamento sem apertar os textos.
const LAMINAS_PADRAO = 4;

// Lâminas de um roteiro que o carrossel aceita. Zero quando não há roteiro ou ele
// passa do limite.
function laminasValidas(texto: string): number {
  const n = quantasLaminas(texto);
  return n >= MIN_LAMINAS && n <= MAX_LAMINAS ? n : 0;
}

// Abre o calendário do navegador no campo de data. Onde ele não abre sozinho, o
// campo fica focado, à vista para digitar a data.
function abrirCalendario(campo: HTMLInputElement | null) {
  campo?.focus();
  try {
    campo?.showPicker?.();
  } catch {
    // Sem o calendário, o campo focado já serve.
  }
}

const FORMATOS: { valor: Formato; label: string; ajuda: string; proporcao: string }[] = [
  { valor: "story-9-16", label: "Story", ajuda: "9:16", proporcao: "9 / 16" },
  { valor: "feed-4-5", label: "Feed", ajuda: "4:5", proporcao: "4 / 5" },
  { valor: "quadrado-1-1", label: "Quadrado", ajuda: "1:1", proporcao: "1 / 1" },
];

const MODOS_DA_IMAGEM: { valor: ModoImagemEnviada; label: string; ajuda: string }[] = [
  { valor: "referencia", label: "Usar como referência", ajuda: "Seu pedido manda, e a imagem é só inspiração." },
  {
    valor: "melhoria_recompositiva",
    label: "Melhorar esta arte",
    ajuda: "Mesma campanha, composição melhor. O que você escrever vale mais que a arte.",
  },
  {
    valor: "nova_versao_criativa",
    label: "Criar nova versão",
    ajuda: "Mesmas informações, design novo. O que você escrever vale mais que a arte.",
  },
];

const ESTILOS: { valor: EstiloComunicacao; label: string }[] = [
  { valor: "ia_decide", label: "IA decide" },
  { valor: "premium", label: "Premium" },
  { valor: "moderno", label: "Moderno" },
  { valor: "clean", label: "Clean" },
  { valor: "vibrante", label: "Vibrante" },
  { valor: "minimalista", label: "Minimalista" },
];

const TIPOS_IMAGEM: { valor: TipoImagem; label: string; ajuda: string }[] = [
  { valor: "ia_decide", label: "IA decide", ajuda: "" },
  { valor: "foto", label: "Foto realista", ajuda: "Cena fotográfica, com luz e materiais de verdade." },
  { valor: "grafico", label: "Gráfico", ajuda: "Fundo de design, como um flyer feito no Canva." },
  { valor: "ilustracao", label: "Ilustração", ajuda: "Tudo desenhado, inclusive o produto e o fundo." },
];

const INTENSIDADES: { valor: IntensidadeVisual; label: string }[] = [
  { valor: "ia_decide", label: "IA decide" },
  { valor: "discreta", label: "Discreta" },
  { valor: "equilibrada", label: "Equilibrada" },
  { valor: "impactante", label: "Impactante" },
];

// Na arte de evento o visual vem do evento: a identidade e a referência de estilo do
// cliente não vão para a IA (ver gerar-peca.ts).
const FORA_DA_ARTE_DE_EVENTO = ["referencia_visual", "identidade"];

export default function NovaGeracaoForm({
  clienteId,
  saldoDisponivel,
  planoVencidoEm,
  emTeste = false,
  ehSocio,
  fotosProduto,
  materiais,
  datas,
  repetir,
}: {
  clienteId: string;
  saldoDisponivel: number;
  // Vencimento do plano quando é ele que zerou o saldo.
  planoVencidoEm?: string | null;
  // Cliente em teste gera sem crédito.
  emTeste?: boolean;
  ehSocio: boolean;
  fotosProduto: Referencia[];
  materiais: { tipo: string; label: string; tem: boolean }[];
  datas: DataProxima[];
  repetir?: PedidoParaRepetir | null;
}) {
  const router = useRouter();
  const [objetivo, setObjetivo] = useState<ObjetivoArte>(repetir?.objetivo ?? "livre");
  // Valores por campo. Ficam guardados ao trocar de objetivo: "Preço" é o mesmo
  // campo na promoção e no produto, e quem muda de ideia não perde o que digitou.
  const [campos, setCampos] = useState<Record<string, string>>(repetir?.campos ?? {});
  const [prompt, setPrompt] = useState(repetir?.prompt ?? "");
  // Carrossel: as peças são as lâminas de uma publicação só, e o texto é o roteiro
  // delas (ver carrossel.ts). Na arte única, a quantidade é de variações.
  const [carrossel, setCarrossel] = useState(repetir?.carrossel ?? false);
  const [quantidade, setQuantidade] = useState<number>(repetir && !repetir.carrossel ? repetir.quantidade : 1);
  const [laminas, setLaminas] = useState<number>(
    () => (repetir?.carrossel ? laminasValidas(repetir.prompt) : 0) || LAMINAS_PADRAO,
  );
  const [formato, setFormato] = useState<Formato>(repetir?.formato ?? "story-9-16");
  // Dia em que o cliente precisa da arte (AAAA-MM-DD). O pedido repetido não leva o
  // prazo do antigo: a data dele quase sempre já passou.
  const [prazo, setPrazo] = useState<string | null>(null);
  const [outroDia, setOutroDia] = useState(false);
  const diaRef = useRef<HTMLInputElement>(null);
  // Liga o custo do "Melhorar minha ideia" e do áudio ao pedido que este formulário
  // criar (ver rascunho.ts). Outro formulário, outro rascunho.
  const [rascunho] = useState(() => crypto.randomUUID());
  // Os campos que o roteiro aprovado levou. No carrossel eles entram nas lâminas pelo
  // roteiro: mudados depois, as lâminas sairiam com o valor antigo.
  const [camposDoRoteiro, setCamposDoRoteiro] = useState<string | null>(null);
  const [estilo, setEstilo] = useState<EstiloComunicacao>(repetir?.estilo ?? "ia_decide");
  const [intensidade, setIntensidade] = useState<IntensidadeVisual>(repetir?.intensidade ?? "ia_decide");
  const [tipoImagem, setTipoImagem] = useState<TipoImagem>(repetir?.tipoImagem ?? "ia_decide");
  const [arteDeEvento, setArteDeEvento] = useState(repetir?.arteDeEvento ?? false);
  const [gravando, setGravando] = useState(false);
  const [transcrevendo, setTranscrevendo] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [podeForcar, setPodeForcar] = useState(false);
  // Imagem enviada junto do pedido. O modo diz o que a geração faz com ela.
  const [arteBaseUrl, setArteBaseUrl] = useState<string | null>(repetir?.arteBaseUrl ?? null);
  const [modoTransformacao, setModoTransformacao] = useState<ModoImagemEnviada>(
    repetir?.modoTransformacao ?? "referencia",
  );
  const [subindoArte, setSubindoArte] = useState(false);
  // Com uma foto só ela já vem marcada. Com várias, a escolha é do operador: o
  // modelo trata o anexo como o produto da peça, e a foto errada estraga a arte.
  // Ao repetir, vale a escolha do pedido antigo, inclusive "Nenhuma", se a foto ainda existir.
  const [produtoRefId, setProdutoRefId] = useState<string | null>(() => {
    if (repetir) return fotosProduto.some((f) => f.id === repetir.produtoRefId) ? repetir.produtoRefId : null;
    return fotosProduto.length === 1 ? fotosProduto[0].id : null;
  });
  const [sugestao, setSugestao] = useState<SugestaoDeBriefing | null>(null);
  const [melhorando, setMelhorando] = useState(false);
  const [erroMelhoria, setErroMelhoria] = useState<string | null>(null);
  // O que o operador tinha escrito antes de aprovar: a aprovação pode ser desfeita.
  const [textoAntes, setTextoAntes] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const destinoAudioRef = useRef<"gerar" | "melhorar">("gerar");
  // O fim da gravação acontece fora do render em que ela começou. Sem a versão
  // mais recente do envio, um formato trocado durante a gravação se perderia.
  // O efeito que guarda as duas fica logo depois delas, antes do retorno antecipado.
  const enviarRef = useRef<typeof enviar>(null);
  const melhorarRef = useRef<typeof melhorar>(null);

  // Em tela baixa a sugestão nasce abaixo da dobra, com o aprovar fora de vista.
  // A margem de rolagem no card desconta o menu fixo do celular.
  const sugestaoRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (sugestao) sugestaoRef.current?.scrollIntoView({ block: "nearest" });
  }, [sugestao]);

  // "Outro dia" abre o calendário do navegador na hora.
  useEffect(() => {
    if (outroDia) abrirCalendario(diaRef.current);
  }, [outroDia]);

  async function iniciarGravacao() {
    setErro(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = () => {
        // Libera o microfone na hora — senão o indicador do navegador fica
        // aceso depois que o áudio já foi enviado.
        stream.getTracks().forEach((t) => t.stop());
        const audio = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
        if (destinoAudioRef.current === "melhorar") void melhorarRef.current?.(audio);
        else void enviarRef.current?.(audio);
      };
      recorder.start();
      recorderRef.current = recorder;
      setGravando(true);
    } catch {
      setErro("Não consegui acessar o microfone. Você pode digitar o pedido abaixo.");
    }
  }

  function pararGravacao(destino: "gerar" | "melhorar") {
    destinoAudioRef.current = destino;
    recorderRef.current?.stop();
    recorderRef.current = null;
    setGravando(false);
    if (destino === "gerar") setTranscrevendo(true);
    else setMelhorando(true);
  }

  // Só os campos do objetivo escolhido, e só os preenchidos.
  const camposDoObjetivo = DEFINICAO_OBJETIVO[objetivo].campos;
  const camposPreenchidos: Record<string, string> = Object.fromEntries(
    camposDoObjetivo.filter((c) => campos[c.id]?.trim()).map((c) => [c.id, campos[c.id]]),
  );
  const temCampos = Object.keys(camposPreenchidos).length > 0;

  // A sugestão foi feita sobre o pedido de antes: aprová-la agora apagaria a mudança.
  function descartarSugestao() {
    setSugestao(null);
    setErroMelhoria(null);
  }

  function trocarObjetivo(novo: ObjetivoArte) {
    setObjetivo(novo);
    descartarSugestao();
  }

  function preencherCampo(id: string, valor: string) {
    setCampos((atual) => ({ ...atual, [id]: valor }));
    descartarSugestao();
  }

  // A sugestão aberta foi escrita sabendo, ou não, que a arte é de evento.
  function mudarArteDeEvento(valor: boolean) {
    setArteDeEvento(valor);
    descartarSugestao();
  }

  // O carrossel muda o que o "Melhorar" devolve, então a sugestão aberta não serve
  // mais. A imagem enviada vira referência: melhorar ou recriar uma arte é coisa de
  // uma peça só. Story não é formato de carrossel, mas fica à mão para quem quiser
  // uma sequência de stories.
  function mudarPublicacao(valor: boolean) {
    if (valor === carrossel) return;
    setCarrossel(valor);
    descartarSugestao();
    if (!valor) return;
    if (formato === "story-9-16") setFormato("feed-4-5");
    setModoTransformacao("referencia");
    const n = laminasValidas(prompt);
    if (n) setLaminas(n);
  }

  function escreverPedido(texto: string) {
    setPrompt(texto);
    descartarSugestao();
    // Roteiro escrito à mão: a quantidade de lâminas acompanha o texto.
    const n = carrossel ? laminasValidas(texto) : 0;
    if (n) setLaminas(n);
  }

  async function melhorar(audio?: Blob) {
    setMelhorando(true);
    setErroMelhoria(null);
    try {
      let res: Response;
      if (audio) {
        const form = new FormData();
        form.append("clienteId", clienteId);
        form.append("ideia", prompt);
        form.append("audio", audio, "pedido.webm");
        form.append("objetivo", objetivo);
        form.append("campos", JSON.stringify(camposPreenchidos));
        form.append("rascunho", rascunho);
        if (arteBaseUrl) form.append("imagemUrl", arteBaseUrl);
        if (arteDeEvento) form.append("arteDeEvento", "true");
        if (carrossel) form.append("laminas", String(laminas));
        res = await fetch("/api/geracoes/melhorar-ideia", { method: "POST", body: form });
      } else {
        res = await fetch("/api/geracoes/melhorar-ideia", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            clienteId,
            ideia: prompt,
            objetivo,
            campos: camposPreenchidos,
            anterior: sugestao?.briefing,
            rascunho,
            ...(arteBaseUrl ? { imagemUrl: arteBaseUrl } : {}),
            ...(arteDeEvento ? { arteDeEvento: true } : {}),
            ...(carrossel ? { laminas } : {}),
          }),
        });
      }

      const json = await lerRespostaJSON<{
        error?: string;
        ideia?: string;
        briefing?: string | null;
        faltou?: string[];
        avisos?: string[];
      }>(res);

      // O áudio já virou texto: fica na caixa mesmo se a melhoria falhar.
      if (json.ideia) setPrompt(json.ideia);
      if (!res.ok) throw new Error(json.error ?? "Não consegui melhorar agora.");

      setSugestao({ briefing: json.briefing ?? null, faltou: json.faltou ?? [], avisos: json.avisos ?? [] });
    } catch (e) {
      setErroMelhoria(e instanceof Error ? e.message : "Não consegui melhorar agora.");
    } finally {
      setMelhorando(false);
    }
  }

  // A data entra como pedido de data, que o redator e o diretor já sabem tratar. Com
  // texto na caixa, ela vai junto em vez de apagar o que o operador escreveu. Com o
  // objetivo de data comemorativa, ela vai para o campo da data.
  function usarData(data: DataProxima) {
    if (objetivo === "data") {
      preencherCampo("data", data.nome);
      return;
    }
    const atual = prompt.trim();
    if (atual.toLowerCase().includes(data.nome.toLowerCase())) return;
    setPrompt(atual ? `${atual}\n\nOcasião: ${data.nome}.` : `${data.pedido}.`);
    setSugestao(null);
    setErroMelhoria(null);
  }

  function aprovarSugestao() {
    if (!sugestao?.briefing) return;
    // Numa segunda aprovação, "voltar" continua levando ao texto do operador.
    setTextoAntes((antes) => antes ?? prompt);
    setPrompt(sugestao.briefing);
    setSugestao(null);
    if (carrossel) {
      const n = laminasValidas(sugestao.briefing);
      if (n) setLaminas(n);
      setCamposDoRoteiro(JSON.stringify(camposPreenchidos));
    }
  }

  function desfazerAprovacao() {
    if (textoAntes === null) return;
    setPrompt(textoAntes);
    setTextoAntes(null);
    setCamposDoRoteiro(null);
  }

  async function enviar(audio?: Blob, forcarSemSaldo = false) {
    setEnviando(true);
    setErro(null);
    try {
      let res: Response;
      if (audio) {
        const form = new FormData();
        form.append("clienteId", clienteId);
        form.append("audio", audio, "pedido.webm");
        form.append("quantidade", String(quantidade));
        form.append("formato", formato);
        form.append("estilo", estilo);
        form.append("intensidade", intensidade);
        form.append("tipoImagem", tipoImagem);
        form.append("objetivo", objetivo);
        form.append("campos", JSON.stringify(camposPreenchidos));
        form.append("rascunho", rascunho);
        if (forcarSemSaldo) form.append("forcarSemSaldo", "true");
        if (arteDeEvento) form.append("arteDeEvento", "true");
        if (produtoRefId) form.append("produtoRefId", produtoRefId);
        if (prazo) form.append("prazo", prazo);
        if (carrossel) form.append("carrossel", "true");
        if (arteBaseUrl) {
          form.append("arteBaseUrl", arteBaseUrl);
          form.append("modoTransformacao", modoTransformacao);
        }
        res = await fetch("/api/geracoes/criar", { method: "POST", body: form });
      } else {
        res = await fetch("/api/geracoes/criar", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            clienteId,
            prompt,
            // No carrossel quem manda é o roteiro: a rota conta as lâminas dele.
            quantidade: carrossel ? laminas : quantidade,
            formato,
            estilo,
            intensidade,
            tipoImagem,
            objetivo,
            campos: camposPreenchidos,
            forcarSemSaldo,
            rascunho,
            ...(arteDeEvento ? { arteDeEvento: true } : {}),
            ...(produtoRefId ? { produtoRefId } : {}),
            ...(arteBaseUrl ? { arteBaseUrl, modoTransformacao } : {}),
            ...(prazo ? { prazo } : {}),
            ...(carrossel ? { carrossel: true } : {}),
          }),
        });
      }

      const json = await lerRespostaJSON<{
        error?: string;
        pedidoId?: string;
        saldoInsuficiente?: boolean;
        podeForcar?: boolean;
        transcricao?: string;
      }>(res);

      if (!res.ok || !json.pedidoId) {
        // O áudio já virou texto: volta para a caixa em vez de se perder.
        if (json.transcricao) setPrompt(json.transcricao);
        if (json.saldoInsuficiente) {
          setPodeForcar(Boolean(json.podeForcar));
          setErro(json.error ?? "O cliente está sem crédito.");
          return;
        }
        throw new Error(json.error ?? "Erro ao iniciar a geração.");
      }

      router.push(`/pedidos/${json.pedidoId}`);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro ao iniciar a geração.");
    } finally {
      setEnviando(false);
      setTranscrevendo(false);
    }
  }

  useEffect(() => {
    enviarRef.current = enviar;
    melhorarRef.current = melhorar;
  });

  if (transcrevendo || (enviando && !erro)) {
    return (
      <div className="card flex items-center justify-center px-6 py-24 text-sm">
        <GerandoMensagem
          mensagens={[
            "Ouvindo seu pedido…",
            "Lendo o perfil do cliente…",
            "Montando a direção de arte…",
            "Enviando para a fila…",
          ]}
        />
      </div>
    );
  }

  // Gerar não gasta crédito: cada arte aprovada usa 1. Sem nenhum, a arte não
  // teria como ser aprovada, então a geração espera um sócio. Cliente em teste
  // não usa crédito.
  const semCredito = !emTeste && saldoDisponivel < 1;
  const bloqueadoSemSaldo = semCredito && !ehSocio;
  const semIdentidade = !arteDeEvento && materiais.some((m) => m.tipo === "identidade" && !m.tem);
  const materiaisDaArte = materiais.map((m) => ({
    ...m,
    fora: arteDeEvento && m.tem && FORA_DA_ARTE_DE_EVENTO.includes(m.tipo),
  }));
  const proporcao = FORMATOS.find((f) => f.valor === formato)?.proporcao;
  const aprovacaoPendente = Boolean(sugestao?.briefing);
  const palavras = prompt.trim() ? prompt.trim().split(/\s+/).length : 0;
  // Melhorar ou recriar parte da arte enviada. Como referência, ela só ajuda o pedido.
  const trabalhaSobreArte = Boolean(arteBaseUrl) && modoTransformacao !== "referencia";
  // Sobre a arte a informação da campanha vem dela, que a melhoria não enxerga. Com
  // os campos preenchidos, o texto curto é só complemento.
  const ideiaCurta =
    !carrossel &&
    !trabalhaSobreArte &&
    !temCampos &&
    !sugestao &&
    textoAntes === null &&
    palavras > 0 &&
    palavras < PALAVRAS_DE_IDEIA_CURTA;
  const temPedido = Boolean(prompt.trim()) || temCampos;

  // No carrossel o texto precisa ser o roteiro, com uma parte para cada lâmina.
  // Enquanto não for, a ação principal monta o roteiro em vez de gerar.
  const laminasNoTexto = carrossel ? quantasLaminas(prompt) : 0;
  const roteiroPronto = carrossel && laminasNoTexto === laminas;
  const precisaRoteiro = carrossel && !roteiroPronto;
  const camposMudaram =
    roteiroPronto && camposDoRoteiro !== null && camposDoRoteiro !== JSON.stringify(camposPreenchidos);
  // Roteiro de carrossel numa arte única: os textos de todas as lâminas cairiam na mesma peça.
  const roteiroNaArteUnica = !carrossel && quantasLaminas(prompt) >= MIN_LAMINAS;
  // Cada lâmina aprovada usa 1 crédito, como qualquer arte.
  const faltaCreditoParaTodas = carrossel && !emTeste && saldoDisponivel > 0 && saldoDisponivel < laminas;
  const hoje = hojeSP();
  const amanha = somarDias(hoje, 1);
  const pecasNaPrevia = carrossel ? laminas : quantidade;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_360px] gap-4 items-start">
      <div className="flex flex-col gap-4 min-w-0">
        <section className="card p-5 flex flex-col gap-3">
          <TituloCard
            titulo="O que vamos criar?"
            descricao="Escolha o objetivo e escreva ou fale do seu jeito. O agente lê a identidade visual, o nicho e os materiais deste cliente antes de criar."
          />

          {repetir && (
            <p className="text-[13px] text-[var(--muted)]">
              Repetindo o pedido “{repetir.titulo}”, com os mesmos controles. Mude o que quiser antes de gerar.
            </p>
          )}

          <div role="group" aria-label="Objetivo da arte" className="flex flex-wrap gap-2">
            {OBJETIVOS.map((o) => (
              <Opcao key={o} ativo={objetivo === o} onClick={() => trocarObjetivo(o)}>
                {DEFINICAO_OBJETIVO[o].rotulo}
              </Opcao>
            ))}
          </div>

          {/* Opcionais: o que for preenchido entra na arte como está, e o que ficar em
              branco é decisão da IA. */}
          {camposDoObjetivo.length > 0 && (
            <div className="quadro p-4 flex flex-col gap-3">
              <p className="text-[13px] text-[var(--muted)]">
                O que você preencher entra na arte exatamente assim. Deixe em branco o que a IA pode decidir.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {camposDoObjetivo.map((c) => (
                  <label key={c.id} className={`flex flex-col min-w-0 ${c.multilinha ? "sm:col-span-2" : ""}`}>
                    <span className="label">{c.rotulo}</span>
                    {c.multilinha ? (
                      <textarea
                        value={campos[c.id] ?? ""}
                        onChange={(e) => preencherCampo(c.id, e.target.value)}
                        maxLength={MAX_CARACTERES_CAMPO}
                        rows={3}
                        className="input resize-y min-h-[84px]"
                        placeholder={c.exemplo}
                        disabled={gravando || melhorando}
                      />
                    ) : (
                      <input
                        value={campos[c.id] ?? ""}
                        onChange={(e) => preencherCampo(c.id, e.target.value)}
                        maxLength={MAX_CARACTERES_CAMPO}
                        className="input"
                        placeholder={c.exemplo}
                        disabled={gravando || melhorando}
                      />
                    )}
                  </label>
                ))}
              </div>
            </div>
          )}

          <label className="flex flex-col">
            {camposDoObjetivo.length > 0 && <span className="label">Mais detalhes (opcional)</span>}
            <textarea
              value={prompt}
              onChange={(e) => escreverPedido(e.target.value)}
              aria-label={camposDoObjetivo.length > 0 ? undefined : "Pedido"}
              className={`input max-h-[50vh] resize-y field-sizing-content ${
                camposDoObjetivo.length > 0 ? "min-h-[88px]" : "min-h-[132px]"
              }`}
              placeholder={
                carrossel
                  ? "Ex: 4 cuidados com o carro antes de viajar nas férias, fechando com a revisão de R$ 149,90. A IA divide em lâminas."
                  : camposDoObjetivo.length > 0
                    ? "Ex: clima da arte, público, o que destacar. A IA cria o resto."
                    : "Ex: promoção de hambúrguer artesanal no combo com fritas e refri por R$39,90, hoje só até as 22h"
              }
              disabled={gravando || melhorando}
            />
          </label>

          {carrossel && !sugestao && (
            <p className={`text-[13px] ${camposMudaram ? "text-[var(--danger)]" : "text-[var(--muted)]"}`}>
              {camposMudaram
                ? "Os campos mudaram depois do roteiro. Monte de novo para as lâminas levarem os textos novos."
                : roteiroPronto
                  ? `Roteiro com ${laminas} lâminas. A capa sai primeiro, e as outras seguem o visual dela.`
                  : laminasNoTexto > MAX_LAMINAS
                    ? `O roteiro tem ${laminasNoTexto} lâminas, e o carrossel vai até ${MAX_LAMINAS}. Monte de novo para caber.`
                    : laminasNoTexto > 0
                      ? `O roteiro tem ${laminasNoTexto} lâminas e você escolheu ${laminas}. Monte de novo ou escolha ${laminasNoTexto}.`
                      : "Escreva a ideia e monte o roteiro: a IA divide os textos entre as lâminas, e você confere antes de gerar."}
            </p>
          )}
          {roteiroNaArteUnica && (
            <p className="text-[13px] text-[var(--danger)]">
              Este texto é um roteiro de carrossel. Numa arte única, os textos de todas as lâminas entram na mesma peça.
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {gravando ? (
              <>
                {/* O carrossel não sai do áudio direto: o roteiro vem antes. */}
                {carrossel ? (
                  <button type="button" onClick={() => pararGravacao("melhorar")} className="btn btn-accent">
                    <Square size={14} aria-hidden="true" />
                    Parar e montar o roteiro
                  </button>
                ) : (
                  <>
                    <button type="button" onClick={() => pararGravacao("gerar")} className="btn btn-accent">
                      <Square size={14} aria-hidden="true" />
                      Parar e usar o áudio
                    </button>
                    {!trabalhaSobreArte && (
                      <button type="button" onClick={() => pararGravacao("melhorar")} className="btn btn-outline">
                        <WandSparkles size={16} aria-hidden="true" />
                        Parar e melhorar a ideia
                      </button>
                    )}
                  </>
                )}
                <span className="text-sm text-[var(--muted)]">Gravando…</span>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={iniciarGravacao}
                  disabled={bloqueadoSemSaldo || melhorando}
                  className="btn btn-outline"
                >
                  <Mic size={16} aria-hidden="true" />
                  Gravar áudio
                </button>
                {!trabalhaSobreArte && (
                  <button
                    type="button"
                    onClick={() => melhorar()}
                    disabled={!temPedido || melhorando || bloqueadoSemSaldo}
                    className={`btn btn-outline ${
                      ideiaCurta || (precisaRoteiro && temPedido) ? "border-[var(--accent)] text-[var(--accent)]" : ""
                    }`}
                  >
                    {melhorando ? (
                      <span className="spinner" aria-hidden="true" />
                    ) : (
                      <WandSparkles size={16} aria-hidden="true" />
                    )}
                    {carrossel
                      ? melhorando
                        ? "Montando o roteiro…"
                        : roteiroPronto
                          ? "Melhorar o roteiro"
                          : "Montar o roteiro"
                      : melhorando
                        ? "Melhorando…"
                        : "Melhorar minha ideia"}
                  </button>
                )}
                {ideiaCurta && !melhorando && (
                  <span className="text-[13px] text-[var(--muted)]">Ideia curta: a IA pode montar um briefing melhor.</span>
                )}
              </>
            )}
          </div>

          {datas.length > 0 && !gravando && !trabalhaSobreArte && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] text-[var(--muted)]">Datas que vêm aí</span>
              {datas.map((d) => (
                <button
                  key={d.nome}
                  type="button"
                  onClick={() => usarData(d)}
                  disabled={melhorando}
                  title={d.doRamo ? "Data do ramo deste cliente" : "Data do comércio"}
                  className="chip"
                >
                  {d.nome} <span className="opacity-60">{d.quando}</span>
                </button>
              ))}
            </div>
          )}

          {erroMelhoria && <p className="text-sm text-[var(--danger)]">{erroMelhoria}</p>}

          {textoAntes !== null && (
            <p className="text-[13px] text-[var(--muted)]">
              {carrossel && roteiroPronto ? "Roteiro aprovado." : "Briefing aprovado."}{" "}
              <button type="button" onClick={desfazerAprovacao} className="underline hover:text-[var(--foreground)]">
                Voltar ao meu texto
              </button>
            </p>
          )}

          {sugestao && (
            <div ref={sugestaoRef} className="quadro p-4 flex flex-col gap-3 scroll-mt-20 scroll-mb-24 lg:scroll-mb-4">
              {sugestao.briefing ? (
                <div className="flex flex-col gap-2">
                  <span className="label mb-0">{carrossel ? "Roteiro sugerido" : "Briefing sugerido"}</span>
                  <BriefingSugerido texto={sugestao.briefing} />
                </div>
              ) : (
                <p className="text-sm">Sua ideia já está boa. Pode gerar assim.</p>
              )}

              {sugestao.faltou.length > 0 && (
                <p className="text-[13px] text-[var(--muted)]">Para ficar mais forte, informe: {sugestao.faltou.join("; ")}.</p>
              )}
              {sugestao.avisos.map((aviso) => (
                <p key={aviso} className="text-[13px] text-[var(--danger)]">
                  Confira. {aviso}
                </p>
              ))}

              <div className="flex flex-wrap items-center gap-2">
                {sugestao.briefing && (
                  <>
                    <button type="button" onClick={aprovarSugestao} disabled={melhorando} className="btn btn-primary btn-sm">
                      <Check size={14} aria-hidden="true" />
                      {carrossel ? "Aprovar roteiro" : "Aprovar briefing"}
                    </button>
                    <button type="button" onClick={() => melhorar()} disabled={melhorando} className="btn btn-outline btn-sm">
                      Outra sugestão
                    </button>
                  </>
                )}
                <button type="button" onClick={() => setSugestao(null)} disabled={melhorando} className="btn btn-ghost btn-sm">
                  {sugestao.briefing ? "Manter meu texto" : "Fechar"}
                </button>
              </div>
            </div>
          )}
        </section>

        <div className={`grid grid-cols-1 gap-4 ${fotosProduto.length > 0 ? "lg:grid-cols-2" : ""}`}>
          {/* Opcional e recolhido no visual, porque a maioria das gerações é do zero.
              É por aqui que entra uma inspiração para o pedido, ou a peça antiga
              quando o cliente pede "melhora essa aí". */}
          <section className="card p-5 flex flex-col gap-3 min-w-0">
            <TituloCard titulo="Enviar uma imagem" descricao="Opcional. Uma referência para o pedido, ou a peça antiga do cliente." />

            {arteBaseUrl ? (
              <div className="flex items-start gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={arteBaseUrl} alt="Imagem enviada" className="w-20 rounded-lg shrink-0" />
                <div className="flex flex-col gap-2 flex-1 min-w-0">
                  {/* Melhorar ou recriar uma arte é trabalho de uma peça só. */}
                  {carrossel ? (
                    <p className="text-[13px] text-[var(--muted)]">
                      No carrossel a imagem é só inspiração: o visual das lâminas sai da capa.
                    </p>
                  ) : (
                    <>
                      <div className="flex flex-wrap gap-2">
                        {MODOS_DA_IMAGEM.map((m) => (
                          <Opcao
                            key={m.valor}
                            ativo={modoTransformacao === m.valor}
                            onClick={() => setModoTransformacao(m.valor)}
                          >
                            {m.label}
                          </Opcao>
                        ))}
                      </div>
                      <p className="text-[13px] text-[var(--muted)]">
                        {MODOS_DA_IMAGEM.find((m) => m.valor === modoTransformacao)?.ajuda}
                      </p>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setArteBaseUrl(null)}
                    className="text-[13px] text-[var(--muted)] hover:text-[var(--foreground)] underline self-start"
                  >
                    Remover imagem
                  </button>
                </div>
              </div>
            ) : (
              <>
                <input
                  type="file"
                  accept="image/*"
                  id="arte-base"
                  className="hidden"
                  disabled={subindoArte}
                  onChange={async (e) => {
                    const arquivo = e.target.files?.[0];
                    if (!arquivo) return;
                    setSubindoArte(true);
                    setErro(null);
                    try {
                      setArteBaseUrl(await enviarImagemParaStorage(arquivo, `artes-base/${clienteId}`));
                    } catch (err) {
                      setErro(err instanceof Error ? err.message : "Falha ao enviar a arte.");
                    } finally {
                      setSubindoArte(false);
                      e.target.value = "";
                    }
                  }}
                />
                <label
                  htmlFor="arte-base"
                  className={`flex items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border-strong)] px-4 py-5 text-sm font-medium cursor-pointer hover:bg-[var(--surface-muted)] transition-colors ${
                    subindoArte ? "opacity-60 pointer-events-none" : ""
                  }`}
                >
                  {subindoArte ? (
                    <span className="spinner" aria-hidden="true" />
                  ) : (
                    <ImagePlus size={16} className="text-[var(--muted)]" aria-hidden="true" />
                  )}
                  {subindoArte ? "Enviando…" : "Enviar imagem"}
                </label>
              </>
            )}
          </section>

          {fotosProduto.length > 0 && (
            <section className="card p-5 flex flex-col gap-3 min-w-0">
              <TituloCard
                titulo="Foto do produto"
                descricao={`A foto escolhida vira o produto da arte. ${
                  trabalhaSobreArte ? "Sem foto, vale o produto da arte enviada." : "Sem foto, a IA compõe o produto do pedido."
                }`}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Opcao ativo={produtoRefId === null} onClick={() => setProdutoRefId(null)}>
                  Nenhuma
                </Opcao>
                {fotosProduto.map((foto) => (
                  <button
                    key={foto.id}
                    type="button"
                    onClick={() => setProdutoRefId(foto.id)}
                    title={foto.descricao ?? "Foto do produto"}
                    aria-pressed={produtoRefId === foto.id}
                    className={`rounded-[10px] overflow-hidden border-2 ${
                      produtoRefId === foto.id ? "border-[var(--foreground)]" : "border-transparent"
                    }`}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={foto.url} alt={foto.descricao ?? "Foto do produto"} className="w-14 h-14 object-cover" />
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>

        <section className="card p-5 grid grid-cols-1 lg:grid-cols-2 gap-x-8 gap-y-5">
          <div className="lg:col-span-2 flex flex-col gap-2">
            <Grupo titulo="Visual da arte">
              <Opcao ativo={!arteDeEvento} onClick={() => mudarArteDeEvento(false)}>
                Identidade do cliente
              </Opcao>
              <Opcao ativo={arteDeEvento} onClick={() => mudarArteDeEvento(true)}>
                Arte de evento
              </Opcao>
            </Grupo>
            <p className="text-[13px] text-[var(--muted)]">
              {arteDeEvento
                ? "Segue o estilo do evento ou da tendência que o pedido citar, como o lançamento de um jogo, a Copa ou o Halloween. Uma imagem do estilo ajuda. Cores, letra e referências do cliente ficam de fora, e a logo continua assinando."
                : "Cores, letra e estilo cadastrados do cliente."}
            </p>
          </div>

          <div className="lg:col-span-2 flex flex-col gap-2">
            <Grupo titulo="Tipo de imagem">
              {TIPOS_IMAGEM.map((t) => (
                <Opcao key={t.valor} ativo={tipoImagem === t.valor} onClick={() => setTipoImagem(t.valor)}>
                  {t.label}
                </Opcao>
              ))}
            </Grupo>
            <p className="text-[13px] text-[var(--muted)]">
              {TIPOS_IMAGEM.find((t) => t.valor === tipoImagem)?.ajuda ||
                "A IA escolhe pelo pedido: se ele pedir ilustração ou flyer gráfico, a arte segue."}
            </p>
          </div>

          <Grupo titulo="Estilo visual">
            {ESTILOS.map((e) => (
              <Opcao key={e.valor} ativo={estilo === e.valor} onClick={() => setEstilo(e.valor)}>
                {e.label}
              </Opcao>
            ))}
          </Grupo>

          <Grupo titulo="Impacto visual">
            {INTENSIDADES.map((i) => (
              <Opcao key={i.valor} ativo={intensidade === i.valor} onClick={() => setIntensidade(i.valor)}>
                {i.label}
              </Opcao>
            ))}
          </Grupo>
        </section>
      </div>

      {/* Coluna fixa: o botão de gerar e o que ele vai gastar ficam sempre à vista,
          por mais que o operador role o formulário. */}
      <aside className="card p-5 flex flex-col gap-5 xl:sticky xl:top-6">
        <Grupo titulo="Publicação">
          <Opcao ativo={!carrossel} onClick={() => mudarPublicacao(false)}>
            Arte única
          </Opcao>
          <Opcao ativo={carrossel} onClick={() => mudarPublicacao(true)}>
            Carrossel
          </Opcao>
        </Grupo>

        {carrossel ? (
          <Grupo titulo="Quantas lâminas">
            {LAMINAS.map((n) => (
              <Opcao key={n} ativo={laminas === n} onClick={() => setLaminas(n)}>
                {n}
              </Opcao>
            ))}
          </Grupo>
        ) : (
          <Grupo titulo="Quantas imagens">
            {QUANTIDADES.map((q) => (
              <Opcao key={q} ativo={quantidade === q} onClick={() => setQuantidade(q)}>
                {q}
              </Opcao>
            ))}
          </Grupo>
        )}

        <Grupo titulo="Formato">
          {FORMATOS.map((f) => (
            <Opcao key={f.valor} ativo={formato === f.valor} onClick={() => setFormato(f.valor)}>
              {f.label} <span className="opacity-60">{f.ajuda}</span>
            </Opcao>
          ))}
        </Grupo>

        <div className="flex flex-col gap-2">
          {/* Opcional: nenhum escolhido é sem prazo, e clicar de novo no escolhido tira.
              O dia aparece no título, para o "Outro dia" não precisar de mais espaço. */}
          <Grupo
            titulo={
              <>
                Prazo de entrega{" "}
                <span className="font-normal text-[var(--muted)]">
                  · {prazo && prazo >= hoje ? diaCurto(prazo, hoje) : "sem prazo"}
                </span>
              </>
            }
          >
            <Opcao
              ativo={prazo === hoje && !outroDia}
              onClick={() => {
                setPrazo(prazo === hoje && !outroDia ? null : hoje);
                setOutroDia(false);
              }}
            >
              Hoje
            </Opcao>
            <Opcao
              ativo={prazo === amanha && !outroDia}
              onClick={() => {
                setPrazo(prazo === amanha && !outroDia ? null : amanha);
                setOutroDia(false);
              }}
            >
              Amanhã
            </Opcao>
            <Opcao
              ativo={outroDia}
              onClick={() => {
                if (outroDia) {
                  setPrazo(null);
                  setOutroDia(false);
                } else setOutroDia(true);
              }}
            >
              Outro dia
            </Opcao>
          </Grupo>
          {outroDia && (
            <input
              ref={diaRef}
              type="date"
              min={hoje}
              value={prazo ?? ""}
              onChange={(e) => setPrazo(e.target.value || null)}
              aria-label="Dia da entrega"
              className="input"
            />
          )}
          {prazo && prazo < hoje && <p className="text-[13px] text-[var(--danger)]">Escolha hoje ou um dia à frente.</p>}
        </div>

        {/* Prévia do que vai sair: quantas peças e em que proporção. Some em janela
            baixa, senão empurra o botão de gerar para fora da tela. No carrossel, as
            lâminas numeradas, com a capa marcada. */}
        <div
          className="quadro flex items-center justify-center gap-2 h-32 px-3 [@media(max-height:820px)]:hidden"
          aria-hidden="true"
        >
          {Array.from({ length: pecasNaPrevia }, (_, i) => (
            <span
              key={i}
              className={`rounded-md border bg-[var(--surface)] flex items-center justify-center text-[11px] text-[var(--muted)] tabular-nums ${
                carrossel ? "flex-1 min-w-0 max-w-16" : "h-20"
              } ${carrossel && i === 0 ? "border-[var(--foreground)]" : "border-[var(--border-strong)]"}`}
              style={{ aspectRatio: proporcao }}
            >
              {carrossel ? i + 1 : null}
            </span>
          ))}
        </div>

        <div className="flex flex-col gap-2.5 border-t border-[var(--border)] pt-4">
          <p className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[13px] text-[var(--muted)]">
            {emTeste ? (
              <span>Cliente em teste: não usa crédito</span>
            ) : (
              <>
                <span>{carrossel ? "1 crédito por lâmina aprovada" : "1 crédito por arte aprovada"}</span>
                <span className={semCredito ? "text-[var(--danger)] font-medium" : ""}>Créditos: {saldoDisponivel}</span>
              </>
            )}
          </p>
          {faltaCreditoParaTodas && (
            <p className="text-[13px] text-[var(--danger)]">
              Com todas as lâminas aprovadas o carrossel usa {laminas} créditos, e este cliente tem {saldoDisponivel}.
            </p>
          )}

          {erro && <p className="text-sm text-[var(--danger)]">{erro}</p>}

          {/* Com sugestão aberta o botão espera: gerar agora usaria o texto antigo
              e gastaria API em algo que o operador talvez nem queira mais. No
              carrossel sem roteiro, o próximo passo é montá-lo. */}
          <button
            type="button"
            onClick={() => (precisaRoteiro ? melhorar() : enviar())}
            disabled={
              (!temPedido && !trabalhaSobreArte) ||
              enviando ||
              gravando ||
              melhorando ||
              aprovacaoPendente ||
              bloqueadoSemSaldo ||
              Boolean(prazo && prazo < hoje)
            }
            className="btn btn-ia btn-block"
          >
            {precisaRoteiro ? (
              melhorando ? (
                <span className="spinner" aria-hidden="true" />
              ) : (
                <WandSparkles size={16} aria-hidden="true" />
              )
            ) : (
              <Sparkles size={16} aria-hidden="true" />
            )}
            {aprovacaoPendente
              ? carrossel
                ? "Aprove ou descarte o roteiro"
                : "Aprove ou descarte a sugestão"
              : precisaRoteiro
                ? melhorando
                  ? "Montando o roteiro…"
                  : `Montar roteiro de ${laminas} lâminas`
                : carrossel
                  ? `Gerar carrossel de ${laminas} lâminas`
                  : `Gerar ${quantidade > 1 ? `${quantidade} imagens` : "imagem"}`}
          </button>

          {/* Produzir sem saldo é decisão comercial: fica só com o sócio. */}
          {podeForcar && ehSocio && (
            <button
              type="button"
              onClick={() => enviar(undefined, true)}
              disabled={enviando || melhorando || aprovacaoPendente || precisaRoteiro}
              className="btn btn-outline btn-block"
            >
              Gerar mesmo sem crédito
            </button>
          )}

          {bloqueadoSemSaldo && (
            <p className="text-xs text-[var(--muted)]">
              {planoVencidoEm
                ? `O plano deste cliente venceu em ${formatarDia(planoVencidoEm)}. Peça a um sócio para renovar.`
                : "Este cliente está sem crédito. Peça a um sócio para registrar o plano."}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-2 border-t border-[var(--border)] pt-4">
          <span className="label mb-0.5">O agente vai usar</span>
          <ul className="flex flex-col gap-1.5">
            {materiaisDaArte.map((m) => (
              <li
                key={m.tipo}
                className={`flex items-center gap-2 text-[13px] ${m.tem && !m.fora ? "" : "text-[var(--muted)]"}`}
                title={m.fora ? "Fica de fora na arte de evento" : m.tem ? "Disponível" : "Não cadastrado"}
              >
                {m.tem && !m.fora ? (
                  <Check size={14} className="text-[var(--success)] shrink-0" aria-hidden="true" />
                ) : (
                  <Minus size={14} className="shrink-0" aria-hidden="true" />
                )}
                {m.fora ? `${m.label}: fica de fora` : m.label}
              </li>
            ))}
          </ul>
          {semIdentidade && (
            <p className="text-xs text-[var(--muted)] mt-1">
              Sem identidade cadastrada as artes saem genéricas.{" "}
              <Link href={`/clientes/${clienteId}#identidade`} className="underline">
                Preencher
              </Link>{" "}
              leva um minuto e muda bastante o resultado.
            </p>
          )}
        </div>
      </aside>
    </div>
  );
}

// O briefing chega em texto, porque é texto que vai para a caixa ao aprovar (ver
// melhorar-ideia.ts). Na sugestão ele aparece em partes, para o operador bater o olho
// nos textos da arte antes de aprovar. Parte que não for reconhecida aparece como veio.
const CABECALHO_TEXTOS = "Textos da arte, nesta ordem e exatamente assim:";
const ROTULO_VISUAL = "Ideia visual (não escrever na arte): ";

// O roteiro do carrossel tem o mesmo formato, com uma parte por lâmina: cada lâmina
// aparece num bloco, com o papel dela na sequência.
function BriefingSugerido({ texto }: { texto: string }) {
  const roteiro = dividirRoteiro(texto);
  if (!roteiro) return <PartesDoBriefing texto={texto} />;
  return (
    <div className="flex flex-col gap-3 text-sm">
      {roteiro.conceito && <PartesDoBriefing texto={roteiro.conceito} />}
      <ol className="flex flex-col gap-2">
        {roteiro.laminas.map((lamina, i) => {
          const nome = nomeDaLamina(lamina);
          const corpo = lamina.split("\n").slice(1).join("\n").trim();
          return (
            <li key={i} className="rounded-[10px] border border-[var(--border)] bg-[var(--surface)] p-3 flex flex-col gap-2">
              <p className="text-[13px] font-semibold">
                Lâmina {i + 1} de {roteiro.laminas.length}
                {nome && <span className="font-normal text-[var(--muted)]"> · {nome}</span>}
              </p>
              {corpo && <PartesDoBriefing texto={corpo} />}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function PartesDoBriefing({ texto }: { texto: string }) {
  return (
    <div className="flex flex-col gap-3 text-sm">
      {texto.split("\n\n").map((parte, i) => {
        if (parte.startsWith(CABECALHO_TEXTOS)) {
          const itens: { papel: string; texto: string }[] = [];
          for (const linha of parte.slice(CABECALHO_TEXTOS.length).split("\n")) {
            const item = linha.match(/^- ([^:]+):\s?(.*)$/);
            if (item) itens.push({ papel: item[1], texto: item[2] });
            // Lista de várias linhas, como os itens de um cardápio, continua o texto anterior.
            else if (linha.trim() && itens.length > 0) {
              const ultimo = itens[itens.length - 1];
              ultimo.texto = ultimo.texto ? `${ultimo.texto}\n${linha}` : linha;
            }
          }
          return (
            <div key={i} className="flex flex-col gap-1.5">
              <span className="text-[13px] text-[var(--muted)]">Textos da arte, nesta ordem</span>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
                {itens.map((item, j) => (
                  <Fragment key={j}>
                    <dt className="text-[var(--muted)] max-w-32">{item.papel}</dt>
                    <dd className="font-medium whitespace-pre-wrap break-words">{item.texto}</dd>
                  </Fragment>
                ))}
              </dl>
            </div>
          );
        }
        if (parte.startsWith(ROTULO_VISUAL)) {
          return (
            <div key={i} className="flex flex-col gap-1">
              <span className="text-[13px] text-[var(--muted)]">Ideia visual (não vai escrita na arte)</span>
              <p>{parte.slice(ROTULO_VISUAL.length)}</p>
            </div>
          );
        }
        return (
          <p key={i} className="whitespace-pre-wrap">
            {parte}
          </p>
        );
      })}
    </div>
  );
}

function Grupo({ titulo, children }: { titulo: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="label mb-0">{titulo}</span>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}

function Opcao({
  ativo,
  onClick,
  children,
}: {
  ativo: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} aria-pressed={ativo} className={ativo ? "chip chip-selected" : "chip"}>
      {children}
    </button>
  );
}
