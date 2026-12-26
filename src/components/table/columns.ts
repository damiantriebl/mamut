import type { CellValue, ColumnInfo } from "@/types/database";
import { formatJson } from "@/utils/format";
import { isVectorType, vectorProblem } from "@/utils/vector";

/** `line` es un campo de una línea; `text`, uno que conserva los saltos de línea. */
export type EditorKind = "boolean" | "enum" | "date" | "datetime" | "json" | "line" | "text";

/** Nunca llevan saltos de línea. En los demás, un campo de una línea los borraría al pegar. */
const LINE_TYPES = new Set(
  (
    "int2 int4 int8 float4 float8 numeric money oid uuid date time timetz timestamp timestamptz " +
    "interval inet cidr macaddr macaddr8 bit varbit"
  ).split(" "),
);
const TEXT_TYPES = new Set(["text", "varchar", "bpchar", "char", "name", "citext"]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** El control nativo llega a milisegundos y no conoce zonas horarias. */
const DATE_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,3})?$/;

export const isTextColumn = (column: ColumnInfo) => TEXT_TYPES.has(column.udt_name);
export const isJsonColumn = (column: ColumnInfo) =>
  column.udt_name === "json" || column.udt_name === "jsonb";

/** Las que calcula Postgres no se pueden escribir. */
export const isWritable = (column: ColumnInfo) => !column.identity_always && !column.is_generated;

/** Hay que completarla para poder insertar una fila. */
export const isRequired = (column: ColumnInfo) => !column.is_nullable && !hasDefault(column);

export const hasDefault = (column: ColumnInfo) =>
  column.is_identity || column.default_value !== null;

/** Editor que puede representar `value` sin perder nada; si no, texto. */
export function editorKind(column: ColumnInfo, value: string | null): EditorKind {
  if (column.enum_values) return "enum";
  if (column.udt_name === "bool") return "boolean";
  if (isJsonColumn(column)) return "json";
  if (column.udt_name === "date" && (!value || DATE.test(value))) return "date";
  if (column.udt_name === "timestamp" && (!value || DATE_TIME.test(value))) return "datetime";
  return LINE_TYPES.has(column.udt_name) ? "line" : "text";
}

/** "2024-01-31T15:30" -> "2024-01-31 15:30:00", como lo escribe Postgres. */
export function fromDateTimeInput(value: string): string {
  if (value === "") return "";
  const [date, time] = value.split("T");
  const seconds = time.length === 5 ? `${time}:00` : time;
  return `${date} ${seconds.includes(".") ? seconds.replace(/\.?0+$/, "") : seconds}`;
}

export const toDateTimeInput = (value: string) => value.replace(" ", "T");

/** Texto con el que arranca el editor. */
export function toDraft(column: ColumnInfo, value: CellValue): string | null {
  if (value === null) return null;
  return isJsonColumn(column) ? formatJson(String(value)) : String(value);
}

/** Lo que se guarda. Un `textarea` convierte los saltos CRLF en LF: se restauran. */
export function fromDraft(original: CellValue, draft: string | null): string | null {
  if (draft === null || typeof original !== "string" || !original.includes("\r\n")) return draft;
  return draft.replace(/\r?\n/g, "\r\n");
}

export function isSameValue(column: ColumnInfo, original: CellValue, next: string | null) {
  if (original === null || next === null) return original === next;
  if (isJsonColumn(column)) return formatJson(String(original)) === formatJson(next);
  return String(original) === next;
}

/** Problema que se puede avisar sin preguntarle a la base, o `null`. */
export function validateDraft(column: ColumnInfo, draft: string | null): string | null {
  if (draft === null) return column.is_nullable ? null : "Esta columna no admite NULL.";
  if (draft === "" && !isTextColumn(column)) {
    return column.is_nullable ? "Escribí un valor o elegí NULL." : "Escribí un valor.";
  }
  if (isJsonColumn(column)) {
    try {
      JSON.parse(draft);
    } catch {
      return "El JSON no es válido. Revisá comillas, comas y llaves.";
    }
  }
  if (isVectorType(column.udt_name)) {
    return vectorProblem(draft, column.udt_name, column.data_type);
  }
  return null;
}
