import type { CellValue, ColumnInfo, QueryResult, TableMetadata } from "@/types/database";

/** Columnas y respuestas de ejemplo para los tests de esta carpeta. */
export const column = (name: string, udt_name: string, extra: Partial<ColumnInfo> = {}) => ({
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

export const primaryKey = (name = "id", udt_name = "int4") =>
  column(name, udt_name, { is_primary_key: true, is_nullable: false });

export const page = (
  { columns }: TableMetadata,
  rows: CellValue[][],
  pagination: { page?: number; size?: number; total?: number } = {},
): QueryResult => {
  const { page: current = 1, size = 50, total = rows.length } = pagination;
  return {
    columns: columns.map((c) => c.name),
    column_types: columns.map((c) => c.udt_name),
    rows,
    row_count: rows.length,
    truncated: false,
    rows_affected: 0,
    execution_time_ms: 1,
    query_type: "SELECT",
    pagination: {
      current_page: current,
      page_size: size,
      total_rows: total,
      has_more: current * size < total,
    },
  };
};
