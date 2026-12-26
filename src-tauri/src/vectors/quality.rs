//! Problemas de los datos: vectores vacíos, repetidos, sin normalizar o de otra dimensión.

use super::{VectorQuality, VectorTarget};
use crate::simple_db::SimpleDatabase;

impl SimpleDatabase {
    pub async fn vector_quality(
        &self,
        _target: &VectorTarget,
        _run_id: Option<&str>,
    ) -> Result<VectorQuality, String> {
        Err("Falta programar el diagnóstico.".to_string())
    }
}
