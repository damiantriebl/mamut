import { invoke } from "@tauri-apps/api/core";
import type {
  ConnectionInput,
  ConnectionProfile,
  ConnectionStatus,
  ConnectionTest,
  ProfileDetails,
} from "@/types/connection";
import type {
  BrowseRequest,
  CellValue,
  CreateIndexOptions,
  DatabaseStatistics,
  ExportFormat,
  ExportOptions,
  ExportSummary,
  Filter,
  ImportSummary,
  IndexInfo,
  QueryAnalysis,
  QueryResult,
  RowValues,
  StoredProcedureInfo,
  TableInfo,
  TableMetadata,
  TableRef,
  ViewInfo,
} from "@/types/database";
import type {
  CreateVectorIndex,
  IndexProgress,
  MapRequest,
  RecallReport,
  RecallRequest,
  SearchRequest,
  VectorIndexes,
  VectorMap,
  VectorOverview,
  VectorQuality,
  VectorSearch,
  VectorTarget,
} from "@/types/vectors";

/** Solo esquema y nombre: Rust no espera los demás campos de `TableInfo` o `ViewInfo`. */
const ref = ({ schema, name }: TableRef): TableRef => ({ schema, name });
const vectorRef = ({ table, column }: VectorTarget): VectorTarget => ({
  table: ref(table),
  column,
});

export const db = {
  // Conexiones
  listConnections: () => invoke<ConnectionProfile[]>("list_connections"),
  saveConnection: (id: string | null, details: ProfileDetails, input: ConnectionInput) =>
    invoke<ConnectionProfile>("save_connection", { id, details, input }),
  deleteConnection: (id: string) => invoke<void>("delete_connection", { id }),
  testConnection: (id: string | null, input: ConnectionInput) =>
    invoke<ConnectionTest>("test_connection", { id, input }),
  connect: (input: ConnectionInput) => invoke<ConnectionStatus>("connect_database", { input }),
  connectSaved: (id: string) => invoke<ConnectionStatus>("connect_saved", { id }),
  autoConnect: () => invoke<ConnectionStatus | null>("auto_connect"),
  disconnect: () => invoke<void>("disconnect_database"),
  status: () => invoke<ConnectionStatus>("get_connection_status"),

  // Consultas
  /** Con `runId` se la puede cancelar: todas las pestañas comparten una sola conexión. */
  execute: (query: string, runId?: string) =>
    invoke<QueryResult>("execute_query", { query, runId }),
  cancel: (runId: string) => invoke<void>("cancel_query", { runId }),
  analyze: (query: string) => invoke<QueryAnalysis>("validate_query", { query }),

  // Datos de una tabla
  browse: (request: BrowseRequest, runId?: string) =>
    invoke<QueryResult>("browse_table", {
      request: { ...request, table: ref(request.table) },
      runId,
    }),
  /** Devuelve la fila como quedó guardada, o `null` si ya no existe. */
  updateRow: (table: TableRef, key: RowValues, changes: RowValues) =>
    invoke<CellValue[] | null>("update_row", { table: ref(table), key, changes }),
  insertRow: (table: TableRef, values: RowValues) =>
    invoke<CellValue[] | null>("insert_row", { table: ref(table), values }),
  deleteRow: (table: TableRef, key: RowValues) =>
    invoke<number>("delete_row", { table: ref(table), key }),

  // Estructura
  tables: () => invoke<TableInfo[]>("get_tables"),
  tableMetadata: (table: TableRef) =>
    invoke<TableMetadata>("get_table_metadata", { table: ref(table) }),
  tableIndexes: (table: TableRef) =>
    invoke<IndexInfo[]>("get_table_indexes", { table: ref(table) }),
  views: () => invoke<ViewInfo[]>("get_views"),
  procedures: () => invoke<StoredProcedureInfo[]>("get_stored_procedures"),
  statistics: () => invoke<DatabaseStatistics>("get_database_statistics"),
  createIndex: (options: CreateIndexOptions) => invoke<void>("create_index", { options }),
  dropIndex: (schema: string, name: string) => invoke<void>("drop_index", { schema, name }),

  // Vectores. Lo que lleva `runId` puede tardar y se corta con `cancel`.
  vectorColumns: () => invoke<VectorOverview>("get_vector_columns"),
  vectorMap: (request: MapRequest, runId: string) =>
    invoke<VectorMap>("get_vector_map", {
      request: { ...request, target: vectorRef(request.target) },
      runId,
    }),
  searchVectors: (request: SearchRequest, runId?: string) =>
    invoke<VectorSearch>("search_vectors", {
      request: { ...request, target: vectorRef(request.target) },
      runId,
    }),
  vectorQuality: (target: VectorTarget, runId: string) =>
    invoke<VectorQuality>("get_vector_quality", { target: vectorRef(target), runId }),
  vectorIndexes: (target: VectorTarget, runId: string) =>
    invoke<VectorIndexes>("get_vector_indexes", { target: vectorRef(target), runId }),
  /** El SQL con el que `createVectorIndex` crea el índice, para mostrarlo antes. */
  vectorIndexSql: (options: CreateVectorIndex, runId: string) =>
    invoke<string>("get_vector_index_sql", {
      options: { ...options, target: vectorRef(options.target) },
      runId,
    }),
  createVectorIndex: (options: CreateVectorIndex, runId: string) =>
    invoke<void>("create_vector_index", {
      options: { ...options, target: vectorRef(options.target) },
      runId,
    }),
  /** `null` si no se está creando ninguno en esa tabla. */
  vectorIndexProgress: (target: VectorTarget) =>
    invoke<IndexProgress | null>("get_vector_index_progress", { target: vectorRef(target) }),
  vectorRecall: (request: RecallRequest, runId: string) =>
    invoke<RecallReport>("measure_vector_recall", {
      request: { ...request, target: vectorRef(request.target) },
      runId,
    }),

  // Archivos. Rust solo acepta rutas elegidas en estos dos diálogos.
  /** Ruta donde guardar, o `null` si se canceló. */
  pickExportPath: (defaultName: string, format: ExportFormat) =>
    invoke<string | null>("pick_export_path", { defaultName, format }),
  pickImportFile: () => invoke<string | null>("pick_import_file"),
  exportTable: (table: TableRef, filters: Filter[], options: ExportOptions) =>
    invoke<ExportSummary>("export_table", { table: ref(table), filters, options }),
  exportResult: (result: QueryResult, options: ExportOptions) =>
    invoke<ExportSummary>("export_result", { result, options }),
  importSql: (path: string) => invoke<ImportSummary>("import_sql", { path }),
};
