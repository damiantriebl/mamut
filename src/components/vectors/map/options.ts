import type { ColumnInfo } from "@/types/database";
import type { MapMethod, VectorTarget } from "@/types/vectors";
import { readStored, writeStored } from "@/utils/storage";

export interface MapOptions {
  /** Columna con el texto de cada punto. */
  label: string | null;
  /** Columna que da el color. */
  color: string | null;
  sample: number;
  method: MapMethod;
}

export const SAMPLES = [500, 2000, 5000];

const VECTOR_TYPES = new Set(["vector", "halfvec", "sparsevec", "bit", "varbit"]);
/** Largos o ilegibles: no dicen nada como texto de un punto. */
const OPAQUE_TYPES = new Set(["bytea", "tsvector"]);
/** Pueden ser enormes y casi nunca se repiten: no sirven para agrupar por color. */
const LONG_TYPES = new Set(["json", "jsonb", "xml"]);
const TEXT_TYPES = new Set(["text", "varchar", "bpchar", "citext", "name"]);

const CATEGORY_WORDS =
  /^(categor(ia|ias|y|ies)|tipos?|types?|kind|estado|status|state|clase|class|grupo|group|etiqueta|tag|idioma|lang|language|fuente|origen|source|seccion|section|rubro|tema|topic)$/;
/** De más a menos parecido a un título: el primero que aparezca es el que mejor nombra la fila. */
const LABEL_WORDS = [
  /^(titulos?|title|asunto|subject|encabezado|heading|headline)$/,
  /^(nombres?|name|label|pregunta|question)$/,
  /^(contenido|content|texto|text|documento|document|fragmento|chunk|cuerpo|body|mensaje|message|descripcion|description|resumen|summary)$/,
];

/** `tipoDocumento` y `Tipo_Documento` -> ["tipo", "documento"] */
const words = (name: string) =>
  name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/);

const matches = (column: ColumnInfo, pattern: RegExp) =>
  words(column.name).some((word) => pattern.test(word));

export const isVector = (column: ColumnInfo) => VECTOR_TYPES.has(column.udt_name);

export const labelColumns = (columns: ColumnInfo[]) =>
  columns.filter((c) => !isVector(c) && !OPAQUE_TYPES.has(c.udt_name));

export const colorColumns = (columns: ColumnInfo[]) =>
  labelColumns(columns).filter((c) => !LONG_TYPES.has(c.udt_name) && !c.udt_name.startsWith("_"));

function defaultColor(columns: ColumnInfo[]): string | null {
  const candidates = colorColumns(columns).filter((c) => !c.is_primary_key);
  const found =
    candidates.find((c) => c.enum_values) ??
    candidates.find((c) => matches(c, CATEGORY_WORDS)) ??
    candidates.find((c) => c.udt_name === "bool");
  return found?.name ?? null;
}

function defaultLabel(columns: ColumnInfo[], color: string | null): string | null {
  const texts = columns.filter((c) => TEXT_TYPES.has(c.udt_name) && c.name !== color);
  for (const pattern of LABEL_WORDS) {
    const found = texts.find((c) => matches(c, pattern));
    if (found) return found.name;
  }
  return texts[0]?.name ?? null;
}

const storageKey = ({ table, column }: VectorTarget) =>
  `vectors:map:${JSON.stringify([table.schema, table.name, column])}`;

export const readOptions = (target: VectorTarget) =>
  readStored<Partial<MapOptions> | null>(storageKey(target), null);

export const saveOptions = (target: VectorTarget, options: MapOptions) =>
  writeStored(storageKey(target), options);

/** Completa lo que falta o ya no vale, por ejemplo una columna que se borró. */
export function optionsFor(columns: ColumnInfo[], saved: Partial<MapOptions> | null): MapOptions {
  const pick = (value: unknown, options: ColumnInfo[], fallback: string | null) =>
    value === null || options.some((c) => c.name === value) ? (value as string | null) : fallback;
  const color = pick(saved?.color, colorColumns(columns), defaultColor(columns));
  return {
    color,
    label: pick(saved?.label, labelColumns(columns), defaultLabel(columns, color)),
    sample: SAMPLES.find((size) => size === saved?.sample) ?? 2000,
    method: saved?.method === "linear" ? "linear" : "groups",
  };
}
