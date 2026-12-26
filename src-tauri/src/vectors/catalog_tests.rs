use super::super::testing::{connected, target};
use super::*;
use crate::simple_db::CANCELLED;
use std::time::{Duration, Instant};

async fn resolve(app: &crate::connections::Connections, table: &str, column: &str) -> Resolved {
    let target = target(table, column);
    app.db
        .operate(Purpose::Read, async |client| {
            Resolved::load(client, &target).await
        })
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn lists_every_vector_column() {
    let test = connected("vectores").await;
    let overview = test.app.db.vector_columns().await.unwrap();
    assert!(overview.extension.is_some());
    let found: Vec<_> = overview
        .columns
        .iter()
        // Otras pruebas crean las suyas en otros esquemas.
        .filter(|c| c.table.schema == "public")
        .map(|c| {
            (
                c.table.name.as_str(),
                c.column.as_str(),
                c.kind,
                c.dimensions,
            )
        })
        .collect();
    for expected in [
        ("documentos", "embedding", VectorType::Vector, Some(384)),
        ("mezclada", "embedding", VectorType::Vector, None),
        ("medias", "embedding", VectorType::Halfvec, Some(64)),
        ("ralas", "embedding", VectorType::Sparsevec, Some(1000)),
        ("binarias", "huella", VectorType::Bit, Some(64)),
        ("Raro \"nombre\"", "Mi Vector", VectorType::Vector, Some(4)),
        ("puntos_vista", "v", VectorType::Vector, Some(3)),
    ] {
        assert!(found.contains(&expected), "{expected:?} en {found:?}");
    }
    let view = overview
        .columns
        .iter()
        .find(|c| c.table.name == "puntos_vista")
        .unwrap();
    assert_eq!(view.relation, RelationKind::View);
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn works_when_the_extension_lives_in_another_schema_or_is_missing() {
    let test = connected("aparte").await;
    let overview = test.app.db.vector_columns().await.unwrap();
    assert_eq!(overview.extension.unwrap().schema, "extensions");
    let notes = overview
        .columns
        .iter()
        // Otras pruebas crean a la vez su propia "notas" en un esquema temporal.
        .find(|c| c.table.schema == "public" && c.table.name == "notas")
        .unwrap();
    assert!(notes.indexed);
    let notes = resolve(&test.app, "notas", "embedding").await;
    assert_eq!(
        notes.operator(Metric::Cosine),
        "OPERATOR(\"extensions\".<=>)"
    );

    let test = connected("sinext").await;
    let overview = test.app.db.vector_columns().await.unwrap();
    assert!(overview.extension.is_none() && overview.columns.is_empty());
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn knows_the_working_dimension_and_how_to_find_a_row() {
    let test = connected("vectores").await;
    for (table, column, dimensions, key) in [
        ("mezclada", "embedding", Some(16), vec!["id"]),
        ("documentos", "embedding", Some(384), vec!["id"]),
        ("vacia", "embedding", Some(16), vec!["id"]),
        ("sin_clave", "embedding", Some(16), vec!["tableoid", "ctid"]),
        ("puntos_vista", "v", Some(3), vec![]),
        (
            "Raro \"nombre\"",
            "Mi Vector",
            Some(4),
            vec!["Id X", "otra parte"],
        ),
    ] {
        let resolved = resolve(&test.app, table, column).await;
        let found = test
            .app
            .db
            .operate(Purpose::Read, async |client| {
                resolved.dimensions(client).await
            })
            .await
            .unwrap();
        assert_eq!(found, dimensions, "{table}");
        assert_eq!(resolved.key_columns(), key, "{table}");
    }
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn measures_a_sparse_vector_also_before_version_1() {
    let test = connected("vectores").await;
    let mut resolved = resolve(&test.app, "ralas", "embedding").await;
    resolved.column.dimensions = None;
    for (version, uses_function) in [("1.0.0", true), ("0.8.0", false)] {
        resolved.extension.version = version.to_string();
        assert_eq!(resolved.size().contains("vector_dims"), uses_function);
        let found = test
            .app
            .db
            .operate(Purpose::Read, async |client| {
                resolved.dimensions(client).await
            })
            .await
            .unwrap();
        assert_eq!(found, Some(1000), "{version}");
    }
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn a_long_job_stops_as_soon_as_it_is_cancelled() {
    let test = connected("vectores").await;
    let db = &test.app.db;
    let start = Instant::now();
    let (result, ()) = tokio::join!(
        db.separately(Some("larga"), |session| async move {
            query_text(&session, "SELECT pg_sleep(30)")
                .await
                .map(|_| ())
        }),
        async {
            tokio::time::sleep(Duration::from_millis(500)).await;
            db.cancel_query("larga").await.unwrap();
        }
    );
    assert!(result.unwrap_err().starts_with(CANCELLED));
    assert!(start.elapsed() < Duration::from_secs(5));
}
