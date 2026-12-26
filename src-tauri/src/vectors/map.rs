//! Mapa en dos dimensiones de una muestra de filas.

use super::{MapRequest, VectorMap};
use crate::simple_db::SimpleDatabase;

impl SimpleDatabase {
    pub async fn vector_map(
        &self,
        _request: &MapRequest,
        _run_id: Option<&str>,
    ) -> Result<VectorMap, String> {
        Err("Falta programar el mapa.".to_string())
    }
}
