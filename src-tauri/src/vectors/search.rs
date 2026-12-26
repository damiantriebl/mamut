//! Filas más parecidas a una fila o a un vector.

use super::{SearchRequest, VectorSearch};
use crate::simple_db::SimpleDatabase;

impl SimpleDatabase {
    pub async fn search_vectors(&self, _request: &SearchRequest) -> Result<VectorSearch, String> {
        Err("Falta programar la búsqueda.".to_string())
    }
}
