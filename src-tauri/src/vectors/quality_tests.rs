use super::super::indexes::integration::Scratch;
use super::super::testing::{connected, target};
use super::*;
use crate::session::Purpose;
use crate::simple_db::CANCELLED;
use serde_json::json;
use std::time::{Duration, Instant};

fn groups(quality: &VectorQuality) -> Vec<(i64, Value)> {
    quality
        .duplicates
        .groups
        .iter()
        .map(|g| (g.rows, json!(g.key)))
        .collect()
}

fn dimensions(quality: &VectorQuality) -> Vec<(i32, i64)> {
    let counts = quality.dimensions.iter();
    counts.map(|d| (d.dimensions, d.rows)).collect()
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn counts_the_problems_of_a_big_table() {
    let test = connected("vectores").await;
    let quality = test
        .app
        .db
        .vector_quality(&target("documentos", "embedding"), Some("calidad"))
        .await
        .unwrap();
    assert_eq!((quality.total, quality.analyzed), (20_000, 20_000));
    assert!(!quality.sampled);
    assert_eq!((quality.nulls, quality.zeros), (312, 4));
    // Sobran las 100 copias del 1000 y tres de los cuatro vectores en cero.
    assert_eq!(quality.duplicates.extra_rows, 103);
    assert_eq!(
        groups(&quality),
        [(101, json!({ "id": 401 })), (4, json!({ "id": 313 }))]
    );
    assert_eq!(dimensions(&quality), [(384, 19_688)]);
    let norms = quality.norms.unwrap();
    assert!(norms.normalized);
    assert!((norms.mean - 1.0).abs() < 1e-3);
    assert_eq!(norms.histogram.len(), 1);
    assert_eq!(norms.histogram[0].rows, 19_684);
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn describes_every_type_and_shape_of_table() {
    let test = connected("vectores").await;
    let db = &test.app.db;
    for (table, column, total, dims) in [
        ("medias", "embedding", 1000, vec![(64, 1000)]),
        ("ralas", "embedding", 1000, vec![(1000, 1000)]),
        ("grandes", "embedding", 400, vec![(3072, 400)]),
        ("mezclada", "embedding", 1000, vec![(16, 900), (8, 100)]),
        ("sin_clave", "embedding", 500, vec![(16, 500)]),
        ("Raro \"nombre\"", "Mi Vector", 50, vec![(4, 50)]),
        ("puntos", "v", 7, vec![(3, 6)]),
        ("puntos_vista", "v", 7, vec![(3, 6)]),
    ] {
        let quality = db
            .vector_quality(&target(table, column), None)
            .await
            .unwrap_or_else(|e| panic!("{table}: {e}"));
        assert_eq!((quality.total, quality.analyzed), (total, total), "{table}");
        assert_eq!(dimensions(&quality), dims, "{table}");
        assert_eq!(quality.duplicates.extra_rows, 0, "{table}");
        assert!(quality.duplicates.groups.is_empty(), "{table}");
        let norms = quality.norms.unwrap();
        assert!(!norms.normalized, "{table}");
        assert_eq!(norms.histogram.len(), BINS, "{table}");
        let drawn: i64 = norms.histogram.iter().map(|b| b.rows).sum();
        assert_eq!(drawn, total - quality.nulls - quality.zeros, "{table}");
        assert_eq!(norms.histogram[0].from, norms.min, "{table}");
        assert!(norms.histogram[0].rows > 0, "{table}");
        assert!(norms.histogram[BINS - 1].rows > 0, "{table}");
    }

    // Medidas a mano: 1, 1, 1, √0,82 y 2, más uno en cero y uno en NULL.
    let points = db
        .vector_quality(&target("puntos", "v"), None)
        .await
        .unwrap();
    assert_eq!((points.nulls, points.zeros), (1, 1));
    let norms = points.norms.unwrap();
    assert!((norms.min - 0.82_f64.sqrt()).abs() < 1e-6);
    assert_eq!(norms.max, 2.0);
    assert!((norms.mean - (5.0 + 0.82_f64.sqrt()) / 5.0).abs() < 1e-6);

    let empty = db.vector_quality(&target("vacia", "embedding"), None).await;
    let empty = empty.unwrap();
    assert_eq!((empty.total, empty.analyzed, empty.nulls), (0, 0, 0));
    assert!(empty.norms.is_none() && empty.dimensions.is_empty());

    let error = db.vector_quality(&target("puntos", "id"), None).await;
    assert!(error.unwrap_err().contains("no tiene una columna"));
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn counts_repeated_rows_of_every_type() {
    let scratch = Scratch::new("aparte").await;
    scratch
        .sql(
            "SET search_path = extensions;
             CREATE TABLE {s}.t (a int, \"b c\" text, h halfvec(2), r sparsevec(4), b bit(32), x vector(2), PRIMARY KEY (a, \"b c\"));
             INSERT INTO {s}.t VALUES
                (3, 'x', '[3,4]', '{1:1}/4', 1::bit(32), NULL),
                (1, 'z', '[3,4]', '{1:1}/4', 1::bit(32), NULL),
                (1, 'y', '[3,4]', '{1:1}/4', 1::bit(32), NULL),
                (2, 'x', '[0,0]', '{}/4', 0::bit(32), NULL),
                (4, 'x', NULL, NULL, NULL, NULL);
             CREATE VIEW {s}.vista AS SELECT h FROM {s}.t;
             CREATE TABLE {s}.ceros (v vector(2)); INSERT INTO {s}.ceros VALUES ('[0,0]'), ('[0,0]');
             RESET search_path",
        )
        .await;
    let db = scratch.db();
    for column in ["h", "r", "b"] {
        let target = scratch.target("t", column);
        let quality = db.vector_quality(&target, None).await.unwrap();
        assert_eq!((quality.nulls, quality.zeros), (1, 1), "{column}");
        assert_eq!(quality.duplicates.extra_rows, 2, "{column}");
        let first = json!({ "a": 1, "b c": "y" });
        assert_eq!(groups(&quality), [(3, first)], "{column}");
        // Los bits no tienen tamaño.
        assert_eq!(quality.norms.is_none(), column == "b");
    }
    // Varios NULL no son repetidos.
    let nulls = db.vector_quality(&scratch.target("t", "x"), None).await;
    let nulls = nulls.unwrap();
    assert_eq!((nulls.nulls, nulls.duplicates.extra_rows), (5, 0));
    assert!(nulls.norms.is_none());

    let view = db.vector_quality(&scratch.target("vista", "h"), None).await;
    assert_eq!(groups(&view.unwrap()), [(3, Value::Null)]);

    let zeros = db.vector_quality(&scratch.target("ceros", "v"), None).await;
    let zeros = zeros.unwrap();
    assert_eq!(zeros.zeros, 2);
    assert!(zeros.norms.unwrap().histogram.is_empty());
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn a_big_table_is_sampled() {
    let test = connected("vectores").await;
    let quality = test
        .app
        .db
        .operate(Purpose::Read, async |client| {
            let resolved = Resolved::load(client, &target("documentos", "embedding")).await?;
            measure(client, &resolved, 5000).await
        })
        .await
        .unwrap();
    assert!(quality.sampled);
    assert_eq!((quality.total, quality.analyzed), (20_000, 5000));
    // Se esperan unos 78: si salieran todos o ninguno, no sería al azar.
    assert!((30..150).contains(&quality.nulls), "{}", quality.nulls);
    let drawn: i64 = quality
        .norms
        .unwrap()
        .histogram
        .iter()
        .map(|b| b.rows)
        .sum();
    assert_eq!(drawn + quality.nulls + quality.zeros, 5000);
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn the_analysis_can_be_cancelled() {
    let scratch = Scratch::new("vectores").await;
    scratch
        .sql(
            "CREATE FUNCTION {s}.lento(vector) RETURNS vector LANGUAGE plpgsql STABLE AS
                'BEGIN PERFORM pg_sleep(0.05); RETURN $1; END';
             CREATE VIEW {s}.v AS SELECT id, {s}.lento(embedding)::vector(384) AS e FROM public.documentos",
        )
        .await;
    let db = scratch.db();
    let start = Instant::now();
    let target = scratch.target("v", "e");
    let (result, ()) = tokio::join!(db.vector_quality(&target, Some("calidad")), async {
        tokio::time::sleep(Duration::from_millis(1000)).await;
        db.cancel_query("calidad").await.unwrap();
    });
    assert!(result.unwrap_err().starts_with(CANCELLED));
    assert!(start.elapsed() < Duration::from_secs(5));
    scratch.finish().await;
}
