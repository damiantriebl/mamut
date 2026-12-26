import type { CellValue } from "@/types/database";
import { isVectorType, vectorSummary } from "@/utils/vector";

/** Por fila: se olvidan solos cuando la grilla deja de usarla. */
const summaries = new WeakMap<CellValue[], Map<number, string>>();

/**
 * Lo que muestra la celda: un vector, resumido. Resumirlo recorre sus 18 KB, y al
 * desplazarse la misma fila se vuelve a dibujar muchas veces: se hace una sola.
 */
export function cellContent(row: CellValue[], column: number, type: string | undefined): CellValue {
  const value = row[column];
  if (typeof value !== "string" || !isVectorType(type)) return value;
  let known = summaries.get(row);
  if (!known) summaries.set(row, (known = new Map()));
  let summary = known.get(column);
  if (summary === undefined) known.set(column, (summary = vectorSummary(value, type) ?? value));
  return summary;
}
