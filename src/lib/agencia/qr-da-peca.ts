import { createAdminClient } from "@/lib/supabase/admin";
import { citaQrCode, colarQrCode, recortarQrCode } from "@/lib/ai/qr-code";
import { arteDoBriefing, fotosDoBriefing, imagensDoBriefing } from "./imagens-pedido";
import type { BriefingPecaManual, Referencia } from "./types";

// O QR code de verdade de cada peça (ver qr-code.ts): de onde ele vem, quando entra na
// arte e o aviso que a peça mostra quando ele não pôde ser trocado.

const BUCKET = process.env.NEXT_PUBLIC_SUPABASE_BUCKET ?? "produtos";

export const AVISO_QR_SEM_ORIGINAL =
  "O QR code desta arte foi desenhado pela IA e pode não abrir. Mande a imagem do QR junto do pedido, ou anexe no ajuste, para ele sair certo.";
export const AVISO_QR_NAO_ACHADO =
  "Não achei o QR code na arte para pôr o original no lugar. Confira com a câmera do celular antes de entregar.";

// "Tire o QR", "remova esse código QR", "sem QR". Só artigo entre o verbo e o QR:
// "tire a logo do QR" fala da logo, não do QR.
const TIRA_O_QR =
  /(?<!\p{L})(?:(?:re)?tir|remov|apag|elimin|exclu|delet)\p{L}*\s+(?:(?:o|a|os|as|esse|este|essa|esta|esses|estes|um|uma)\s+)?(?:qr|c[oó]digo\s+qr)|(?<!\p{L})sem\s+(?:(?:o|um|nenhum)\s+)?(?:qr|c[oó]digo\s+qr)/iu;

// O regerar acumula cada ajuste no pedido com este separador (ver api/pecas/regerar).
const SEPARADOR_DE_AJUSTE = "\n\nAjuste pedido: ";

// O pedido quer QR na arte. Vale o último trecho que fala dele, porque um ajuste pode
// ter mandado tirar.
export function pedeQrCode(texto: string | undefined): boolean {
  let quer = false;
  for (const trecho of (texto ?? "").split(SEPARADOR_DE_AJUSTE)) {
    if (citaQrCode(trecho)) quer = !TIRA_O_QR.test(trecho);
  }
  return quer;
}

export function tiraOQrCode(texto: string | undefined): boolean {
  return citaQrCode(texto) && TIRA_O_QR.test(texto ?? "");
}

export interface QrDaPeca {
  // O QR original, recortado, de pé e quadrado, em PNG.
  original: Buffer | null;
  // Endereço do recorte, quando ele já estava salvo na peça.
  url?: string;
  // A arte deve sair com QR: se ele não for achado nela, a peça avisa.
  esperado: boolean;
  // O pedido fala de QR, mas não há imagem dele para colar.
  semOriginal: boolean;
  // O ajuste mandou tirar o QR: o recorte salvo sai da peça.
  tirado: boolean;
}

async function baixar(url: string): Promise<Buffer | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

// Procura o QR de verdade da peça, nesta ordem: a imagem anexada a um ajuste que fala
// de QR, o recorte salvo numa versão anterior, as fotos de produto e as imagens do
// pedido quando ele fala de QR, e a arte do cliente que está sendo ajustada ou
// refeita. A arte que o app gerou não serve: o QR dela é desenho.
export async function qrDaPeca(
  manual: BriefingPecaManual,
  referencias: Referencia[],
  ajustando: boolean,
): Promise<QrDaPeca> {
  const tirado = ajustando && tiraOQrCode(manual.instrucaoAjuste);
  const nada: QrDaPeca = { original: null, esperado: false, semOriginal: false, tirado };
  if (tirado) return nada;
  try {
    const quer = pedeQrCode([manual.prompt, ajustando ? manual.instrucaoAjuste : undefined].filter(Boolean).join(SEPARADOR_DE_AJUSTE));
    const fontes: { url: string; recortado?: boolean }[] = [];
    if (ajustando && citaQrCode(manual.instrucaoAjuste)) {
      for (const url of manual.imagensAjuste ?? []) fontes.push({ url });
    }
    if (manual.qrCode?.url) fontes.push({ url: manual.qrCode.url, recortado: true });
    if (quer) {
      for (const id of fotosDoBriefing(manual)) {
        const url = referencias.find((r) => r.id === id && r.tipo === "produto")?.url;
        if (url) fontes.push({ url });
      }
      for (const imagem of imagensDoBriefing(manual)) fontes.push({ url: imagem.url });
    }
    const arteDoCliente = arteDoBriefing(manual) ?? (quer ? manual.arteBaseUrl : undefined);
    if (arteDoCliente) fontes.push({ url: arteDoCliente });

    const vistas = new Set<string>();
    for (const fonte of fontes) {
      if (vistas.has(fonte.url) || vistas.size >= 8) continue;
      vistas.add(fonte.url);
      const imagem = await baixar(fonte.url);
      if (!imagem) continue;
      const original = fonte.recortado ? imagem : await recortarQrCode(imagem);
      if (!original) continue;
      return {
        original,
        url: fonte.recortado ? fonte.url : undefined,
        esperado: quer || Boolean(fonte.recortado),
        semOriginal: false,
        tirado,
      };
    }
    return { ...nada, semOriginal: quer };
  } catch (e) {
    console.error("[qr] busca do original falhou:", e);
    return nada;
  }
}

// Cola o QR original na arte gerada. Devolve a arte, com ou sem o QR trocado, e o
// aviso que a peça mostra.
export async function colarQrDaPeca(base64: string, qr: QrDaPeca): Promise<{ base64: string; aviso: string | null }> {
  if (!qr.original) return { base64, aviso: qr.semOriginal ? AVISO_QR_SEM_ORIGINAL : null };
  const colada = await colarQrCode(Buffer.from(base64, "base64"), qr.original);
  if (colada) return { base64: colada.toString("base64"), aviso: null };
  return { base64, aviso: qr.esperado ? AVISO_QR_NAO_ACHADO : null };
}

// Guarda o recorte do QR na peça, para os ajustes e as próximas versões.
export async function salvarQrDaPeca(clienteId: string, qr: QrDaPeca): Promise<string | undefined> {
  if (!qr.original) return undefined;
  if (qr.url) return qr.url;
  const supabase = createAdminClient();
  const path = `agencia/${clienteId}/qr-${crypto.randomUUID()}.png`;
  const { error } = await supabase.storage
    .from(BUCKET)
    .upload(path, qr.original, { contentType: "image/png", upsert: false });
  if (error) {
    console.error("[qr] recorte não foi salvo:", error);
    return undefined;
  }
  return supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
}
