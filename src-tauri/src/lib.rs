mod chosen_files;
mod commands;
mod connection_profile;
mod connection_profile_store;
mod connections;
mod credential_vault;
mod export;
#[cfg(test)]
mod integration_tests;
mod session;
mod simple_db;
mod sql;
mod vectors;

use chosen_files::ChosenFiles;
use connections::Connections;
use tauri::Manager;

/// Nombre con el que se guardan las contraseñas en el sistema.
const VAULT_SERVICE: &str = "PostgressAdmin";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    env_logger::init();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .setup(|app| {
            let profiles = app.path().app_data_dir()?.join("connection_profiles.json");
            app.manage(Connections::open(&profiles, VAULT_SERVICE)?);
            app.manage(ChosenFiles::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_connections,
            commands::save_connection,
            commands::delete_connection,
            commands::test_connection,
            commands::connect_database,
            commands::connect_saved,
            commands::auto_connect,
            commands::disconnect_database,
            commands::get_connection_status,
            commands::execute_query,
            commands::cancel_query,
            commands::validate_query,
            commands::browse_table,
            commands::update_row,
            commands::insert_row,
            commands::delete_row,
            commands::get_tables,
            commands::get_table_metadata,
            commands::get_table_indexes,
            commands::get_views,
            commands::get_stored_procedures,
            commands::get_database_statistics,
            commands::create_index,
            commands::drop_index,
            commands::pick_export_path,
            commands::pick_import_file,
            commands::export_table,
            commands::export_result,
            commands::import_sql,
            commands::get_vector_columns,
            commands::get_vector_map,
            commands::search_vectors,
            commands::get_vector_quality,
            commands::get_vector_indexes,
            commands::get_vector_index_sql,
            commands::create_vector_index,
            commands::get_vector_index_progress,
            commands::measure_vector_recall,
        ])
        .run(tauri::generate_context!())
        .expect("no se pudo iniciar la aplicación");
}
