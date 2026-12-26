import type { CellValue } from "@/types/database";
import { cellContent } from "./cellContent";

export const ROW_HEIGHT = 28;
export const HEADER_HEIGHT = 40;
export const ACTIONS_WIDTH = 40;

const OVERSCAN = 10;
const CHAR_WIDTH = 7.3;
const MIN_WIDTH = 48;
const MAX_INITIAL_WIDTH = 340;
/** Filas que se miran para calcular el ancho inicial de cada columna. */
const SAMPLE = 100;

const NUMERIC_TYPES = new Set([
  "int2",
  "int4",
  "int8",
  "float4",
  "float8",
  "numeric",
  "money",
  "oid",
]);

export const isNumeric = (type: string | undefined, value: CellValue) =>
  type === undefined ? typeof value === "number" : NUMERIC_TYPES.has(type);

/** Filas a dibujar: las visibles y unas pocas de margen para que el scroll no muestre huecos. */
export function visibleRange(firstVisible: number, viewportHeight: number, rowCount: number) {
  const visible = Math.ceil(viewportHeight / ROW_HEIGHT);
  const first = Math.max(0, Math.min(firstVisible, rowCount - visible));
  return {
    start: Math.max(0, first - OVERSCAN),
    end: Math.min(rowCount, first + visible + OVERSCAN),
  };
}

/** Columnas que entran en la vista. Sin ancho medido (`Infinity`), todas. */
export function visibleColumns(widths: number[], scrollLeft: number, viewportWidth: number) {
  let start = 0;
  let left = 0;
  while (start < widths.length - 1 && left + widths[start] <= scrollLeft) left += widths[start++];
  let end = start;
  while (end < widths.length && left < scrollLeft + viewportWidth) left += widths[end++];
  return { start: Math.max(0, start - 1), end: Math.min(widths.length, end + 1) };
}

/** Las posiciones de `start` a `end` y además `extra`, en orden. */
export function withExtra(start: number, end: number, extra: number | null) {
  const range = Array.from({ length: end - start }, (_, i) => start + i);
  if (extra === null || extra < 0 || (extra >= start && extra < end)) return range;
  return extra < start ? [extra, ...range] : [...range, extra];
}

/** Scroll mínimo para que se vea entero un tramo de una fila o de una columna. */
export function scrollToReveal(scroll: number, viewport: number, start: number, size: number) {
  if (start < scroll) return start;
  return Math.max(scroll, Math.min(start, start + size - viewport));
}

export function initialWidth(
  name: string,
  type: string | undefined,
  rows: CellValue[][],
  column: number,
) {
  // Al nombre se le suma el lugar de los íconos de clave y de orden.
  let longest = Math.max(name.length + 5, type?.length ?? 0);
  for (const row of rows.slice(0, SAMPLE)) {
    longest = Math.max(longest, String(cellContent(row, column, type)).length);
  }
  return Math.round(Math.min(MAX_INITIAL_WIDTH, longest * CHAR_WIDTH + 18));
}

export const clampWidth = (width: number) => Math.max(MIN_WIDTH, Math.round(width));
