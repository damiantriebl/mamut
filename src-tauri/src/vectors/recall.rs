//! Cuánto acierta un índice comparado con la búsqueda exacta.

use super::{RecallReport, RecallRequest};
use crate::simple_db::SimpleDatabase;

impl SimpleDatabase {
    pub async fn vector_recall(
        &self,
        _request: &RecallRequest,
        _run_id: Option<&str>,
    ) -> Result<RecallReport, String> {
        Err("Falta programar la medición.".to_string())
    }
}
