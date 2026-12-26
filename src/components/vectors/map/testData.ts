import type { ColumnInfo, TableMetadata } from "@/types/database";
import type { MapPoint, VectorColumn, VectorMap, VectorSearch } from "@/types/vectors";

export const info = (
  name: string,
  udt_name: string,
  extra: Partial<ColumnInfo> = {},
): ColumnInfo => ({
  name,
  data_type: udt_name,
  udt_name,
  is_nullable: true,
  default_value: null,
  is_identity: false,
  identity_always: false,
  is_generated: false,
  is_primary_key: false,
  is_foreign_key: false,
  enum_values: null,
  ...extra,
});

export const metadata: TableMetadata = {
  columns: [
    info("id", "int4", { is_primary_key: true }),
    info("titulo", "text"),
    info("categoria", "text"),
    info("puntaje", "numeric"),
    info("embedding", "vector"),
  ],
  foreign_keys: [],
};

export const column: VectorColumn = {
  table: { schema: "public", name: "documentos" },
  column: "embedding",
  type: "vector",
  dimensions: 384,
  relation: "table",
  row_count: 20000,
  indexed: false,
};

export const point = (id: number, x: number, y: number, color = "ventas"): MapPoint => ({
  x,
  y,
  key: { id },
  label: `Documento ${id}`,
  color,
});

/** Una cruz: el 1 en el centro y los demás alrededor. */
export const cross = [
  point(1, 0, 0),
  point(2, 10, 0),
  point(3, -10, 0, "soporte"),
  point(4, 0, 10, "soporte"),
  point(5, 0, -10),
];

export const map = (points: MapPoint[], extra: Partial<VectorMap> = {}): VectorMap => ({
  points,
  total: points.length,
  nulls: 0,
  other_dimensions: 0,
  dimensions: 384,
  explained: null,
  ...extra,
});

/** Las filas parecidas que devuelve la base, con su distancia. */
export const search = (
  rows: [id: number, distance: number | null][],
  extra: Partial<VectorSearch> = {},
): VectorSearch => ({
  result: {
    columns: ["id", "titulo", "categoria", "puntaje"],
    column_types: ["int4", "text", "text", "numeric"],
    rows: rows.map(([id]) => [id, `Documento ${id}`, "ventas", 1]),
    row_count: rows.length,
    truncated: false,
    rows_affected: 0,
    execution_time_ms: 1,
    query_type: "SELECT",
    pagination: null,
  },
  distances: rows.map(([, distance]) => distance),
  keys: rows.map(([id]) => ({ id })),
  index: null,
  elapsed_ms: 1,
  sql: "SELECT",
  dimensions: 384,
  exact: null,
  ...extra,
});
