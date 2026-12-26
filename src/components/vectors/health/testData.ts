import type {
  RecallReport,
  VectorColumn,
  VectorIndex,
  VectorIndexes,
  VectorQuality,
} from "@/types/vectors";

export const COLUMN: VectorColumn = {
  table: { schema: "public", name: "documentos" },
  column: "embedding",
  type: "vector",
  dimensions: 384,
  relation: "table",
  row_count: 20_000,
  indexed: true,
};

/** Sin problemas. */
export const QUALITY: VectorQuality = {
  total: 20_000,
  analyzed: 20_000,
  sampled: false,
  nulls: 0,
  zeros: 0,
  duplicates: { extra_rows: 0, groups: [] },
  dimensions: [{ dimensions: 384, rows: 20_000 }],
  norms: {
    min: 1,
    max: 1,
    mean: 1,
    normalized: true,
    histogram: [{ from: 1, to: 1, rows: 20_000 }],
  },
};

export const INDEX: VectorIndex = {
  schema: "public",
  name: "documentos_embedding_idx",
  method: "hnsw",
  metric: "cosine",
  stored_as: "vector",
  expression: "embedding",
  predicate: null,
  m: 16,
  ef_construction: 64,
  lists: null,
  size_bytes: 40 * 1024 * 1024,
  scans: 1240,
  valid: true,
  definition:
    "CREATE INDEX documentos_embedding_idx ON public.documentos USING hnsw (embedding vector_cosine_ops)",
};

export const INDEXES: VectorIndexes = {
  indexes: [],
  options: [
    { method: "hnsw", stored_as: "vector", metrics: ["cosine", "l2", "inner_product", "l1"] },
    { method: "hnsw", stored_as: "halfvec", metrics: ["cosine", "l2", "inner_product", "l1"] },
    { method: "ivfflat", stored_as: "vector", metrics: ["cosine", "l2", "inner_product"] },
  ],
  note: null,
  dimensions: 384,
  suggested_lists: 20,
};

export const REPORT: RecallReport = {
  parameter: "hnsw.ef_search",
  current_value: 40,
  queries: 20,
  exact_ms: 48.3,
  points: [
    { value: 20, recall: 0.82, average_ms: 1.24 },
    { value: 40, recall: 0.91, average_ms: 2.1 },
    { value: 100, recall: 0.99, average_ms: 5.8 },
    { value: 200, recall: 1, average_ms: 9.7 },
    { value: 400, recall: 1, average_ms: 18.2 },
  ],
};
