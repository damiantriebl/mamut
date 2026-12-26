import type { CellValue, RowValues } from "@/types/database";
import type { VectorSearch } from "@/types/vectors";

export interface RankedRow {
  values: CellValue[];
  distance: number | null;
  /** `null` en vistas. */
  key: RowValues | null;
  /** Está entre las más cercanas y el índice no la encontró. */
  missed: boolean;
  /** Largo de la barra, de 0 a 1. */
  bar: number;
}

/** Lo que devolvió la búsqueda y lo que se perdió el índice, de más a menos cercano. */
export function rankRows({ result, distances, keys, exact }: VectorSearch): RankedRow[] {
  const found = result.rows.map((values, i) => ({
    values,
    distance: withoutMinusZero(distances[i] ?? null),
    key: keys[i] ?? null,
    missed: false,
  }));
  const missing = (exact?.missing.rows ?? []).map((values, i) => ({
    values,
    distance: withoutMinusZero(exact?.missing_distances[i] ?? null),
    key: exact?.missing_keys[i] ?? null,
    missed: true,
  }));
  const rows = [...found, ...missing].sort((a, b) => byDistance(a.distance, b.distance));
  const bars = barLengths(rows.map((row) => row.distance));
  return rows.map((row, i) => ({ ...row, bar: bars[i] }));
}

/** El producto interno de vectores sin nada en común es -0, y se leería "-0". */
const withoutMinusZero = (distance: number | null) => (distance === null ? null : distance + 0);

function byDistance(a: number | null, b: number | null) {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  return a - b;
}

/**
 * Las barras parten de cero: el doble de largo es el doble de lejos. El producto interno
 * es negativo y no tiene un cero que signifique "igual": parten de la fila más cercana.
 */
export function barLengths(distances: (number | null)[]): number[] {
  const known = distances.filter((distance) => distance !== null);
  const from = Math.min(0, ...known);
  const to = Math.max(from, ...known);
  return distances.map((distance) =>
    distance === null || to === from ? 0 : (distance - from) / (to - from),
  );
}
