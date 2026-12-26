import type { VectorColumn, VectorIndex, VectorSearch } from "@/types/vectors";

export const vectorColumn: VectorColumn = {
  table: { schema: "public", name: "documentos" },
  column: "embedding",
  type: "vector",
  dimensions: 3,
  relation: "table",
  row_count: 20000,
  indexed: true,
};

export const vectorIndex = (changes: Partial<VectorIndex> = {}): VectorIndex => ({
  schema: "public",
  name: "por_coseno",
  method: "hnsw",
  metric: "cosine",
  stored_as: "vector",
  expression: "embedding",
  predicate: null,
  m: 16,
  ef_construction: 64,
  lists: null,
  size_bytes: 1024,
  scans: 0,
  valid: true,
  definition: "CREATE INDEX",
  ...changes,
});

type Row = [id: number, distance: number | null];

const result = (rows: Row[]) => ({
  columns: ["id", "titulo"],
  column_types: ["int4", "text"],
  rows: rows.map(([id]) => [id, `título ${id}`]),
  row_count: rows.length,
  truncated: false,
  rows_affected: 0,
  execution_time_ms: 1,
  query_type: "SELECT",
  pagination: null,
});

/** Una respuesta con esas filas. Con `missing`, comparada con la búsqueda exacta. */
export function found(
  rows: Row[],
  { index = null, missing }: { index?: string | null; missing?: Row[] } = {},
): VectorSearch {
  return {
    result: result(rows),
    distances: rows.map(([, distance]) => distance),
    keys: rows.map(([id]) => ({ id })),
    index,
    elapsed_ms: 3.4,
    sql: "SELECT 1",
    dimensions: 3,
    exact: missing
      ? {
          elapsed_ms: 1250.7,
          hits: rows.length - missing.length,
          expected: rows.length,
          missing: result(missing),
          missing_distances: missing.map(([, distance]) => distance),
          missing_keys: missing.map(([id]) => ({ id })),
        }
      : null,
  };
}
