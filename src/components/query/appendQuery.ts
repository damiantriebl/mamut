/** Agrega una consulta debajo de lo que ya está escrito, sin perderlo. */
export const appendQuery = (current: string, query: string) =>
  current.trim() ? `${current.trimEnd()}\n\n${query}` : query;
