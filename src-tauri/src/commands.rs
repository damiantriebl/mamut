//! Comandos que llama la interfaz.

use crate::connection_profile::{ConnectionProfile, ProfileDetails};
use crate::connections::{ConnectionInput, ConnectionStatus, ConnectionTest, Connections};
use crate::export::{self, ExportOptions, ExportSummary, ImportSummary};
use crate::simple_db::*;
use crate::sql::{self, QueryAnalysis};
use serde_json::{Map, Value};
use std::path::PathBuf;
use tauri::State;

type App<'a> = State<'a, Connections>;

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
pub async fn disconnect_database(app: App<'_>) -> Result<(), String> {
    app.disconnect().await;
    Ok(())
}

#[tauri::command]
pub async fn get_connection_status(app: App<'_>) -> Result<ConnectionStatus, String> {
    Ok(app.status().await)
}

// ----- Consultas -----

#[tauri::command]
pub async fn execute_query(app: App<'_>, query: String) -> Result<QueryResult, String> {
    app.db.execute_query(&query).await
}

#[tauri::command]
pub fn validate_query(query: String) -> QueryAnalysis {
    sql::analyze(&query)
}

// ----- Datos de una tabla -----

#[tauri::command]
pub async fn browse_table(app: App<'_>, request: BrowseRequest) -> Result<QueryResult, String> {
    app.db.browse_table(&request).await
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
pub async fn export_table(
    app: App<'_>,
    table: TableRef,
    filters: Vec<Filter>,
    options: ExportOptions,
) -> Result<ExportSummary, String> {
    app.db.export_table(&table, &filters, &options).await
}

#[tauri::command]
pub async fn export_result(
    result: QueryResult,
    options: ExportOptions,
) -> Result<ExportSummary, String> {
    export::export_result(&result, &options)
}

#[tauri::command]
pub async fn import_sql(app: App<'_>, path: PathBuf) -> Result<ImportSummary, String> {
    app.db.import_sql(&path).await
}
