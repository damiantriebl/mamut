import type { Filter, RowValues } from "@/types/database";

/** Sin clave primaria la fila se ubica por su posición física, que la grilla no filtra. */
export const canOpenRow = (key: RowValues | null): key is RowValues =>
  key !== null && !("ctid" in key);

export const keyFilters = (key: RowValues): Filter[] =>
  Object.entries(key).map(([column, value]) => ({ column, operator: "=", value: String(value) }));

/** `id 482`, `pedido 7, línea 2` */
export const describeKey = (key: RowValues) =>
  "ctid" in key
    ? `fila ${key.ctid}`
    : Object.entries(key)
        .map(([column, value]) => `${column} ${value}`)
        .join(", ");
