import type { ReactNode } from "react";
import { requireOperador } from "@/lib/auth";
import { CabecalhoPagina, TituloCard } from "@/components/ui";

// Folha de uma página para quem opera o app sem ajuda: o caminho de uma arte, do
// pedido à aprovação, e o que fazer quando algo falha. Os nomes dos botões aqui são
// os da tela: se um mudar lá, mude aqui também.
const PASSOS: { titulo: string; descricao: string; itens: ReactNode[] }[] = [
  {
    titulo: "1. Fazer o pedido",
    descricao: "Em Produção, abra o cliente e clique em Novo pedido.",
    itens: [
      "Escreva o que a arte precisa dizer: produto, preço, data e condição. A mensagem que o cliente mandou pode ir inteira: a arte usa um resumo dela, e preços, datas e condições ficam.",
      "Escolha o formato (Story, Feed ou Quadrado) e anexe as fotos do produto, se tiver.",
      "Se você anexar uma arte pronta, o app pergunta se é para mudar essa arte ou fazer outra a partir dela.",
      "Visual, tipo de imagem, estilo e impacto ficam em Mais opções. Sem mexer ali, a IA segue a identidade do cliente.",
      <>
        Clique em <strong>Gerar imagem</strong>.
      </>,
    ],
  },
  {
    titulo: "2. Esperar",
    descricao: "Cada arte leva de 1 a 3 minutos.",
    itens: [
      "Pode fechar a tela: a arte continua sendo feita.",
      "Se algo falhar, o app tenta de novo sozinho e escreve na peça o que fazer.",
    ],
  },
  {
    titulo: "3. Conferir",
    descricao: "Abra a arte em tamanho real antes de mandar ao cliente.",
    itens: [
      "Marque os 4 itens de Conferir antes de aprovar: logo, textos, contatos e bordas. O Aprovar só libera com os 4 marcados.",
      "A conferência automática lê os textos da arte e avisa letra trocada, preço ou contato errado. Ela não confere a logo: isso é com você.",
      "Achou erro? Vá para o passo 4.",
    ],
  },
  {
    titulo: "4. Ajustar",
    descricao: "Para corrigir uma arte que está quase certa.",
    itens: [
      "Escreva uma mudança de cada vez, curta: \"troque o preço para R$ 49,90\", \"aumente a logo\".",
      "O ajuste parte da versão em uso e mantém o resto da arte.",
      "Cada ajuste escurece e borra um pouco a arte inteira. Depois de 2 ajustes, se uma versão anterior estava melhor, abra em Versões desta arte e clique em Usar esta versão antes de ajustar.",
      "Quer uma arte bem diferente? Faça um pedido novo em vez de ajustar.",
    ],
  },
  {
    titulo: "5. Aprovar",
    descricao: "É o último passo.",
    itens: [
      "Clique em Baixar e mande a arte ao cliente.",
      <>
        Só clique em <strong>Aprovar</strong> quando o cliente disser que gostou. Cada arte aprovada usa 1 crédito do
        plano dele.
      </>,
    ],
  },
  {
    titulo: "Quando algo dá errado",
    descricao: "A peça mostra a mensagem. O que cada uma pede:",
    itens: [
      "Saldo da OpenAI acabou: nenhuma arte sai até a recarga. Avise o dono e, depois da recarga, clique em Tentar de novo.",
      "Recusado no filtro de conteúdo: troque a palavra ou a imagem que pode ter causado isso e gere de novo.",
      "Demorou, ocupada ou instável: o app tenta de novo sozinho. Se falhar em todas as tentativas, espere alguns minutos e clique em Tentar de novo.",
      "Passou do tempo em todas as tentativas: encurte o pedido ou tire uma das imagens anexadas.",
    ],
  },
];

export default async function ComoUsarPage() {
  await requireOperador();

  return (
    <main className="pagina flex flex-col gap-6">
      <CabecalhoPagina titulo="Como usar" descricao="O caminho de uma arte, do pedido à aprovação." />

      <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4 items-start">
        {PASSOS.map((passo) => (
          <section key={passo.titulo} className="card p-5 flex flex-col gap-3">
            <TituloCard titulo={passo.titulo} descricao={passo.descricao} />
            <ul className="flex flex-col gap-2 text-sm leading-relaxed list-disc pl-5 marker:text-[var(--muted)]">
              {passo.itens.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </main>
  );
}
