export type CellValue = string | number | boolean | null;

export interface TableRef {
  schema: string;
  name: string;
}

export interface Pagination {
  current_page: number;
  page_size: number;
  total_rows: number;
  has_more: boolean;
}

export interface QueryResult {
  columns: string[];
  /** Vacío cuando se ejecutaron varias sentencias juntas. */
  column_types: string[];
  rows: CellValue[][];
  /** Filas que devolvió la consulta, aunque `rows` esté recortado. */
  row_count: number;
  truncated: boolean;
  rows_affected: number;
  execution_time_ms: number;
  query_type: string;
  pagination: Pagination | null;
}

export interface QueryAnalysis {
  query_type: string;
  is_write: boolean;
  is_destructive: boolean;
  warnings: string[];
}

export type FilterOperator =
  | "="
  | "<>"
  | ">"
  | "<"
  | ">="
  | "<="
  | "CONTAINS"
  | "LIKE"
  | "ILIKE"
  | "IS NULL"
  | "IS NOT NULL";

export interface Filter {
  column: string;
  operator: FilterOperator;
  value: string;
}

export interface Sort {
  column: string;
  descending: boolean;
}

export interface BrowseRequest {
  table: TableRef;
  filters: Filter[];
  order_by: string | null;
  descending: boolean;
  page: number;
  page_size: number;
}

export interface TableInfo extends TableRef {
  /** Estimación del servidor; `null` si la tabla nunca se analizó. */
  row_count: number | null;
}

export interface ColumnInfo {
  name: string;
  data_type: string;
  udt_name: string;
  is_nullable: boolean;
  default_value: string | null;
  is_identity: boolean;
  identity_always: boolean;
  is_generated: boolean;
  is_primary_key: boolean;
  is_foreign_key: boolean;
  enum_values: string[] | null;
}

export interface ForeignKeyInfo {
  name: string;
  columns: string[];
  referenced_schema: string;
  referenced_table: string;
  referenced_columns: string[];
}

export interface TableMetadata {
  columns: ColumnInfo[];
  foreign_keys: ForeignKeyInfo[];
}

export interface IndexInfo {
  name: string;
  table_name: string;
  schema_name: string;
  columns: string[];
  is_unique: boolean;
  is_primary: boolean;
  index_type: string;
  definition: string;
  size_bytes: number | null;
}

export interface ViewInfo extends TableRef {
  definition: string;
  is_materialized: boolean;
  size_bytes: number | null;
}

export interface StoredProcedureInfo {
  name: string;
  schema: string;
  language: string;
  is_procedure: boolean;
  return_type: string | null;
  arguments: string;
  definition: string;
}

export interface DatabaseStatistics {
  database_size: number;
  table_count: number;
  index_count: number;
  schema_count: number;
}

export interface CreateIndexOptions {
  name: string;
  table: TableRef;
  columns: string[];
  is_unique: boolean;
  index_type: string;
  where_clause: string | null;
}

export type ExportFormat = "csv" | "json" | "sql_insert" | "sql_seed" | "sql_backup";

export interface ExportOptions {
  format: ExportFormat;
  path: string;
  include_headers: boolean;
  pretty_json: boolean;
}

export interface ExportSummary {
  path: string;
  rows: number;
  size_bytes: number;
}

export interface ImportSummary {
  statements: number;
  rows_affected: number;
  execution_time_ms: number;
}

export type RowValues = Record<string, CellValue>;
