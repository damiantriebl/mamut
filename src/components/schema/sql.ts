import type { CreateIndexOptions, TableRef, ViewInfo } from "@/types/database";

/** Las comillas conservan mayúsculas, espacios y palabras reservadas: `mi"tabla` → `"mi""tabla"`. */
export const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

export const qualified = ({ schema, name }: TableRef) =>
  `${quoteIdent(schema)}.${quoteIdent(name)}`;

export const selectSql = (table: TableRef) => `SELECT *\nFROM ${qualified(table)}\nLIMIT 100;`;

/**
 * La definición se abre como el SELECT de la vista y no como un CREATE OR REPLACE:
 * ejecutarlo le quitaría opciones como `security_invoker`, que el motor no informa.
 */
export function viewDefinitionSql(view: ViewInfo) {
  const kind = view.is_materialized ? "vista materializada" : "vista";
  // Un salto de línea en el nombre cortaría el comentario.
  const name = qualified(view).replace(/[\r\n]+/g, " ");
  return `-- Definición de la ${kind} ${name}\n${view.definition.trim()}\n`;
}

/** El SQL que arma el motor, para mostrarlo antes de ejecutarlo. */
export function createIndexSql(options: CreateIndexOptions) {
  const unique = options.is_unique ? "UNIQUE " : "";
  const columns = options.columns.map(quoteIdent).join(", ");
  const where = options.where_clause ? `\nWHERE ${options.where_clause}` : "";
  return `CREATE ${unique}INDEX ${quoteIdent(options.name)}\nON ${qualified(options.table)} USING ${options.index_type} (${columns})${where}`;
}

/** Postgres recorta los nombres a 63 bytes. */
const MAX_NAME_BYTES = 63;

/** "clientes_apellido_nombre_idx", como los nombra Postgres. */
export function suggestIndexName(table: string, columns: string[]) {
  const suffix = "_idx";
  const bytes = new TextEncoder().encode([table, ...columns].join("_"));
  const room = bytes.slice(0, MAX_NAME_BYTES - suffix.length);
  // Si el corte parte una letra acentuada, lo que sobra se descarta.
  return new TextDecoder().decode(room).replace(/[\uFFFD_]+$/, "") + suffix;
}
