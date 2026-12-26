//! Índices hnsw e ivfflat: los que hay, los que se pueden crear y su avance.

use super::{CreateVectorIndex, IndexProgress, VectorIndexes, VectorTarget};
use crate::simple_db::SimpleDatabase;

impl SimpleDatabase {
    pub async fn vector_indexes(&self, _target: &VectorTarget) -> Result<VectorIndexes, String> {
        Err("Falta programar los índices.".to_string())
    }

    /// El SQL que ejecuta `create_vector_index`, para mostrarlo antes.
    pub async fn vector_index_sql(&self, _options: &CreateVectorIndex) -> Result<String, String> {
        Err("Falta programar los índices.".to_string())
    }

    pub async fn create_vector_index(
        &self,
        _options: &CreateVectorIndex,
        _run_id: Option<&str>,
    ) -> Result<(), String> {
        Err("Falta programar los índices.".to_string())
    }

    /// Avance del índice que se esté creando sobre la tabla; `None` si no hay ninguno.
    pub async fn vector_index_progress(
        &self,
        _target: &VectorTarget,
    ) -> Result<Option<IndexProgress>, String> {
        Err("Falta programar los índices.".to_string())
    }
}
