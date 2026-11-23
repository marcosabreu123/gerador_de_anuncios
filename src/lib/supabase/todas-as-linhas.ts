// O Supabase devolve no máximo 1000 linhas por consulta (o "max rows" da API) e corta
// o resto sem erro. Para somar um mês inteiro, com 20 a 50 clientes, a consulta vai em
// páginas: o custo e as artes do mês passam disso, e o painel mostraria menos do que
// houve sem avisar ninguém.
//
// A consulta precisa de uma ordem fixa (por id, por exemplo), senão uma linha pode
// cair em duas páginas, ou em nenhuma.
const PAGINA = 1000;

export async function todasAsLinhas<T>(
  pagina: (de: number, ate: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  // Teto de segurança: uma consulta errada não pode ficar paginando para sempre.
  maximo = 100_000,
): Promise<{ data: T[]; error: unknown }> {
  const linhas: T[] = [];
  for (let de = 0; de < maximo; de += PAGINA) {
    const { data, error } = await pagina(de, de + PAGINA - 1);
    if (error) return { data: linhas, error };
    linhas.push(...(data ?? []));
    if (!data || data.length < PAGINA) break;
  }
  return { data: linhas, error: null };
}
