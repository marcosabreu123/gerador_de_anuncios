"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ChevronDown, ImagePlus, Mic, Minus, Sparkles, Square, WandSparkles, X } from "lucide-react";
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
import {
  MAX_FOTOS_PRODUTO,
  MAX_IMAGENS_PEDIDO,
  PAPEIS_IMAGEM,
  PAPEIS_VALIDOS,
  type ImagemDoPedido,
  type ModoImagemEnviada,
  type PapelImagem,
  type Referencia,
} from "@/lib/agencia/types";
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

// Com uma imagem só, ela pode ser a peça antiga do cliente. "nova_versao_criativa"
// continua sendo o valor guardado: só o nome na tela mudou.
const MODOS_DA_IMAGEM: { valor: ModoImagemEnviada; label: string; ajuda: string }[] = [
  { valor: "referencia", label: "Usar no pedido", ajuda: "" },
  {
    valor: "ajustar_arte",
    label: "Ajustar esta arte",
    ajuda: "Mantém a arte e muda só o que você escrever, como trocar a logo, um preço ou um texto.",
  },
  {
    valor: "melhoria_recompositiva",
    label: "Melhorar esta arte",
    ajuda: "Mesma campanha, composição melhor. O que você escrever vale mais que a arte.",
  },
  {
    valor: "nova_versao_criativa",
    label: "Criar nova arte",
    ajuda: "Mesmas informações, layout novo. O que você escrever vale mais que a arte.",
  },
];

// Pedido de manter a arte enviada, que no "Usar no pedido" viraria uma arte nova: a
// tela sugere o "Ajustar esta arte".
const PEDE_A_MESMA_ARTE =
  /n[aã]o (?:alter|mud|mex)|mesma arte|igualzinh|s[oó] (?:troc|mud|alter|aument|corrij|tir)|(?:aument|melhor)\w* a (?:resolu|qualidade|nitidez)|mais n[ií]tid|alta resolu/i;

// Verbo de mudar uma arte que já existe: trocar, pôr, tirar, corrigir, manter. Com uma
// imagem só no "Usar no pedido", o pedido pode ser para mudar aquela arte ou para fazer
// outra com ela, e as duas saem bem diferentes: a tela pergunta antes de gerar. Na
// análise de 07/12/2026, pedidos assim viraram arte nova quando o operador queria a
// mesma arte com uma mudança.
const PEDE_MUDANCA_NA_ARTE =
  /(?<!\p{L})(?:troc|troqu|substitu|adicion|acrescent|coloc|coloqu|inclu|insir|inser|retir|tir[aeo]|remov|apag|mud[aeo]|alter|corrig|corrij|mant(?:er|[eé]m)|mantenh|aument|diminu)\p{L}*/iu;

// Pedido de manter os produtos da arte como estão. Melhorar e Criar nova arte desenham
// os produtos de novo, numa composição nova: em 27/11/2026, "mantenha a originalidade
// dos copos" voltou com copos redesenhados. Só o ajuste da arte preserva o que já está
// nela, então a tela sugere o "Ajustar esta arte".
const PEDE_O_PRODUTO_ORIGINAL =
  /originalidade|(?:mesm|origin|verdadeir|reai)\w* (?:\p{L}+ )?(?:copos?|produtos?|potes?|pratos?|lanches?|itens|embalage\w*)|(?:copos?|produtos?|potes?|pratos?|lanches?|itens|embalage\w*) (?:\p{L}+ )?(?:originais|original|reais|verdadeiros?|iguais|como est[aã]o)|fi(?:el|[eé]is) (?:a|ao|aos|à|às) |sem (?:mudar|alterar|mexer|redesenhar) (?:\p{L}+ )?(?:copos?|produtos?|potes?|pratos?|lanches?|itens)/iu;

// O gerador copia o layout de toda imagem que recebe inteira. Por isso cada imagem vai
// só no papel marcado, e só o Layout manda a imagem inteira (ver ler-imagens-pedido.ts).
const AJUDA_DOS_PAPEIS = "Sem marcar, a IA decide pelo pedido. Só o Layout copia a organização da imagem.";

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
  const [erroAudio, setErroAudio] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [podeForcar, setPodeForcar] = useState(false);
  // Imagens enviadas com o pedido, cada uma com o que usar dela. Com uma imagem só, o
  // modo pode fazer dela a arte a melhorar ou a recriar.
  const [imagens, setImagens] = useState<ImagemDoPedido[]>(() =>
    repetir?.arteBaseUrl ? [{ url: repetir.arteBaseUrl, usar: [] }] : (repetir?.imagens ?? []),
  );
  const [modoTransformacao, setModoTransformacao] = useState<ModoImagemEnviada>(
    repetir?.modoTransformacao ?? "referencia",
  );
  const [subindoImagem, setSubindoImagem] = useState(false);
  const [avisoImagens, setAvisoImagens] = useState<string | null>(null);
  // As fotos de produto do cadastro, que a tela adiciona e tira sem recarregar.
  const [fotos, setFotos] = useState<Referencia[]>(fotosProduto);
  // Até 3 fotos, na ordem marcada. Com uma foto só no cadastro ela já vem marcada. Com
  // várias, a escolha é do operador: a foto errada estraga a arte. Ao repetir, vale a
  // escolha do pedido antigo, inclusive nenhuma, com as fotos que ainda existem.
  const [produtoRefIds, setProdutoRefIds] = useState<string[]>(() => {
    if (repetir) return repetir.produtoRefIds.filter((id) => fotosProduto.some((f) => f.id === id));
    return fotosProduto.length === 1 ? [fotosProduto[0].id] : [];
  });
  const [subindoFoto, setSubindoFoto] = useState(false);
  const [removendoFoto, setRemovendoFoto] = useState<string | null>(null);
  const [avisoFotos, setAvisoFotos] = useState<string | null>(null);
  // Melhorar ou recriar parte da arte enviada, que é uma só e fora do carrossel. No
  // pedido, as imagens só ajudam.
  const mostraModos = imagens.length === 1 && !carrossel;
  const trabalhaSobreArte = mostraModos && modoTransformacao !== "referencia";
  // Ajustar sai numa imagem só, no formato da arte enviada (ver gerar-peca.ts).
  const ajustandoArte = trabalhaSobreArte && modoTransformacao === "ajustar_arte";
  // A imagem para a qual o operador já respondeu "Fazer outra arte". Imagem trocada,
  // pergunta de novo.
  const [outraArteDe, setOutraArteDe] = useState<string | null>(null);
  const perguntaModo =
    mostraModos &&
    modoTransformacao === "referencia" &&
    outraArteDe !== imagens[0]?.url &&
    (PEDE_A_MESMA_ARTE.test(prompt) || PEDE_MUDANCA_NA_ARTE.test(prompt));
  // Melhorar e Criar nova arte desenham os produtos de novo: pedido de mantê-los como
  // estão pede o Ajustar esta arte.
  const sugereAjustar =
    mostraModos &&
    modoTransformacao !== "referencia" &&
    modoTransformacao !== "ajustar_arte" &&
    (PEDE_A_MESMA_ARTE.test(prompt) || PEDE_O_PRODUTO_ORIGINAL.test(prompt));
  // Visual, tipo de imagem, estilo e impacto ficam fechados: quase todo pedido sai bem
  // com a identidade do cliente e a IA decidindo. Abertos quando o pedido repetido
  // trouxe alguma escolha, para ela não ficar escondida.
  const [maisOpcoes, setMaisOpcoes] = useState(() =>
    Boolean(
      repetir &&
        (repetir.arteDeEvento ||
          (repetir.estilo ?? "ia_decide") !== "ia_decide" ||
          (repetir.intensidade ?? "ia_decide") !== "ia_decide" ||
          (repetir.tipoImagem ?? "ia_decide") !== "ia_decide"),
    ),
  );
  const produtosDasImagens = !trabalhaSobreArte && imagens.some((i) => i.usar.includes("produtos"));
  const [sugestao, setSugestao] = useState<SugestaoDeBriefing | null>(null);
  const [melhorando, setMelhorando] = useState(false);
  const [erroMelhoria, setErroMelhoria] = useState<string | null>(null);
  // O que o operador tinha escrito antes de aprovar: a aprovação pode ser desfeita.
  const [textoAntes, setTextoAntes] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  // A transcrição volta segundos depois do fim da gravação e entra no texto que
  // estiver na caixa nessa hora. O efeito que guarda a função fica logo depois
  // dela, antes do retorno antecipado.
  const anexarTranscricaoRef = useRef<(texto: string) => void>(null);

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

  // O áudio só vira texto na caixa. Gerar ou melhorar fica com o operador, depois
  // de conferir o que foi entendido.
  async function transcrever(audio: Blob) {
    setTranscrevendo(true);
    setErroAudio(null);
    try {
      const form = new FormData();
      form.append("clienteId", clienteId);
      form.append("audio", audio, "pedido.webm");
      form.append("rascunho", rascunho);
      const res = await fetch("/api/geracoes/transcrever", { method: "POST", body: form });
      const json = await lerRespostaJSON<{ error?: string; texto?: string }>(res);
      if (!res.ok || !json.texto) throw new Error(json.error ?? "Não consegui ouvir o áudio. Tente de novo.");
      anexarTranscricaoRef.current?.(json.texto);
    } catch (e) {
      setErroAudio(e instanceof Error ? e.message : "Não consegui ouvir o áudio. Tente de novo.");
    } finally {
      setTranscrevendo(false);
    }
  }

  async function iniciarGravacao() {
    setErroAudio(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      // Também roda quando o navegador encerra a gravação sozinho, como ao perder
      // o microfone: o que já foi gravado vira texto do mesmo jeito.
      recorder.onstop = () => {
        // Libera o microfone na hora — senão o indicador do navegador fica
        // aceso depois que o áudio já foi enviado.
        stream.getTracks().forEach((t) => t.stop());
        recorderRef.current = null;
        setGravando(false);
        void transcrever(new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" }));
      };
      recorder.start();
      recorderRef.current = recorder;
      setGravando(true);
    } catch {
      setErroAudio("Não consegui acessar o microfone. Você pode digitar o pedido na caixa.");
    }
  }

  function pararGravacao() {
    const recorder = recorderRef.current;
    setGravando(false);
    if (!recorder || recorder.state === "inactive") return;
    // O aviso aparece no clique: o onstop, que manda o áudio, chega logo depois.
    setTranscrevendo(true);
    recorder.stop();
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
  // mais. A imagem enviada passa a ajudar o pedido: melhorar ou recriar uma arte é
  // coisa de uma peça só. Story não é formato de carrossel, mas fica à mão para quem
  // quiser uma sequência de stories.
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
    setErroAudio(null);
    // Roteiro escrito à mão: a quantidade de lâminas acompanha o texto.
    const n = carrossel ? laminasValidas(texto) : 0;
    if (n) setLaminas(n);
  }

  // Com texto na caixa, a fala entra depois dele, num parágrafo novo.
  function anexarTranscricao(texto: string) {
    const atual = prompt.trimEnd();
    escreverPedido(atual ? `${atual}\n\n${texto}` : texto);
  }

  useEffect(() => {
    anexarTranscricaoRef.current = anexarTranscricao;
  });

  // Uma por vez: se uma falhar, as que já subiram ficam no pedido.
  async function adicionarImagens(arquivos: File[]) {
    const vagas = MAX_IMAGENS_PEDIDO - imagens.length;
    if (arquivos.length === 0 || vagas <= 0) return;
    const enviar = arquivos.slice(0, vagas);
    setSubindoImagem(true);
    setAvisoImagens(
      arquivos.length > vagas ? `Vão até ${MAX_IMAGENS_PEDIDO} imagens por pedido. Entraram as ${vagas} primeiras.` : null,
    );
    // Melhorar e recriar trabalham sobre uma arte só.
    if (imagens.length + enviar.length > 1) setModoTransformacao("referencia");
    try {
      for (const arquivo of enviar) {
        const url = await enviarImagemParaStorage(arquivo, `artes-base/${clienteId}`);
        setImagens((atual) => (atual.length < MAX_IMAGENS_PEDIDO ? [...atual, { url, usar: [] }] : atual));
      }
    } catch (err) {
      setAvisoImagens(err instanceof Error ? err.message : "Falha ao enviar a imagem.");
    } finally {
      setSubindoImagem(false);
    }
  }

  function tirarImagem(url: string) {
    setImagens((atual) => atual.filter((i) => i.url !== url));
    setAvisoImagens(null);
  }

  // O Layout vale para uma imagem só: marcar em outra tira da anterior.
  function alternarPapel(url: string, papel: PapelImagem) {
    setImagens((atual) =>
      atual.map((img) => {
        if (img.url !== url) {
          return papel === "layout" && img.usar.includes("layout")
            ? { ...img, usar: img.usar.filter((p) => p !== "layout") }
            : img;
        }
        const usar = img.usar.includes(papel) ? img.usar.filter((p) => p !== papel) : [...img.usar, papel];
        return { ...img, usar: PAPEIS_VALIDOS.filter((p) => usar.includes(p)) };
      }),
    );
  }

  function alternarFoto(id: string) {
    setAvisoFotos(null);
    if (produtoRefIds.includes(id)) {
      setProdutoRefIds(produtoRefIds.filter((f) => f !== id));
      return;
    }
    if (produtoRefIds.length >= MAX_FOTOS_PRODUTO) {
      setAvisoFotos(`Até ${MAX_FOTOS_PRODUTO} fotos por arte. Desmarque uma para trocar.`);
      return;
    }
    setProdutoRefIds([...produtoRefIds, id]);
  }

  // A foto nova vai para o cadastro do cliente, como no envio de materiais, e já entra
  // marcada se couber.
  async function adicionarFotos(arquivos: File[]) {
    if (arquivos.length === 0) return;
    setSubindoFoto(true);
    setAvisoFotos(null);
    try {
      for (const arquivo of arquivos) {
        const url = await enviarImagemParaStorage(arquivo, `clientes/${clienteId}/produto`);
        const res = await fetch("/api/referencias", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clienteId, tipo: "produto", url, descricao: arquivo.name }),
        });
        const json = await lerRespostaJSON<{ error?: string; referencia?: Referencia }>(res);
        if (!res.ok || !json.referencia) throw new Error(json.error ?? "Foto enviada, mas não consegui guardar no cliente.");
        const nova = json.referencia;
        setFotos((atual) => [nova, ...atual]);
        setProdutoRefIds((atual) => (atual.length < MAX_FOTOS_PRODUTO ? [...atual, nova.id] : atual));
      }
    } catch (err) {
      setAvisoFotos(err instanceof Error ? err.message : "Falha ao enviar a foto.");
    } finally {
      setSubindoFoto(false);
    }
  }

  // Tira do cadastro, não só desta arte: por isso pergunta antes.
  async function tirarFoto(foto: Referencia) {
    if (!window.confirm("Tirar esta foto do cadastro do cliente? Ela sai dos materiais dele também.")) return;
    setRemovendoFoto(foto.id);
    setAvisoFotos(null);
    try {
      const res = await fetch("/api/referencias", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: foto.id, clienteId }),
      });
      // 404 é foto que alguém já tirou: some da tela do mesmo jeito.
      if (!res.ok && res.status !== 404) {
        const json = await lerRespostaJSON<{ error?: string }>(res);
        throw new Error(json.error ?? "Não consegui tirar a foto.");
      }
      setFotos((atual) => atual.filter((f) => f.id !== foto.id));
      setProdutoRefIds((atual) => atual.filter((id) => id !== foto.id));
    } catch (err) {
      setAvisoFotos(err instanceof Error ? err.message : "Não consegui tirar a foto.");
    } finally {
      setRemovendoFoto(null);
    }
  }

  async function melhorar() {
    setMelhorando(true);
    setErroMelhoria(null);
    try {
      const res = await fetch("/api/geracoes/melhorar-ideia", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clienteId,
          ideia: prompt,
          objetivo,
          campos: camposPreenchidos,
          anterior: sugestao?.briefing,
          rascunho,
          ...(imagens.length > 0 ? { imagens: imagens.map(({ url, usar }) => ({ url, usar })) } : {}),
          ...(arteDeEvento ? { arteDeEvento: true } : {}),
          ...(carrossel ? { laminas } : {}),
        }),
      });

      const json = await lerRespostaJSON<{
        error?: string;
        briefing?: string | null;
        faltou?: string[];
        avisos?: string[];
      }>(res);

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

  async function enviar(forcarSemSaldo = false) {
    setEnviando(true);
    setErro(null);
    try {
      const res = await fetch("/api/geracoes/criar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clienteId,
          prompt,
          // No carrossel quem manda é o roteiro: a rota conta as lâminas dele.
          quantidade: carrossel ? laminas : ajustandoArte ? 1 : quantidade,
          formato,
          estilo,
          intensidade,
          tipoImagem,
          objetivo,
          campos: camposPreenchidos,
          forcarSemSaldo,
          rascunho,
          ...(arteDeEvento ? { arteDeEvento: true } : {}),
          ...(produtoRefIds.length > 0 ? { produtoRefIds } : {}),
          ...(trabalhaSobreArte
            ? { arteBaseUrl: imagens[0].url, modoTransformacao }
            : imagens.length > 0
              ? { imagens: imagens.map(({ url, usar }) => ({ url, usar })) }
              : {}),
          ...(prazo ? { prazo } : {}),
          ...(carrossel ? { carrossel: true } : {}),
        }),
      });

      const json = await lerRespostaJSON<{
        error?: string;
        pedidoId?: string;
        saldoInsuficiente?: boolean;
        podeForcar?: boolean;
      }>(res);

      if (!res.ok || !json.pedidoId) {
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
    }
  }

  if (enviando && !erro) {
    return (
      <div className="card flex items-center justify-center px-6 py-24 text-sm">
        <GerandoMensagem
          mensagens={[
            "Lendo seu pedido…",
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
  // As fotos de produto mudam nesta tela, sem recarregar a página.
  const materiaisDaArte = materiais.map((m) => {
    const tem = m.tipo === "produto" ? fotos.length > 0 : m.tem;
    return { ...m, tem, fora: arteDeEvento && tem && FORA_DA_ARTE_DE_EVENTO.includes(m.tipo) };
  });
  const proporcao = FORMATOS.find((f) => f.valor === formato)?.proporcao;
  const aprovacaoPendente = Boolean(sugestao?.briefing);
  const palavras = prompt.trim() ? prompt.trim().split(/\s+/).length : 0;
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
  const pecasNaPrevia = carrossel ? laminas : ajustandoArte ? 1 : quantidade;
  // O que está escolhido em "Mais opções", para nada ficar escondido com ele fechado.
  const escolhasVisuais = [
    arteDeEvento && "Arte de evento",
    tipoImagem !== "ia_decide" && TIPOS_IMAGEM.find((t) => t.valor === tipoImagem)?.label,
    estilo !== "ia_decide" && `Estilo ${ESTILOS.find((e) => e.valor === estilo)?.label.toLowerCase()}`,
    intensidade !== "ia_decide" && `Impacto ${INTENSIDADES.find((i) => i.valor === intensidade)?.label.toLowerCase()}`,
  ].filter(Boolean);
  const resumoDasOpcoes =
    escolhasVisuais.length > 0
      ? escolhasVisuais.join(" · ")
      : "Identidade do cliente, com a IA decidindo o tipo de imagem, o estilo e o impacto.";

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
                        disabled={gravando || transcrevendo || melhorando}
                      />
                    ) : (
                      <input
                        value={campos[c.id] ?? ""}
                        onChange={(e) => preencherCampo(c.id, e.target.value)}
                        maxLength={MAX_CARACTERES_CAMPO}
                        className="input"
                        placeholder={c.exemplo}
                        disabled={gravando || transcrevendo || melhorando}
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
                  : ajustandoArte
                    ? "Ex: troque o preço para R$ 19,90 e ponha a logo nova. O resto da arte fica como está."
                    : camposDoObjetivo.length > 0
                    ? "Ex: clima da arte, público, o que destacar. A IA cria o resto."
                    : "Ex: promoção de hambúrguer artesanal no combo com fritas e refri por R$39,90, hoje só até as 22h"
              }
              disabled={gravando || transcrevendo || melhorando}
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
          {perguntaModo && (
            <div className="quadro p-4 flex flex-col gap-2.5" role="group" aria-label="Mudar a arte enviada ou fazer outra">
              <p className="text-sm font-medium">Você quer mudar a arte enviada ou fazer outra a partir dela?</p>
              <p className="text-[13px] text-[var(--muted)]">
                Mudar esta arte mantém tudo como está e troca só o que você escreveu. Fazer outra arte cria uma arte
                nova, usando a imagem como ajuda.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setModoTransformacao("ajustar_arte")}
                  className="btn btn-primary btn-sm"
                >
                  Mudar esta arte
                </button>
                <button
                  type="button"
                  onClick={() => setOutraArteDe(imagens[0]?.url ?? null)}
                  className="btn btn-outline btn-sm"
                >
                  Fazer outra arte
                </button>
              </div>
            </div>
          )}
          {sugereAjustar && (
            <p className="text-[13px] text-[var(--muted)]">
              Para manter os produtos exatamente como estão na arte, use{" "}
              <button
                type="button"
                onClick={() => setModoTransformacao("ajustar_arte")}
                className="underline font-medium text-[var(--foreground)]"
              >
                Ajustar esta arte
              </button>
              . Aqui a IA desenha os produtos de novo, numa composição nova.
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
                <button type="button" onClick={pararGravacao} className="btn btn-accent">
                  <Square size={14} aria-hidden="true" />
                  Parar e transcrever
                </button>
                <span className="text-sm text-[var(--muted)]">Gravando…</span>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={iniciarGravacao}
                  disabled={bloqueadoSemSaldo || melhorando || transcrevendo}
                  className="btn btn-outline"
                >
                  {transcrevendo ? (
                    <span className="spinner" aria-hidden="true" />
                  ) : (
                    <Mic size={16} aria-hidden="true" />
                  )}
                  {transcrevendo ? "Transcrevendo…" : "Gravar áudio"}
                </button>
                {!trabalhaSobreArte && (
                  <button
                    type="button"
                    onClick={() => melhorar()}
                    disabled={!temPedido || melhorando || transcrevendo || bloqueadoSemSaldo}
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
                {ideiaCurta && !melhorando && !transcrevendo && (
                  <span className="text-[13px] text-[var(--muted)]">Ideia curta: a IA pode montar um briefing melhor.</span>
                )}
              </>
            )}
          </div>

          {erroAudio && <p className="text-sm text-[var(--danger)]">{erroAudio}</p>}

          {datas.length > 0 && !gravando && !trabalhaSobreArte && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] text-[var(--muted)]">Datas que vêm aí</span>
              {datas.map((d) => (
                <button
                  key={d.nome}
                  type="button"
                  onClick={() => usarData(d)}
                  disabled={melhorando || transcrevendo}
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

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Opcional, porque a maioria das gerações é do zero. É por aqui que entram os
              produtos, os preços, um layout ou um estilo para o pedido, ou a peça antiga
              quando o cliente pede "melhora essa aí". Com imagens, o cartão ocupa a
              linha toda: os papéis de cada uma precisam de espaço. */}
          <section className={`card p-5 flex flex-col gap-3 min-w-0 ${imagens.length > 0 ? "lg:col-span-2" : ""}`}>
            <TituloCard
              titulo="Imagens do pedido"
              descricao={`Opcional. Até ${MAX_IMAGENS_PEDIDO} imagens com produtos, preços, um layout ou um estilo para seguir, ou a peça antiga do cliente.`}
            />

            {imagens.length > 0 && (
              <ul className="flex flex-col gap-3">
                {imagens.map((img, i) => (
                  <li key={img.url} className="flex items-start gap-3">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={img.url}
                      alt={`Imagem ${i + 1} do pedido`}
                      className="w-16 h-16 object-cover rounded-lg shrink-0 bg-[var(--surface-muted)]"
                    />
                    <div className="flex flex-col gap-2 flex-1 min-w-0">
                      {mostraModos && (
                        <div role="group" aria-label="O que fazer com a imagem" className="flex flex-wrap gap-2">
                          {MODOS_DA_IMAGEM.map((m) => (
                            <Opcao key={m.valor} ativo={modoTransformacao === m.valor} onClick={() => setModoTransformacao(m.valor)}>
                              {m.label}
                            </Opcao>
                          ))}
                        </div>
                      )}
                      {trabalhaSobreArte ? (
                        <p className="text-[13px] text-[var(--muted)]">
                          {MODOS_DA_IMAGEM.find((m) => m.valor === modoTransformacao)?.ajuda}
                        </p>
                      ) : (
                        <div
                          role="group"
                          aria-label={`O que usar da imagem ${i + 1}`}
                          className="flex flex-wrap items-center gap-1.5"
                        >
                          {/* Com os modos acima, o rótulo separa as duas escolhas. */}
                          {mostraModos && <span className="text-[12.5px] text-[var(--muted)] mr-0.5">Usar dela:</span>}
                          {PAPEIS_VALIDOS.map((papel) => {
                            const ativo = img.usar.includes(papel);
                            return (
                              <button
                                key={papel}
                                type="button"
                                onClick={() => alternarPapel(img.url, papel)}
                                aria-pressed={ativo}
                                title={PAPEIS_IMAGEM[papel].ajuda}
                                className={`chip min-h-[30px] px-2.5 text-[12.5px] ${ativo ? "chip-selected" : ""}`}
                              >
                                {ativo && <Check size={12} aria-hidden="true" />}
                                {PAPEIS_IMAGEM[papel].rotulo}
                              </button>
                            );
                          })}
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => tirarImagem(img.url)}
                        className="text-[13px] text-[var(--muted)] hover:text-[var(--foreground)] underline self-start"
                      >
                        Tirar imagem
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {!trabalhaSobreArte && imagens.length > 0 && (
              <p className="text-[13px] text-[var(--muted)]">
                {AJUDA_DOS_PAPEIS}
                {carrossel && " No carrossel, os textos das imagens entram pelo roteiro, e o Layout e o Estilo valem para a capa."}
              </p>
            )}

            {!trabalhaSobreArte && imagens.length < MAX_IMAGENS_PEDIDO && (
              <>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  id="imagens-pedido"
                  className="hidden"
                  disabled={subindoImagem}
                  onChange={(e) => {
                    const arquivos = Array.from(e.target.files ?? []);
                    e.target.value = "";
                    void adicionarImagens(arquivos);
                  }}
                />
                <label
                  htmlFor="imagens-pedido"
                  className={`flex items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border-strong)] px-4 text-sm font-medium cursor-pointer hover:bg-[var(--surface-muted)] transition-colors ${
                    imagens.length > 0 ? "py-3" : "py-5"
                  } ${subindoImagem ? "opacity-60 pointer-events-none" : ""}`}
                >
                  {subindoImagem ? (
                    <span className="spinner" aria-hidden="true" />
                  ) : (
                    <ImagePlus size={16} className="text-[var(--muted)]" aria-hidden="true" />
                  )}
                  {subindoImagem ? "Enviando…" : imagens.length > 0 ? "Adicionar imagem" : "Enviar imagens"}
                </label>
              </>
            )}

            {avisoImagens && <p className="text-[13px] text-[var(--danger)]">{avisoImagens}</p>}
          </section>

          <section className={`card p-5 flex flex-col gap-3 min-w-0 ${imagens.length > 0 ? "lg:col-span-2" : ""}`}>
            <TituloCard
              titulo="Fotos do produto"
              descricao={`Até ${MAX_FOTOS_PRODUTO} por arte, na ordem em que você marcar. Sem foto, ${
                produtosDasImagens
                  ? "os produtos vêm das imagens do pedido."
                  : trabalhaSobreArte
                    ? "vale o produto da arte enviada."
                    : "a IA compõe o produto do pedido."
              }`}
            />
            <div className="flex flex-wrap items-center gap-2">
              {fotos.length > 0 && (
                <Opcao ativo={produtoRefIds.length === 0} onClick={() => setProdutoRefIds([])}>
                  Nenhuma
                </Opcao>
              )}
              {fotos.map((foto) => {
                const ordem = produtoRefIds.indexOf(foto.id);
                return (
                  <div key={foto.id} className="relative">
                    <button
                      type="button"
                      onClick={() => alternarFoto(foto.id)}
                      title={foto.descricao ?? "Foto do produto"}
                      aria-pressed={ordem >= 0}
                      disabled={removendoFoto === foto.id}
                      className={`block rounded-[10px] overflow-hidden border-2 disabled:opacity-50 ${
                        ordem >= 0 ? "border-[var(--foreground)]" : "border-transparent"
                      }`}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={foto.url} alt={foto.descricao ?? "Foto do produto"} className="w-14 h-14 object-cover" />
                    </button>
                    {ordem >= 0 && (
                      <span
                        className="pointer-events-none absolute bottom-1.5 left-1.5 rounded bg-black/70 px-1 text-[11px] leading-4 text-white tabular-nums"
                        aria-hidden="true"
                      >
                        {ordem + 1}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => void tirarFoto(foto)}
                      disabled={removendoFoto !== null}
                      title="Tirar do cadastro"
                      className="absolute -top-1.5 -right-1.5 flex items-center justify-center w-5 h-5 rounded-full bg-[var(--foreground)] text-[var(--background)] disabled:opacity-50"
                    >
                      <X size={12} aria-hidden="true" />
                      <span className="sr-only">Tirar esta foto do cadastro</span>
                    </button>
                  </div>
                );
              })}
              <input
                type="file"
                accept="image/*"
                multiple
                id="fotos-produto"
                className="hidden"
                disabled={subindoFoto}
                onChange={(e) => {
                  const arquivos = Array.from(e.target.files ?? []);
                  e.target.value = "";
                  void adicionarFotos(arquivos);
                }}
              />
              <label
                htmlFor="fotos-produto"
                title="Adicionar foto ao cadastro"
                className={`flex items-center justify-center gap-2 rounded-[10px] border border-dashed border-[var(--border-strong)] cursor-pointer hover:bg-[var(--surface-muted)] transition-colors text-[13px] font-medium ${
                  fotos.length > 0 ? "w-14 h-14" : "px-4 py-3"
                } ${subindoFoto ? "opacity-60 pointer-events-none" : ""}`}
              >
                {subindoFoto ? (
                  <span className="spinner" aria-hidden="true" />
                ) : (
                  <ImagePlus size={16} className="text-[var(--muted)]" aria-hidden="true" />
                )}
                {fotos.length > 0 ? <span className="sr-only">Adicionar foto</span> : subindoFoto ? "Enviando…" : "Adicionar foto"}
              </label>
            </div>
            <p className="text-[13px] text-[var(--muted)]">As fotos ficam no cadastro do cliente: o que você adicionar ou tirar aqui vale para os próximos pedidos.</p>
            {avisoFotos && <p className="text-[13px] text-[var(--danger)]">{avisoFotos}</p>}
          </section>
        </div>

        <section className="card p-5 flex flex-col gap-4">
          <button
            type="button"
            onClick={() => setMaisOpcoes(!maisOpcoes)}
            aria-expanded={maisOpcoes}
            aria-controls="mais-opcoes"
            className="flex items-center justify-between gap-3 text-left"
          >
            <span className="flex flex-col gap-0.5 min-w-0">
              <span className="text-sm font-semibold">Mais opções</span>
              <span className="text-[13px] text-[var(--muted)]">{resumoDasOpcoes}</span>
            </span>
            <ChevronDown
              size={18}
              aria-hidden="true"
              className={`shrink-0 text-[var(--muted)] transition-transform ${maisOpcoes ? "rotate-180" : ""}`}
            />
          </button>
          {maisOpcoes && (
            <div id="mais-opcoes" className="grid grid-cols-1 lg:grid-cols-2 gap-x-8 gap-y-5 border-t border-[var(--border)] pt-4">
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
            </div>
          )}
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
        ) : ajustandoArte ? null : (
          <Grupo titulo="Quantas imagens">
            {QUANTIDADES.map((q) => (
              <Opcao key={q} ativo={quantidade === q} onClick={() => setQuantidade(q)}>
                {q}
              </Opcao>
            ))}
          </Grupo>
        )}

        <Grupo titulo="Formato">
          {ajustandoArte ? (
            <span className="text-[13px] text-[var(--muted)]">
              Sai no formato da arte enviada. Para outro, escreva no pedido, como “passa para story”.
            </span>
          ) : (
            FORMATOS.map((f) => (
              <Opcao key={f.valor} ativo={formato === f.valor} onClick={() => setFormato(f.valor)}>
                {f.label} <span className="opacity-60">{f.ajuda}</span>
              </Opcao>
            ))
          )}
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
              (!temPedido && (!trabalhaSobreArte || ajustandoArte)) ||
              enviando ||
              gravando ||
              transcrevendo ||
              melhorando ||
              aprovacaoPendente ||
              perguntaModo ||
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
              : perguntaModo
                ? "Responda sobre a arte enviada"
              : precisaRoteiro
                ? melhorando
                  ? "Montando o roteiro…"
                  : `Montar roteiro de ${laminas} lâminas`
                : carrossel
                  ? `Gerar carrossel de ${laminas} lâminas`
                  : ajustandoArte
                    ? "Ajustar a arte"
                    : `Gerar ${quantidade > 1 ? `${quantidade} imagens` : "imagem"}`}
          </button>

          {/* Produzir sem saldo é decisão comercial: fica só com o sócio. */}
          {podeForcar && ehSocio && (
            <button
              type="button"
              onClick={() => enviar(true)}
              disabled={enviando || gravando || transcrevendo || melhorando || aprovacaoPendente || precisaRoteiro}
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
