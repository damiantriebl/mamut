import type { CellValue, Filter, QueryResult, RowValues, TableRef } from "@/types/database";

export type VectorType = "vector" | "halfvec" | "sparsevec" | "bit";
export type Metric = "cosine" | "l2" | "inner_product" | "l1" | "hamming" | "jaccard";
export type IndexMethod = "hnsw" | "ivfflat";

export interface VectorTarget {
  table: TableRef;
  column: string;
}

export interface VectorColumn extends VectorTarget {
  type: VectorType;
  /** `null` si se declaró sin dimensión: puede mezclar varias. */
  dimensions: number | null;
  relation: "table" | "materialized_view" | "view";
  /** Estimación del servidor; `null` si la tabla nunca se analizó. */
  row_count: number | null;
  /** Tiene al menos un índice hnsw o ivfflat. */
  indexed: boolean;
}

export interface VectorOverview {
  /** `null` si la base no tiene pgvector instalado. */
  extension: { version: string; schema: string } | null;
  columns: VectorColumn[];
}

/** `groups` es t-SNE y `linear`, PCA. */
export type MapMethod = "groups" | "linear";

export interface MapRequest {
  target: VectorTarget;
  filters: Filter[];
  sample: number;
  method: MapMethod;
  label: string | null;
  color: string | null;
}

export interface MapPoint {
  x: number;
  y: number;
  /** Clave primaria o, si la tabla no tiene, `tableoid` y `ctid`. `null` en vistas. */
  key: RowValues | null;
  /** Hasta 200 caracteres; si el texto sigue, termina en "…". */
  label: string | null;
  color: CellValue;
}

export interface VectorMap {
  points: MapPoint[];
  /** Filas que cumplen los filtros, tengan vector o no. */
  total: number;
  nulls: number;
  /** Filas de la muestra que no se dibujan porque su vector tiene otra dimensión. */
  other_dimensions: number;
  dimensions: number | null;
  /** Con `linear`, la parte de la variación (de 0 a 1) que muestra cada eje. */
  explained: [number, number] | null;
}

export type SearchSource = { kind: "row"; key: RowValues } | { kind: "vector"; text: string };

export interface SearchRequest {
  target: VectorTarget;
  source: SearchSource;
  metric: Metric;
  filters: Filter[];
  limit: number;
  /** Repite la búsqueda sin índice para saber qué se perdió. */
  compare: boolean;
}

export interface VectorSearch {
  /** Las columnas de la tabla, sin las vectoriales. La distancia va aparte. */
  result: QueryResult;
  /** Una por fila; `null` si no se puede calcular, como el coseno de un vector en cero. */
  distances: (number | null)[];
  /** Una por fila; vacío en vistas. */
  keys: RowValues[];
  /** Índice vectorial que usó Postgres; `null` si comparó todas las filas. */
  index: string | null;
  elapsed_ms: number;
  sql: string;
  dimensions: number | null;
  exact: {
    elapsed_ms: number;
    /** Cuántas de las más cercanas de verdad encontró el índice. */
    hits: number;
    expected: number;
    missing: QueryResult;
    missing_distances: (number | null)[];
    missing_keys: RowValues[];
  } | null;
}

export interface VectorQuality {
  total: number;
  /** Menos que `total` si la tabla es grande: es una muestra al azar. */
  analyzed: number;
  sampled: boolean;
  /** Los conteos que siguen son sobre las filas miradas. */
  nulls: number;
  zeros: number;
  duplicates: {
    /** Filas que sobran: con tres copias iguales, sobran dos. */
    extra_rows: number;
    groups: { rows: number; key: RowValues | null }[];
  };
  dimensions: { dimensions: number; rows: number }[];
  norms: {
    min: number;
    max: number;
    mean: number;
    normalized: boolean;
    histogram: { from: number; to: number; rows: number }[];
  } | null;
}

export interface VectorIndex {
  schema: string;
  name: string;
  method: IndexMethod;
  metric: Metric;
  /** Una columna `vector` puede indexarse como `halfvec`. */
  stored_as: VectorType;
  expression: string;
  predicate: string | null;
  m: number | null;
  ef_construction: number | null;
  lists: number | null;
  size_bytes: number;
  scans: number;
  /** `false` si quedó a medio crear: ocupa lugar y no se usa. */
  valid: boolean;
  definition: string;
}

export interface IndexOption {
  method: IndexMethod;
  stored_as: VectorType;
  metrics: Metric[];
}

export interface VectorIndexes {
  indexes: VectorIndex[];
  /** Lo que esta base admite para la columna, de más a menos recomendado. */
  options: IndexOption[];
  /** Por qué no se puede crear ninguno, o qué límite tiene la columna. */
  note: string | null;
  /** De los vectores que cubriría un índice nuevo; `null` si no se puede saber. */
  dimensions: number | null;
  suggested_lists: number;
}

export interface CreateVectorIndex {
  target: VectorTarget;
  name: string;
  method: IndexMethod;
  stored_as: VectorType;
  metric: Metric;
  /** Las que informó `VectorIndexes`. */
  dimensions: number;
  m: number | null;
  ef_construction: number | null;
  lists: number | null;
  /** Tarda más, pero la tabla sigue aceptando escrituras. */
  concurrently: boolean;
}

export interface IndexProgress {
  /** Su nombre mientras se crea; `null` si todavía no figura entre los índices. */
  index: string | null;
  /** En español, para mostrar tal cual. */
  phase: string;
  /** De 0 a 100; `null` si esta etapa no informa avance. */
  percent: number | null;
}

export interface RecallRequest {
  target: VectorTarget;
  index_schema: string;
  index_name: string;
  k: number;
  queries: number;
  /** Valores a probar de `hnsw.ef_search` o `ivfflat.probes`. */
  values: number[];
}

export interface RecallReport {
  parameter: string;
  /** El valor con el que buscan hoy las conexiones nuevas. */
  current_value: number;
  queries: number;
  exact_ms: number;
  /** `recall` va de 0 a 1. */
  points: { value: number; recall: number; average_ms: number }[];
}
