//! Comandos que llama la interfaz.

use crate::chosen_files::{self, ChosenFiles};
use crate::connection_profile::{ConnectionProfile, ProfileDetails};
use crate::connections::{ConnectionInput, ConnectionStatus, ConnectionTest, Connections};
use crate::export::{self, ExportOptions, ExportSummary, Format, ImportSummary};
use crate::simple_db::*;
use crate::sql::{self, QueryAnalysis};
use crate::vectors::*;
use serde_json::{Map, Value};
use std::path::PathBuf;
use tauri::{State, Window};

type App<'a> = State<'a, Connections>;
type Files<'a> = State<'a, ChosenFiles>;

// ----- Conexiones -----

#[tauri::command]
pub fn list_connections(app: App) -> Vec<ConnectionProfile> {
    app.list()
}

#[tauri::command]
pub fn save_connection(
    app: App,
    id: Option<String>,
    details: ProfileDetails,
    input: ConnectionInput,
) -> Result<ConnectionProfile, String> {
    app.save(id.as_deref(), details, &input)
}

#[tauri::command]
pub fn delete_connection(app: App, id: String) -> Result<(), String> {
    app.delete(&id)
}

#[tauri::command]
pub async fn test_connection(
    app: App<'_>,
    id: Option<String>,
    input: ConnectionInput,
) -> Result<ConnectionTest, String> {
    app.test(id.as_deref(), &input).await
}

#[tauri::command]
pub async fn connect_database(
    app: App<'_>,
    input: ConnectionInput,
) -> Result<ConnectionStatus, String> {
    app.connect(&input).await
}

#[tauri::command]
pub async fn connect_saved(app: App<'_>, id: String) -> Result<ConnectionStatus, String> {
    app.connect_saved(&id).await
}

#[tauri::command]
pub async fn auto_connect(app: App<'_>) -> Result<Option<ConnectionStatus>, String> {
    app.auto_connect().await
}

#[tauri::command]
pub fn disconnect_database(app: App) {
    app.disconnect();
}

#[tauri::command]
pub fn get_connection_status(app: App) -> ConnectionStatus {
    app.status()
}

// ----- Consultas -----

#[tauri::command]
pub async fn execute_query(
    app: App<'_>,
    query: String,
    run_id: Option<String>,
) -> Result<QueryResult, String> {
    app.db.execute_query(&query, run_id.as_deref()).await
}

#[tauri::command]
pub async fn cancel_query(app: App<'_>, run_id: String) -> Result<(), String> {
    app.db.cancel_query(&run_id).await
}

#[tauri::command]
pub fn validate_query(query: String) -> QueryAnalysis {
    sql::analyze(&query)
}

// ----- Datos de una tabla -----

#[tauri::command]
pub async fn browse_table(
    app: App<'_>,
    request: BrowseRequest,
    run_id: Option<String>,
) -> Result<QueryResult, String> {
    app.db.browse_table(&request, run_id.as_deref()).await
}

#[tauri::command]
pub async fn update_row(
    app: App<'_>,
    table: TableRef,
    key: Map<String, Value>,
    changes: Map<String, Value>,
) -> Result<Option<Vec<Value>>, String> {
    app.db.update_row(&table, &key, &changes).await
}

#[tauri::command]
pub async fn insert_row(
    app: App<'_>,
    table: TableRef,
    values: Map<String, Value>,
) -> Result<Option<Vec<Value>>, String> {
    app.db.insert_row(&table, &values).await
}

#[tauri::command]
pub async fn delete_row(
    app: App<'_>,
    table: TableRef,
    key: Map<String, Value>,
) -> Result<u64, String> {
    app.db.delete_row(&table, &key).await
}

// ----- Estructura -----

#[tauri::command]
pub async fn get_tables(app: App<'_>) -> Result<Vec<TableInfo>, String> {
    app.db.get_tables().await
}

#[tauri::command]
pub async fn get_table_metadata(app: App<'_>, table: TableRef) -> Result<TableMetadata, String> {
    app.db.get_table_metadata(&table).await
}

#[tauri::command]
pub async fn get_table_indexes(app: App<'_>, table: TableRef) -> Result<Vec<IndexInfo>, String> {
    app.db.get_table_indexes(&table).await
}

#[tauri::command]
pub async fn get_views(app: App<'_>) -> Result<Vec<ViewInfo>, String> {
    app.db.get_views().await
}

#[tauri::command]
pub async fn get_stored_procedures(app: App<'_>) -> Result<Vec<StoredProcedureInfo>, String> {
    app.db.get_stored_procedures().await
}

#[tauri::command]
pub async fn get_database_statistics(app: App<'_>) -> Result<DatabaseStatistics, String> {
    app.db.get_statistics().await
}

#[tauri::command]
pub async fn create_index(app: App<'_>, options: CreateIndexOptions) -> Result<(), String> {
    app.db.create_index(&options).await
}

#[tauri::command]
pub async fn drop_index(app: App<'_>, schema: String, name: String) -> Result<(), String> {
    app.db.drop_index(&schema, &name).await
}

// ----- Archivos -----

#[tauri::command]
pub async fn pick_export_path(
    window: Window,
    files: Files<'_>,
    default_name: String,
    format: Format,
) -> Result<Option<String>, String> {
    chosen_files::pick_export_path(&window, &files, &default_name, format).await
}

#[tauri::command]
pub async fn pick_import_file(window: Window, files: Files<'_>) -> Result<Option<String>, String> {
    chosen_files::pick_import_file(&window, &files).await
}

#[tauri::command]
pub async fn export_table(
    app: App<'_>,
    files: Files<'_>,
    table: TableRef,
    filters: Vec<Filter>,
    mut options: ExportOptions,
) -> Result<ExportSummary, String> {
    let file = files.exports.claim(&options.path)?;
    options.path = file.path().to_path_buf();
    let summary = app.db.export_table(&table, &filters, &options).await?;
    file.complete();
    Ok(summary)
}

#[tauri::command]
pub async fn export_result(
    files: Files<'_>,
    result: QueryResult,
    mut options: ExportOptions,
) -> Result<ExportSummary, String> {
    let file = files.exports.claim(&options.path)?;
    options.path = file.path().to_path_buf();
    let summary = export::export_result(&result, &options)?;
    file.complete();
    Ok(summary)
}

#[tauri::command]
pub async fn import_sql(
    app: App<'_>,
    files: Files<'_>,
    path: PathBuf,
) -> Result<ImportSummary, String> {
    let file = files.imports.claim(&path)?;
    let summary = app.db.import_sql(file.path()).await?;
    file.complete();
    Ok(summary)
}

// ----- Vectores -----

#[tauri::command]
pub async fn get_vector_columns(
    app: App<'_>,
) -> Result<VectorOverview, String> {
    app.db.vector_columns().await
}

#[tauri::command]
pub async fn get_vector_map(
    app: App<'_>,
    request: MapRequest,
    run_id: Option<String>,
) -> Result<VectorMap, String> {
    app.db.vector_map(&request, run_id.as_deref()).await
}

#[tauri::command]
pub async fn search_vectors(
    app: App<'_>,
    request: SearchRequest,
    run_id: Option<String>,
) -> Result<VectorSearch, String> {
    app.db.search_vectors(&request, run_id.as_deref()).await
}

#[tauri::command]
pub async fn get_vector_quality(
    app: App<'_>,
    target: VectorTarget,
    run_id: Option<String>,
) -> Result<VectorQuality, String> {
    app.db.vector_quality(&target, run_id.as_deref()).await
}

#[tauri::command]
pub async fn get_vector_indexes(
    app: App<'_>,
    target: VectorTarget,
    run_id: Option<String>,
) -> Result<VectorIndexes, String> {
    app.db.vector_indexes(&target, run_id.as_deref()).await
}

#[tauri::command]
pub async fn get_vector_index_sql(
    app: App<'_>,
    options: CreateVectorIndex,
    run_id: Option<String>,
) -> Result<String, String> {
    app.db.vector_index_sql(&options, run_id.as_deref()).await
}

#[tauri::command]
pub async fn create_vector_index(
    app: App<'_>,
    options: CreateVectorIndex,
    run_id: Option<String>,
) -> Result<(), String> {
    app.db.create_vector_index(&options, run_id.as_deref()).await
}

#[tauri::command]
pub async fn get_vector_index_progress(
    app: App<'_>,
    target: VectorTarget,
) -> Result<Option<IndexProgress>, String> {
    app.db.vector_index_progress(&target).await
}

#[tauri::command]
pub async fn measure_vector_recall(
    app: App<'_>,
    request: RecallRequest,
    run_id: Option<String>,
) -> Result<RecallReport, String> {
    app.db.vector_recall(&request, run_id.as_deref()).await
}
