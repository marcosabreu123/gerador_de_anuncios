import sharp, { type Sharp } from "sharp";

// QR code de verdade na arte.
//
// O gerador de imagem redesenha todo QR code que recebe, e o desenho não abre: em
// 27/11/2026 o QR de um perfil voltou em quatro artes com os quadradinhos
// inventados. Ele acerta o lugar e o tamanho, então o QR original é colado por cima
// do que ele desenhou, depois de cada geração.
//
// A busca procura os três quadrados dos cantos do QR, os localizadores, que têm
// faixas escuras e claras na proporção 1:1:3:1:1 em qualquer direção, como fazem os
// leitores de QR. Três deles em ângulo reto e à mesma distância dão o lugar, o
// tamanho e o giro do QR. Não há leitura do conteúdo: o QR colado é o que o
// operador mandou, e quem confere se ele abre é a câmera do celular.

export interface Vetor {
  x: number;
  y: number;
}

export interface QuadradoQr {
  // Centro do QR em pixels da imagem de pé.
  cx: number;
  cy: number;
  // Os lados do QR como vetores, em pixels: o de cima, da esquerda para a direita, e o
  // da esquerda, de cima para baixo. O gerador às vezes desenha o QR um pouco
  // esticado ou torto, então os dois podem ter tamanhos e direções diferentes.
  topo: Vetor;
  esquerda: Vetor;
  // Lado de um quadradinho, em pixels.
  modulo: number;
}

// "QR", "QR code", "qrcode", "código QR".
export function citaQrCode(texto: string | undefined): boolean {
  return /(?<![\p{L}\d])qr(?![\p{L}\d])|qr ?codes?|c[oó]digo qr/iu.test(texto ?? "");
}

// Regra que vai no prompt da imagem quando o QR de verdade vai ser colado: o desenho
// do gerador precisa estar plano e limpo para ser achado e coberto inteiro.
export const QR_NO_PROMPT =
  "Se houver QR code na arte, desenhe-o plano, de frente e inteiro, sem nada por cima e sem logo no meio, preto sobre um quadrado branco, com margem branca em volta.";

// A busca roda numa cópia reduzida: os localizadores de um QR legível têm dezenas de
// pixels mesmo assim, e a imagem cheia de 4 mil pixels levaria segundos.
const LADO_DE_BUSCA = 1400;

interface Cinza {
  largura: number;
  altura: number;
  px: Uint8Array;
  // Tamanho da cópia sobre o da imagem de pé.
  escala: number;
}

// Largura e altura da imagem de pé, depois do giro que a câmera gravou nela.
async function tamanhoDePe(imagem: Buffer): Promise<{ largura: number; altura: number }> {
  const meta = await sharp(imagem).metadata();
  const deitada = (meta.orientation ?? 1) >= 5;
  return { largura: (deitada ? meta.height : meta.width) ?? 0, altura: (deitada ? meta.width : meta.height) ?? 0 };
}

async function emCinza(imagem: Buffer): Promise<Cinza | null> {
  try {
    const { largura, altura } = await tamanhoDePe(imagem);
    if (!largura || !altura) return null;
    const escala = Math.min(1, LADO_DE_BUSCA / Math.max(largura, altura));
    const { data, info } = await sharp(imagem)
      .rotate()
      .flatten({ background: "#ffffff" })
      .resize(Math.max(1, Math.round(largura * escala)), Math.max(1, Math.round(altura * escala)), { fit: "fill" })
      .greyscale()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return { largura: info.width, altura: info.height, px: new Uint8Array(data.buffer, data.byteOffset, data.length), escala: info.width / largura };
  } catch {
    return null;
  }
}

// Limiar de Otsu: o que melhor separa o escuro do claro na imagem inteira.
function limiarDeOtsu(px: Uint8Array): number {
  const hist = new Array<number>(256).fill(0);
  for (const v of px) hist[v]++;
  const total = px.length;
  let soma = 0;
  for (let i = 0; i < 256; i++) soma += i * hist[i];
  let somaFundo = 0;
  let pesoFundo = 0;
  let melhor = 128;
  let maior = -1;
  for (let t = 0; t < 256; t++) {
    pesoFundo += hist[t];
    if (pesoFundo === 0) continue;
    const pesoFrente = total - pesoFundo;
    if (pesoFrente === 0) break;
    somaFundo += t * hist[t];
    const mediaFundo = somaFundo / pesoFundo;
    const mediaFrente = (soma - somaFundo) / pesoFrente;
    const entre = pesoFundo * pesoFrente * (mediaFundo - mediaFrente) ** 2;
    if (entre > maior) {
      maior = entre;
      melhor = t;
    }
  }
  return melhor;
}

function porLimiar(c: Cinza, limiar: number): Uint8Array {
  const escuro = new Uint8Array(c.px.length);
  for (let i = 0; i < c.px.length; i++) escuro[i] = c.px[i] <= limiar ? 1 : 0;
  return escuro;
}

// Limiar pela média da vizinhança: acha o QR claro sobre fundo escuro, ou com luz
// desigual, que o limiar da imagem inteira não separa.
function porVizinhanca(c: Cinza): Uint8Array {
  const { largura: w, altura: h, px } = c;
  const raio = Math.max(8, Math.round(Math.min(w, h) / 10));
  const integral = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let linha = 0;
    for (let x = 0; x < w; x++) {
      linha += px[y * w + x];
      integral[(y + 1) * (w + 1) + x + 1] = integral[y * (w + 1) + x + 1] + linha;
    }
  }
  const escuro = new Uint8Array(px.length);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - raio);
    const y1 = Math.min(h, y + raio + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - raio);
      const x1 = Math.min(w, x + raio + 1);
      const soma =
        integral[y1 * (w + 1) + x1] - integral[y0 * (w + 1) + x1] - integral[y1 * (w + 1) + x0] + integral[y0 * (w + 1) + x0];
      const media = soma / ((x1 - x0) * (y1 - y0));
      escuro[y * w + x] = px[y * w + x] < media - 10 ? 1 : 0;
    }
  }
  return escuro;
}

// Faixas escura, clara, escura, clara e escura na proporção 1:1:3:1:1, com a folga
// que os leitores de QR usam: meio quadradinho em cada faixa.
function temProporcao(f: number[]): boolean {
  const total = f[0] + f[1] + f[2] + f[3] + f[4];
  if (total < 7) return false;
  const modulo = total / 7;
  const folga = modulo / 2;
  return (
    Math.abs(modulo - f[0]) < folga &&
    Math.abs(modulo - f[1]) < folga &&
    Math.abs(3 * modulo - f[2]) < 3 * folga &&
    Math.abs(modulo - f[3]) < folga &&
    Math.abs(modulo - f[4]) < folga
  );
}

interface Imagem {
  w: number;
  h: number;
  e: Uint8Array;
}

// As cinco faixas que passam pelo ponto, numa direção (dx, dy). Devolve as faixas e
// o centro da faixa do meio, ou nulo se o ponto não está num localizador.
function faixasEm(
  img: Imagem,
  x: number,
  y: number,
  dx: number,
  dy: number,
  limite: number,
): { faixas: number[]; centro: number } | null {
  const escuro = (i: number) => {
    const px = x + dx * i;
    const py = y + dy * i;
    return px >= 0 && py >= 0 && px < img.w && py < img.h ? img.e[py * img.w + px] === 1 : null;
  };
  if (!escuro(0)) return null;
  const f = [0, 0, 0, 0, 0];
  // Para trás: o resto da faixa do meio, a clara e a escura de fora.
  let i = 0;
  while (escuro(i) === true) {
    f[2]++;
    i--;
  }
  while (escuro(i) === false && f[1] <= limite) {
    f[1]++;
    i--;
  }
  if (escuro(i) !== true || f[1] > limite) return null;
  while (escuro(i) === true && f[0] <= limite) {
    f[0]++;
    i--;
  }
  if (f[0] > limite) return null;
  // Para a frente.
  i = 1;
  while (escuro(i) === true) {
    f[2]++;
    i++;
  }
  while (escuro(i) === false && f[3] <= limite) {
    f[3]++;
    i++;
  }
  if (escuro(i) !== true || f[3] > limite) return null;
  while (escuro(i) === true && f[4] <= limite) {
    f[4]++;
    i++;
  }
  if (f[4] > limite) return null;
  if (!temProporcao(f)) return null;
  // i é o primeiro passo depois da última faixa.
  return { faixas: f, centro: i - f[4] - f[3] - f[2] / 2 };
}

interface Localizador {
  x: number;
  y: number;
  // Largura do localizador, de 7 quadradinhos.
  largura: number;
  vezes: number;
}

// Todos os localizadores da imagem. Cada linha é varrida atrás das cinco faixas, e
// cada achado é conferido na vertical, na horizontal de novo e na diagonal.
function localizadores(img: Imagem): Localizador[] {
  const achados: Localizador[] = [];
  for (let y = 0; y < img.h; y++) {
    const base = y * img.w;
    const faixas: number[] = [];
    const inicios: number[] = [];
    let cor = img.e[base];
    let inicio = 0;
    for (let x = 1; x <= img.w; x++) {
      const atual = x < img.w ? img.e[base + x] : 2;
      if (atual !== cor) {
        faixas.push(x - inicio);
        inicios.push(inicio);
        inicio = x;
        cor = atual;
      }
    }
    // A primeira faixa escura da linha define a paridade das faixas escuras.
    const primeiraEscura = img.e[base] === 1 ? 0 : 1;
    for (let i = primeiraEscura; i + 4 < faixas.length; i += 2) {
      const cinco = faixas.slice(i, i + 5);
      if (!temProporcao(cinco)) continue;
      const cx = Math.round(inicios[i + 2] + faixas[i + 2] / 2);
      const total = cinco.reduce((a, b) => a + b, 0);
      const limite = faixas[i + 2];

      const vertical = faixasEm(img, cx, y, 0, 1, limite);
      if (!vertical) continue;
      const totalV = vertical.faixas.reduce((a, b) => a + b, 0);
      if (5 * Math.abs(totalV - total) >= 2 * total) continue;
      const cy = Math.round(y + vertical.centro);

      const horizontal = faixasEm(img, cx, cy, 1, 0, limite);
      if (!horizontal) continue;
      const totalH = horizontal.faixas.reduce((a, b) => a + b, 0);
      const cxFino = cx + horizontal.centro;

      // A diagonal tira o que tem faixas só nas duas direções, como uma grade de texto.
      if (!faixasEm(img, Math.round(cxFino), cy, 1, 1, limite * 2)) continue;

      const largura = (totalH + totalV) / 2;
      const perto = achados.find(
        (a) => Math.abs(a.x - cxFino) <= a.largura / 7 && Math.abs(a.y - cy) <= a.largura / 7 && Math.abs(a.largura - largura) <= Math.max(2, a.largura * 0.3),
      );
      if (perto) {
        const n = perto.vezes;
        perto.x = (perto.x * n + cxFino) / (n + 1);
        perto.y = (perto.y * n + cy) / (n + 1);
        perto.largura = (perto.largura * n + largura) / (n + 1);
        perto.vezes = n + 1;
      } else {
        achados.push({ x: cxFino, y: cy, largura, vezes: 1 });
      }
    }
  }
  // Um localizador de verdade aparece em várias linhas seguidas.
  return achados.filter((a) => a.vezes >= 2);
}

// Três localizadores em ângulo reto, com os dois braços do mesmo tamanho. Vale o
// maior QR que passar: o QR da arte é o elemento, e um pequeno pode ser ruído.
function oQr(achados: Localizador[]): QuadradoQr | null {
  const lista = [...achados].sort((a, b) => b.vezes - a.vezes).slice(0, 15);
  let melhor: { qr: QuadradoQr; nota: number } | null = null;
  for (let a = 0; a < lista.length; a++) {
    for (let b = a + 1; b < lista.length; b++) {
      for (let c = b + 1; c < lista.length; c++) {
        const tres = [lista[a], lista[b], lista[c]];
        const larguras = tres.map((t) => t.largura);
        if (Math.max(...larguras) / Math.min(...larguras) > 1.4) continue;
        for (let k = 0; k < 3; k++) {
          const canto = tres[k];
          const [p, q] = tres.filter((_, j) => j !== k);
          const ux = p.x - canto.x;
          const uy = p.y - canto.y;
          const vx = q.x - canto.x;
          const vy = q.y - canto.y;
          const d1 = Math.hypot(ux, uy);
          const d2 = Math.hypot(vx, vy);
          const diferenca = Math.abs(d1 - d2) / Math.max(d1, d2);
          const cosseno = (ux * vx + uy * vy) / (d1 * d2);
          if (diferenca > 0.12 || Math.abs(cosseno) > 0.15) continue;
          const largura = larguras.reduce((s, l) => s + l, 0) / 3;
          const modulo = largura / 7;
          const distancia = (d1 + d2) / 2;
          // Entre os centros de dois localizadores há de 14 (versão 1) a 170 quadradinhos.
          if (distancia / modulo < 12 || distancia / modulo > 175) continue;
          // O de cima à direita vem antes, no sentido do relógio da imagem.
          const [direita, baixo] = ux * vy - uy * vx > 0 ? [p, q] : [q, p];
          // Cada lado vai de borda a borda: a distância entre os centros dos
          // localizadores e mais meio localizador em cada ponta.
          const lado = (v: Vetor): Vetor => {
            const d = Math.hypot(v.x, v.y);
            return { x: v.x * (1 + largura / d), y: v.y * (1 + largura / d) };
          };
          const qr: QuadradoQr = {
            // O centro fica no meio do caminho entre o de cima à direita e o de baixo.
            cx: (direita.x + baixo.x) / 2,
            cy: (direita.y + baixo.y) / 2,
            topo: lado({ x: direita.x - canto.x, y: direita.y - canto.y }),
            esquerda: lado({ x: baixo.x - canto.x, y: baixo.y - canto.y }),
            modulo,
          };
          const nota = (distancia + largura) * (1 - diferenca) * (1 - Math.abs(cosseno));
          if (!melhor || nota > melhor.nota) melhor = { qr, nota };
        }
      }
    }
  }
  return melhor?.qr ?? null;
}

// O QR da imagem, em pixels da imagem de pé, ou nulo se não houver um.
export async function acharQrCode(imagem: Buffer): Promise<QuadradoQr | null> {
  const cinza = await emCinza(imagem);
  if (!cinza) return null;
  const tentativas = [() => porLimiar(cinza, limiarDeOtsu(cinza.px)), () => porVizinhanca(cinza), () => porLimiar(cinza, 128)];
  for (const binarizar of tentativas) {
    const qr = oQr(localizadores({ w: cinza.largura, h: cinza.altura, e: binarizar() }));
    if (!qr) continue;
    const e = cinza.escala;
    return {
      cx: qr.cx / e,
      cy: qr.cy / e,
      topo: { x: qr.topo.x / e, y: qr.topo.y / e },
      esquerda: { x: qr.esquerda.x / e, y: qr.esquerda.y / e },
      modulo: qr.modulo / e,
    };
  }
  return null;
}

// Daqui em diante o QR é tratado como um quadrado de 0 a 1 nos dois sentidos: (0, 0)
// é o canto de cima à esquerda e (1, 1) o de baixo à direita. Assim o mesmo cálculo
// serve para QR reto, girado, esticado ou torto.

function tamanhoDosLados(q: QuadradoQr): { lt: number; le: number } {
  return { lt: Math.hypot(q.topo.x, q.topo.y), le: Math.hypot(q.esquerda.x, q.esquerda.y) };
}

function cantoDeCima(q: QuadradoQr): Vetor {
  return { x: q.cx - (q.topo.x + q.esquerda.x) / 2, y: q.cy - (q.topo.y + q.esquerda.y) / 2 };
}

// Leva um ponto da imagem para as medidas do QR.
function paraOQr(q: QuadradoQr): (x: number, y: number) => Vetor {
  const o = cantoDeCima(q);
  const det = q.topo.x * q.esquerda.y - q.topo.y * q.esquerda.x;
  return (x, y) => {
    const dx = x - o.x;
    const dy = y - o.y;
    return { x: (dx * q.esquerda.y - dy * q.esquerda.x) / det, y: (q.topo.x * dy - q.topo.y * dx) / det };
  };
}

// Distância do ponto até a borda do QR, em pixels: negativa dentro e positiva fora.
// "canto" diz se o ponto de fora está na diagonal de um dos cantos.
function ateABorda(p: Vetor, lt: number, le: number): { d: number; canto: boolean } {
  const fx = Math.max(0, -p.x, p.x - 1) * lt;
  const fy = Math.max(0, -p.y, p.y - 1) * le;
  if (fx === 0 && fy === 0) {
    return { d: -Math.min(p.x * lt, (1 - p.x) * lt, p.y * le, (1 - p.y) * le), canto: false };
  }
  return { d: Math.hypot(fx, fy), canto: fx > 0 && fy > 0 };
}

interface Area {
  left: number;
  top: number;
  width: number;
  height: number;
}

// O pedaço da imagem que cobre o QR e mais `folga` pixels em volta, sem sair dela.
function areaEmVolta(q: QuadradoQr, folga: number, largura: number, altura: number): Area | null {
  const o = cantoDeCima(q);
  const cantos = [
    o,
    { x: o.x + q.topo.x, y: o.y + q.topo.y },
    { x: o.x + q.esquerda.x, y: o.y + q.esquerda.y },
    { x: o.x + q.topo.x + q.esquerda.x, y: o.y + q.topo.y + q.esquerda.y },
  ];
  const left = Math.max(0, Math.floor(Math.min(...cantos.map((c) => c.x)) - folga));
  const top = Math.max(0, Math.floor(Math.min(...cantos.map((c) => c.y)) - folga));
  const right = Math.min(largura, Math.ceil(Math.max(...cantos.map((c) => c.x)) + folga));
  const bottom = Math.min(altura, Math.ceil(Math.max(...cantos.map((c) => c.y)) + folga));
  return right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : null;
}

interface Pixels {
  w: number;
  h: number;
  canais: number;
  px: Buffer;
}

async function pixelsDe(imagem: Sharp): Promise<Pixels> {
  const { data, info } = await imagem
    .flatten({ background: "#ffffff" })
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { w: info.width, h: info.height, canais: info.channels, px: data };
}

// A cor no ponto (x, y), em pixels, misturando os quatro pixels mais perto.
function corEm(p: Pixels, x: number, y: number, cor: number[]): void {
  const fx = Math.min(Math.max(x - 0.5, 0), p.w - 1);
  const fy = Math.min(Math.max(y - 0.5, 0), p.h - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(x0 + 1, p.w - 1);
  const y1 = Math.min(y0 + 1, p.h - 1);
  const ax = fx - x0;
  const ay = fy - y0;
  for (let c = 0; c < 3; c++) {
    const k = Math.min(c, p.canais - 1);
    const em = (xx: number, yy: number) => p.px[(yy * p.w + xx) * p.canais + k];
    cor[c] = (em(x0, y0) * (1 - ax) + em(x1, y0) * ax) * (1 - ay) + (em(x0, y1) * (1 - ax) + em(x1, y1) * ax) * ay;
  }
}

// O QR recortado da imagem, de pé, reto e quadrado, em PNG. Nulo se não houver QR nela.
export async function recortarQrCode(imagem: Buffer): Promise<Buffer | null> {
  const qr = await acharQrCode(imagem);
  if (!qr) return null;
  try {
    const { largura, altura } = await tamanhoDePe(imagem);
    const area = areaEmVolta(qr, 2, largura, altura);
    if (!area) return null;
    const fonte = await pixelsDe(sharp(imagem).rotate().extract(area));
    const { lt, le } = tamanhoDosLados(qr);
    const lado = Math.max(1, Math.round(Math.max(lt, le)));
    const o = cantoDeCima(qr);
    const saida = Buffer.alloc(lado * lado * 3);
    const cor = [0, 0, 0];
    for (let j = 0; j < lado; j++) {
      for (let i = 0; i < lado; i++) {
        const u = (i + 0.5) / lado;
        const v = (j + 0.5) / lado;
        corEm(fonte, o.x - area.left + qr.topo.x * u + qr.esquerda.x * v, o.y - area.top + qr.topo.y * u + qr.esquerda.y * v, cor);
        const k = (j * lado + i) * 3;
        saida[k] = Math.round(cor[0]);
        saida[k + 1] = Math.round(cor[1]);
        saida[k + 2] = Math.round(cor[2]);
      }
    }
    return await sharp(saida, { raw: { width: lado, height: lado, channels: 3 } }).png().toBuffer();
  } catch {
    return null;
  }
}

interface Cor {
  r: number;
  g: number;
  b: number;
}

// A cor do cartão claro que o gerador costuma pôr atrás do QR, lida numa faixa de
// meio quadradinho nos quatro lados do desenho. Os cantos ficam de fora, porque o
// cartão costuma ser arredondado. Nulo quando a faixa não é clara.
async function corDoCartao(arte: Buffer, onde: QuadradoQr, largura: number, altura: number): Promise<Cor | null> {
  const faixa = Math.max(2, Math.round(onde.modulo * 0.5));
  const area = areaEmVolta(onde, faixa + 1, largura, altura);
  if (!area) return null;
  const p = await pixelsDe(sharp(arte).rotate().extract(area));
  const { lt, le } = tamanhoDosLados(onde);
  const noQr = paraOQr(onde);
  const soma = { r: 0, g: 0, b: 0 };
  let claros = 0;
  let contados = 0;
  for (let y = 0; y < p.h; y++) {
    for (let x = 0; x < p.w; x++) {
      const { d, canto } = ateABorda(noQr(area.left + x + 0.5, area.top + y + 0.5), lt, le);
      if (d <= 0 || d > faixa || canto) continue;
      const k = (y * p.w + x) * p.canais;
      const [r, g, b] = [p.px[k], p.px[k + 1], p.px[k + 2]];
      contados++;
      if (0.299 * r + 0.587 * g + 0.114 * b >= 170) {
        claros++;
        soma.r += r;
        soma.g += g;
        soma.b += b;
      }
    }
  }
  if (contados === 0 || claros / contados < 0.9) return null;
  return { r: soma.r / claros, g: soma.g / claros, b: soma.b / claros };
}

// O QR que vai ser colado, em preto e branco de verdade mesmo se veio de uma foto com
// pouca luz, e com o branco na cor do cartão da arte, se houver.
function prepararQr(p: Pixels, cartao: Cor | null): Pixels {
  const n = p.w * p.h;
  const luz = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const k = i * p.canais;
    luz[i] = Math.round(0.299 * p.px[k] + 0.587 * p.px[k + 1] + 0.114 * p.px[k + 2]);
  }
  const limiar = limiarDeOtsu(luz);
  const hist = new Array<number>(256).fill(0);
  for (const v of luz) hist[v]++;
  const mediana = (de: number, ate: number) => {
    let total = 0;
    for (let i = de; i <= ate; i++) total += hist[i];
    let conta = 0;
    for (let i = de; i <= ate; i++) {
      conta += hist[i];
      if (conta * 2 >= total) return i;
    }
    return ate;
  };
  // O escuro típico vira preto e o claro típico vira branco.
  const escuro = mediana(0, limiar);
  const claro = mediana(limiar + 1, 255);
  const faixa = claro - escuro >= 40 ? claro - escuro : 255;
  const base = claro - escuro >= 40 ? escuro : 0;
  const tinta = cartao ? [cartao.r, cartao.g, cartao.b] : [255, 255, 255];
  const px = Buffer.alloc(n * 3);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      const v = Math.min(255, Math.max(0, ((p.px[i * p.canais + c] - base) * 255) / faixa));
      px[i * 3 + c] = Math.round((v * tinta[c]) / 255);
    }
  }
  return { w: p.w, h: p.h, canais: 3, px };
}

// Cola o QR de verdade no lugar do que o gerador desenhou, cobrindo o desenho inteiro,
// mesmo esticado ou torto. Num cartão claro, o branco do QR ganha a cor do cartão,
// para não aparecer um quadrado mais branco por cima dele. Sem cartão, vai junto uma
// margem branca de um quadradinho, de cantos redondos, que o leitor precisa para
// achar o QR. Nulo se a arte não tiver um QR achável.
export async function colarQrCode(arte: Buffer, qrDeVerdade: Buffer): Promise<Buffer | null> {
  const onde = await acharQrCode(arte);
  if (!onde) return null;
  try {
    const { largura, altura } = await tamanhoDePe(arte);
    const cartao = await corDoCartao(arte, onde, largura, altura);
    const margem = cartao ? 0 : Math.max(2, Math.round(onde.modulo));
    const area = areaEmVolta(onde, margem + 2, largura, altura);
    if (!area) return null;
    const { lt, le } = tamanhoDosLados(onde);
    const lado = Math.max(1, Math.round(Math.max(lt, le)));
    const { width: origem = 0 } = await sharp(qrDeVerdade).metadata();
    // Ampliar sem suavizar mantém as bordas dos quadradinhos; reduzir suaviza.
    const qr = prepararQr(
      await pixelsDe(sharp(qrDeVerdade).resize(lado, lado, { fit: "fill", kernel: lado > origem ? "nearest" : "lanczos3" })),
      cartao,
    );
    const noQr = paraOQr(onde);
    const camada = Buffer.alloc(area.width * area.height * 4);
    const cor = [0, 0, 0];
    for (let y = 0; y < area.height; y++) {
      for (let x = 0; x < area.width; x++) {
        const p = noQr(area.left + x + 0.5, area.top + y + 0.5);
        const { d } = ateABorda(p, lt, le);
        // Meio pixel de transição na borda, para ela não sair serrilhada.
        const alfa = Math.min(1, Math.max(0, margem - d + 0.5));
        if (alfa <= 0) continue;
        if (d <= 0) corEm(qr, p.x * lado, p.y * lado, cor);
        else cor.fill(255);
        const k = (y * area.width + x) * 4;
        camada[k] = Math.round(cor[0]);
        camada[k + 1] = Math.round(cor[1]);
        camada[k + 2] = Math.round(cor[2]);
        camada[k + 3] = Math.round(alfa * 255);
      }
    }
    return await sharp(arte)
      .rotate()
      .composite([{ input: camada, raw: { width: area.width, height: area.height, channels: 4 }, left: area.left, top: area.top }])
      .png()
      .toBuffer();
  } catch {
    return null;
  }
}
