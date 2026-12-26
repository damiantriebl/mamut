//! Conexión para las pruebas contra un PostgreSQL real con pgvector 0.7 o posterior.
//!
//! Necesitan tres bases: `vectores` y `aparte`, cargadas con los archivos de
//! `test_data/`, y `sinext`, vacía y sin la extensión.
//! `TEST_VECTOR_URL=postgresql://postgres@127.0.0.1:5432 cargo test vectors -- --include-ignored`

use super::VectorTarget;
use crate::connections::{ConnectionInput, Connections};
use crate::simple_db::TableRef;

pub struct Fixture {
    pub app: Connections,
    _dir: tempfile::TempDir,
}

pub async fn connected(database: &str) -> Fixture {
    let server = std::env::var("TEST_VECTOR_URL").expect("definí TEST_VECTOR_URL, sin base");
    let dir = tempfile::tempdir().unwrap();
    let app =
        Connections::open(&dir.path().join("perfiles.json"), "PostgressAdmin-pruebas").unwrap();
    app.connect(&ConnectionInput {
        connection_string: Some(format!("{server}/{database}?sslmode=disable")),
        ..Default::default()
    })
    .await
    .unwrap();
    Fixture { app, _dir: dir }
}

pub fn target(table: &str, column: &str) -> VectorTarget {
    VectorTarget {
        table: TableRef {
            schema: "public".to_string(),
            name: table.to_string(),
        },
        column: column.to_string(),
    }
}
