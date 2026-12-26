use super::super::indexes::integration::Scratch;
use super::super::recall::integration::fine;
use super::super::testing::{connected, target};
use super::super::VectorTarget;
use super::*;
use crate::simple_db::{QueryResult, CANCELLED};
use serde_json::{json, Map};
use std::time::Duration;

/// Una búsqueda con lo de siempre, para cambiarle solo lo que importa en cada prueba.
fn from(target: VectorTarget, source: SearchSource, metric: Metric) -> SearchRequest {
    SearchRequest {
        target,
        source,
        metric,
        filters: Vec::new(),
        limit: 10,
        compare: false,
    }
}

fn row(key: Value) -> SearchSource {
    SearchSource::Row {
        key: key.as_object().unwrap().clone(),
    }
}

fn vector(text: impl Into<String>) -> SearchSource {
    SearchSource::Vector { text: text.into() }
}

fn ids(result: &QueryResult) -> Vec<i64> {
    result.rows.iter().map(|r| r[0].as_i64().unwrap()).collect()
}

fn assert_distances(found: &[Option<f64>], expected: &[Option<f64>]) {
    assert_eq!(found.len(), expected.len(), "{found:?}");
    for (found, expected) in found.iter().zip(expected) {
        let close = match (found, expected) {
            (Some(a), Some(b)) => (a - b).abs() < 1e-6,
            (None, None) => true,
            _ => false,
        };
        assert!(close, "{found:?} no es {expected:?}");
    }
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn distances_match_the_ones_worked_out_by_hand() {
    let test = connected("vectores").await;
    let db = &test.app.db;
    let half = 0.5_f64.sqrt();
    // Desde (1,0,0) hasta: x doble (2,0,0), casi x (0.9,0.1,0), y, z y cero.
    for (metric, order, expected) in [
        (
            Metric::Cosine,
            vec![5, 4, 2, 3, 6],
            vec![
                Some(0.0),
                Some(1.0 - 0.9 / 0.82_f64.sqrt()),
                Some(1.0),
                Some(1.0),
                None,
            ],
        ),
        (
            Metric::L2,
            vec![4, 5, 6, 2, 3],
            vec![
                Some(0.02_f64.sqrt()),
                Some(1.0),
                Some(1.0),
                Some(1.0 / half),
                Some(1.0 / half),
            ],
        ),
        (
            Metric::InnerProduct,
            vec![5, 4, 2, 3, 6],
            vec![Some(-2.0), Some(-0.9), Some(0.0), Some(0.0), Some(0.0)],
        ),
        (
            Metric::L1,
            vec![4, 5, 6, 2, 3],
            vec![Some(0.2), Some(1.0), Some(1.0), Some(2.0), Some(2.0)],
        ),
    ] {
        let request = from(target("puntos", "v"), row(json!({ "id": 1 })), metric);
        let found = db.search_vectors(&request, None).await.unwrap();
        assert_distances(&found.distances, &expected);
        // Ni la fila de partida ni la que tiene el vector en NULL.
        let mut found_ids = ids(&found.result);
        assert_eq!(found_ids.first(), order.first());
        found_ids.sort_unstable();
        assert_eq!(found_ids, [2, 3, 4, 5, 6]);
        assert_eq!(found.result.columns, ["id", "nombre"]);
        assert_eq!(found.result.column_types, ["int4", "text"]);
        assert_eq!(found.result.rows[0].len(), 2);
        assert_eq!(found.result.query_type, "SELECT");
        assert_eq!(found.dimensions, Some(3));
        assert_eq!(found.index, None);
    }
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn finds_the_exact_copies_of_a_row() {
    let test = connected("vectores").await;
    let mut request = from(
        target("documentos", "embedding"),
        row(json!({ "id": 1000 })),
        Metric::L2,
    );
    request.limit = 100;
    request.compare = true;
    let found = test.app.db.search_vectors(&request, None).await.unwrap();
    assert!(found.distances.iter().all(|d| *d == Some(0.0)));
    let mut copies = ids(&found.result);
    copies.sort_unstable();
    assert_eq!(copies, (401..=500).collect::<Vec<_>>());
    assert_eq!(found.keys[0].len(), 1);
    assert!(!found.result.columns.contains(&"embedding".to_string()));

    // Sin índice ya se compararon todas.
    let exact = found.exact.unwrap();
    assert_eq!((exact.hits, exact.expected), (100, 100));
    assert!(exact.missing.rows.is_empty() && exact.missing_keys.is_empty());

    request.filters = serde_json::from_value(json!([
        { "column": "categoria", "operator": "=", "value": "ventas" },
        { "column": "id", "operator": ">", "value": "500" },
    ]))
    .unwrap();
    let found = test.app.db.search_vectors(&request, None).await.unwrap();
    assert_eq!(found.result.rows.len(), 100);
    assert!(found.result.rows.iter().all(|r| r[2] == json!("ventas")));
    assert!(ids(&found.result).iter().all(|id| *id > 500));
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn searches_every_type_and_shape_of_table() {
    let test = connected("vectores").await;
    let db = &test.app.db;
    let sparse = "{1:0.5,10:-1}/1000";
    let bits = "01".repeat(32);
    let sixteen = format!("[{}]", ["0.1"; 16].join(","));
    let eight = format!("[{}]", ["0.1"; 8].join(","));
    for (table, column, source, metric, rows, dimensions) in [
        (
            "medias",
            "embedding",
            row(json!({ "id": 7 })),
            Metric::Cosine,
            10,
            64,
        ),
        (
            "medias",
            "embedding",
            row(json!({ "id": 7 })),
            Metric::L1,
            10,
            64,
        ),
        (
            "ralas",
            "embedding",
            row(json!({ "id": 7 })),
            Metric::L2,
            10,
            1000,
        ),
        (
            "ralas",
            "embedding",
            vector(sparse),
            Metric::InnerProduct,
            10,
            1000,
        ),
        (
            "binarias",
            "huella",
            row(json!({ "id": 7 })),
            Metric::Hamming,
            10,
            64,
        ),
        ("binarias", "huella", vector(bits), Metric::Jaccard, 10, 64),
        (
            "grandes",
            "embedding",
            row(json!({ "id": 7 })),
            Metric::Cosine,
            10,
            3072,
        ),
        (
            "sin_clave",
            "embedding",
            vector(&sixteen),
            Metric::Cosine,
            10,
            16,
        ),
        (
            "mezclada",
            "embedding",
            vector(&sixteen),
            Metric::Cosine,
            10,
            16,
        ),
        (
            "mezclada",
            "embedding",
            vector(&eight),
            Metric::Cosine,
            10,
            8,
        ),
        ("puntos_vista", "v", vector("[1,0,0]"), Metric::Cosine, 6, 3),
        ("vacia", "embedding", vector(&sixteen), Metric::L2, 0, 16),
        (
            "Raro \"nombre\"",
            "Mi Vector",
            row(json!({ "Id X": 3, "otra parte": "p'3" })),
            Metric::Cosine,
            10,
            4,
        ),
    ] {
        let mut request = from(target(table, column), source, metric);
        request.compare = true;
        let found = db
            .search_vectors(&request, None)
            .await
            .unwrap_or_else(|e| panic!("{table}: {e}"));
        assert_eq!(found.result.rows.len(), rows, "{table}");
        assert_eq!(found.distances.len(), rows, "{table}");
        assert_eq!(found.dimensions, Some(dimensions), "{table}");
        assert!(!found.result.columns.iter().any(|c| c == column), "{table}");
        let ordered: Vec<f64> = found.distances.iter().flatten().copied().collect();
        assert!(ordered.is_sorted(), "{table}: {ordered:?}");
        let exact = found.exact.unwrap();
        assert_eq!(exact.hits, exact.expected, "{table}");

        // El SQL se puede abrir en el editor tal cual y da lo mismo.
        let again = db.execute_query(&found.sql, None).await.unwrap();
        assert_eq!(again.rows.len(), rows, "{table}\n{}", found.sql);
        for (again, shown) in again.rows.iter().zip(&found.result.rows) {
            assert_eq!(&again[..shown.len()], &shown[..], "{table}");
        }
    }
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn the_key_of_a_result_works_as_the_next_start() {
    let test = connected("vectores").await;
    let db = &test.app.db;
    let sixteen = format!("[{}]", ["0.1"; 16].join(","));
    let first = from(
        target("sin_clave", "embedding"),
        vector(sixteen),
        Metric::L2,
    );
    let found = db.search_vectors(&first, None).await.unwrap();
    assert_eq!(found.result.columns, ["texto"]);
    let key = found.keys[0].clone();
    assert_eq!(key.keys().collect::<Vec<_>>(), ["tableoid", "ctid"]);

    let next = from(
        target("sin_clave", "embedding"),
        SearchSource::Row { key: key.clone() },
        Metric::L2,
    );
    let found = db.search_vectors(&next, None).await.unwrap();
    assert_eq!(found.keys.len(), 10);
    assert!(!found.keys.contains(&key));

    // Una dimensión distinta a la más común también se puede usar.
    let eight = db
        .execute_query(
            "SELECT id FROM mezclada WHERE vector_dims(embedding) = 8 LIMIT 1",
            None,
        )
        .await
        .unwrap();
    let request = from(
        target("mezclada", "embedding"),
        row(json!({ "id": eight.rows[0][0] })),
        Metric::Cosine,
    );
    let found = db.search_vectors(&request, None).await.unwrap();
    assert_eq!((found.dimensions, found.keys.len()), (Some(8), 10));

    // En una vista no hay con qué volver a la fila.
    let request = from(target("puntos_vista", "v"), vector("[1,0,0]"), Metric::L2);
    let found = db.search_vectors(&request, None).await.unwrap();
    assert!(found.keys.is_empty());
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn says_what_is_wrong_without_spoiling_the_open_transaction() {
    let test = connected("vectores").await;
    let db = &test.app.db;
    db.execute_query("BEGIN", None).await.unwrap();
    db.execute_query("CREATE TEMP TABLE pendiente (n int)", None)
        .await
        .unwrap();
    let points = || target("puntos", "v");
    for (request, expected) in [
        (from(points(), row(json!({ "id": 7 })), Metric::L2), "NULL"),
        (
            from(points(), row(json!({ "id": 99 })), Metric::L2),
            "ya no existe",
        ),
        (
            from(points(), row(json!({ "otra": 1 })), Metric::L2),
            "no coinciden",
        ),
        (
            from(points(), row(json!({ "id": 1 })), Metric::Hamming),
            "solo comparan bits",
        ),
        (
            from(
                target("binarias", "huella"),
                row(json!({ "id": 1 })),
                Metric::Cosine,
            ),
            "Hamming o Jaccard",
        ),
        (
            from(points(), vector("[1,2]"), Metric::L2),
            "2 dimensiones y los de esta columna tienen 3",
        ),
        (from(points(), vector("1,2,3"), Metric::L2), "corchetes"),
        (
            from(
                target("mezclada", "embedding"),
                vector("[1,2,3]"),
                Metric::L2,
            ),
            "3 dimensiones y los de esta columna tienen 16",
        ),
        (
            // Demasiado grande para la precisión de `halfvec`.
            from(
                target("medias", "embedding"),
                vector(format!("[{}]", ["1e6"; 64].join(","))),
                Metric::L2,
            ),
            "no aceptó el vector",
        ),
        (
            from(
                target("puntos_vista", "v"),
                row(json!({ "id": 1 })),
                Metric::L2,
            ),
            "vista",
        ),
        (
            from(target("puntos", "nombre"), vector("[1]"), Metric::L2),
            "no tiene una columna vectorial",
        ),
    ] {
        let error = db.search_vectors(&request, None).await.unwrap_err();
        assert!(error.contains(expected), "{expected}: {error}");
    }
    let mut request = from(points(), row(json!({ "id": 1 })), Metric::L2);
    for limit in [0, 201] {
        request.limit = limit;
        let error = db.search_vectors(&request, None).await.unwrap_err();
        assert!(error.contains("entre 1 y 200"), "{error}");
    }
    let kept = db.execute_query("SELECT * FROM pendiente", None).await;
    assert!(kept.is_ok(), "la transacción sigue abierta");
    db.execute_query("ROLLBACK", None).await.unwrap();

    let test = connected("sinext").await;
    let request = from(points(), vector("[1]"), Metric::L2);
    let error = test.app.db.search_vectors(&request, None).await;
    assert!(error.unwrap_err().contains("no tiene instalada"));
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn uses_an_index_even_if_the_extension_is_out_of_the_search_path() {
    let test = connected("aparte").await;
    let db = &test.app.db;
    let mut request = from(
        target("notas", "embedding"),
        row(json!({ "id": 5 })),
        Metric::Cosine,
    );
    request.compare = true;
    let found = db.search_vectors(&request, None).await.unwrap();
    assert_eq!(found.index.as_deref(), Some("notas_idx"), "{}", found.sql);
    assert_eq!(found.exact.unwrap().expected, 10);

    db.execute_query("SET search_path = ''", None)
        .await
        .unwrap();
    let found = db.search_vectors(&request, None).await.unwrap();
    assert_eq!(found.index.as_deref(), Some("notas_idx"));

    // Un índice de coseno no sirve para otra distancia.
    request.metric = Metric::L2;
    let found = db.search_vectors(&request, None).await.unwrap();
    assert_eq!(found.index, None);
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn uses_partial_and_half_precision_indexes() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    scratch
        .sql(
            "CREATE TABLE {s}.mezclada (LIKE public.mezclada INCLUDING ALL);
             INSERT INTO {s}.mezclada SELECT * FROM public.mezclada;
             CREATE INDEX de_16 ON {s}.mezclada USING hnsw ((embedding::vector(16)) vector_cosine_ops)
                WHERE vector_dims(embedding) = 16;
             CREATE TABLE {s}.grandes (LIKE public.grandes INCLUDING ALL);
             INSERT INTO {s}.grandes SELECT * FROM public.grandes;
             CREATE INDEX parte ON {s}.grandes
                USING hnsw ((subvector(embedding, 1, 3)::vector(3)) vector_cosine_ops);
             CREATE INDEX media ON {s}.grandes USING hnsw ((embedding::halfvec(3072)) halfvec_cosine_ops);
             ANALYZE {s}.mezclada; ANALYZE {s}.grandes",
        )
        .await;
    let sixteen = scratch
        .value("SELECT id FROM {s}.mezclada WHERE vector_dims(embedding) = 16 LIMIT 1")
        .await;
    let mut request = from(
        scratch.target("mezclada", "embedding"),
        row(json!({ "id": sixteen })),
        Metric::Cosine,
    );
    let found = db.search_vectors(&request, None).await.unwrap();
    assert_eq!(found.index.as_deref(), Some("de_16"), "{}", found.sql);

    // Son 400 filas: sin esto Postgres prefiere, con razón, recorrerlas.
    db.execute_query("SET enable_seqscan = off", None)
        .await
        .unwrap();
    request.target = scratch.target("grandes", "embedding");
    request.source = row(json!({ "id": 7 }));
    request.compare = true;
    let found = db.search_vectors(&request, None).await.unwrap();
    assert_eq!(found.index.as_deref(), Some("media"), "{}", found.sql);
    let exact = found.exact.unwrap();
    assert_eq!((exact.expected, found.result.rows.len()), (10, 10));

    // Con un vector pegado, sus componentes aparecen dos veces: para ordenar con el índice
    // y para la distancia de verdad.
    let pasted = scratch
        .value("SELECT embedding::text FROM {s}.grandes WHERE id = 7")
        .await;
    let pasted = pasted.as_str().unwrap();
    request.source = vector(pasted);
    let found = db.search_vectors(&request, None).await.unwrap();
    assert_eq!(found.index.as_deref(), Some("media"));
    assert_eq!(found.sql.matches(pasted).count(), 2);
    assert_eq!(found.result.rows[0][0], json!(7));
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn shows_what_the_index_missed() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    // Sin seguir buscando, un índice con ef_search 5 no devuelve más de 5 filas.
    scratch
        .sql(
            "CREATE TABLE {s}.docs AS SELECT id, categoria, embedding FROM public.documentos
                WHERE id BETWEEN 313 AND 5000;
             ALTER TABLE {s}.docs ADD PRIMARY KEY (id);
             CREATE INDEX docs_hnsw ON {s}.docs USING hnsw (embedding vector_cosine_ops);
             ANALYZE {s}.docs;
             SET hnsw.iterative_scan = off; SET hnsw.ef_search = 5",
        )
        .await;
    let mut request = from(
        scratch.target("docs", "embedding"),
        row(json!({ "id": 2000 })),
        Metric::Cosine,
    );
    request.compare = true;
    let found = db.search_vectors(&request, None).await.unwrap();
    assert_eq!(found.index.as_deref(), Some("docs_hnsw"));
    let returned = found.result.rows.len();
    assert!(returned < 10, "{returned}");
    let exact = found.exact.unwrap();
    assert_eq!(exact.expected, 10);
    assert!(exact.hits <= returned);
    let missing = exact.expected - exact.hits;
    assert_eq!(exact.missing.rows.len(), missing);
    assert_eq!(exact.missing.row_count, missing);
    assert_eq!(exact.missing_distances.len(), missing);
    assert_eq!(exact.missing.columns, found.result.columns);
    assert!(exact.missing_keys.iter().all(|k| !found.keys.contains(k)));

    // Las copias empatan: cualquiera de ellas es un acierto.
    scratch
        .sql("SET hnsw.ef_search = 200; SET enable_seqscan = off")
        .await;
    request.source = row(json!({ "id": 1000 }));
    let found = db.search_vectors(&request, None).await.unwrap();
    assert_eq!(found.index.as_deref(), Some("docs_hnsw"));
    let exact = found.exact.unwrap();
    assert_eq!((exact.hits, exact.expected), (10, 10));
    assert!(exact.missing.rows.is_empty());
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn names_of_the_user_never_get_mixed_with_ours() {
    let scratch = Scratch::new("vectores").await;
    scratch
        .sql(
            "CREATE TABLE {s}.t (distancia text, \"distancia_2\" int, k1 bit(64) PRIMARY KEY, v vector(2), otra halfvec(2));
             INSERT INTO {s}.t VALUES ('a', 1, 1::bit(64), '[1,0]', '[1,0]'), ('b', 2, 2::bit(64), '[0,1]', '[1,0]'), ('c', 3, 3::bit(64), '[2,1]', NULL);
             CREATE TABLE {s}.solo (v vector(2)); INSERT INTO {s}.solo VALUES ('[1,0]'), ('[0,1]')",
        )
        .await;
    let db = scratch.db();
    let request = from(scratch.target("t", "v"), vector("[1,0]"), Metric::L2);
    let found = db.search_vectors(&request, None).await.unwrap();
    // La clave es una huella binaria: no se muestra, pero ubica la fila.
    assert_eq!(found.result.columns, ["distancia", "distancia_2"]);
    assert_eq!(found.result.rows[0], [json!("a"), json!(1)]);
    assert_distances(
        &found.distances,
        &[Some(0.0), Some(2_f64.sqrt()), Some(2_f64.sqrt())],
    );
    let next = from(
        scratch.target("t", "v"),
        SearchSource::Row {
            key: found.keys[0].clone(),
        },
        Metric::L2,
    );
    let found = db.search_vectors(&next, None).await.unwrap();
    assert_eq!(found.result.rows.len(), 2);

    // Una tabla con el vector y nada más.
    let request = from(scratch.target("solo", "v"), vector("[1,0]"), Metric::L2);
    let found = db.search_vectors(&request, None).await.unwrap();
    assert!(found.result.columns.is_empty());
    assert_eq!((found.result.rows.len(), found.keys.len()), (2, 2));
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn a_slow_exact_search_can_be_cancelled() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    // Cada fila que se mira tarda: con el índice son pocas y al comparar, todas.
    scratch
        .sql(
            "CREATE FUNCTION {s}.lenta(int) RETURNS int LANGUAGE plpgsql STABLE COST 1 AS
                'BEGIN PERFORM pg_sleep(0.01); RETURN $1; END';
             CREATE TABLE {s}.docs AS SELECT id, embedding FROM public.documentos
                WHERE id BETWEEN 1001 AND 6000;
             CREATE INDEX docs_hnsw ON {s}.docs USING hnsw (embedding vector_l2_ops);
             ANALYZE {s}.docs;
             CREATE VIEW {s}.v AS SELECT id, {s}.lenta(id) AS demora, embedding FROM {s}.docs",
        )
        .await;
    let start = scratch
        .value("SELECT embedding::text FROM {s}.docs WHERE id = 2000")
        .await;
    let mut request = from(
        scratch.target("v", "embedding"),
        vector(start.as_str().unwrap()),
        Metric::L2,
    );
    request.filters =
        serde_json::from_value(json!([{ "column": "demora", "operator": ">", "value": "0" }]))
            .unwrap();
    let quick = db.search_vectors(&request, None).await.unwrap();
    assert_eq!(quick.index.as_deref(), Some("docs_hnsw"), "{}", quick.sql);
    request.compare = true;

    for in_transaction in [false, true] {
        if in_transaction {
            db.execute_query("BEGIN", None).await.unwrap();
            scratch
                .sql("CREATE TABLE {s}.pendiente AS SELECT 1 AS n")
                .await;
        }
        let begin = Instant::now();
        let (result, ()) = tokio::join!(db.search_vectors(&request, Some("exacta")), async {
            tokio::time::sleep(Duration::from_millis(1500)).await;
            db.cancel_query("exacta").await.unwrap();
        });
        let error = result.unwrap_err();
        assert!(error.starts_with(CANCELLED), "{error}");
        assert!(begin.elapsed() < Duration::from_secs(5));

        // La conexión sigue sirviendo, para buscar y para el editor.
        let points = from(target("puntos", "v"), vector("[1,0,0]"), Metric::L2);
        let found = db.search_vectors(&points, Some("exacta")).await.unwrap();
        assert_eq!(found.result.rows.len(), 6);
        assert_eq!(db.in_transaction(), in_transaction);
        if in_transaction {
            db.execute_query("COMMIT", None).await.unwrap();
            assert_eq!(scratch.value("SELECT n FROM {s}.pendiente").await, 1);
        }
    }
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn a_repeated_key_in_a_child_table_is_reported() {
    let scratch = Scratch::new("vectores").await;
    scratch
        .sql(
            "CREATE TABLE {s}.madre (id int PRIMARY KEY, v vector(2));
             CREATE TABLE {s}.hija () INHERITS ({s}.madre);
             INSERT INTO {s}.madre VALUES (1, '[1,0]'); INSERT INTO {s}.hija VALUES (1, '[0,1]')",
        )
        .await;
    let mut key = Map::new();
    key.insert("id".to_string(), json!(1));
    let request = from(
        scratch.target("madre", "v"),
        SearchSource::Row { key },
        Metric::L2,
    );
    let error = scratch.db().search_vectors(&request, None).await;
    assert!(error.unwrap_err().contains("más de una fila"));
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn half_precision_is_compared_with_the_real_distances() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    fine(&scratch).await;
    scratch
        .sql("SET hnsw.ef_search = 1000; SET enable_seqscan = off")
        .await;
    let mut lost = 0;
    for id in 1..=20 {
        let mut request = from(
            scratch.target("finas", "v"),
            row(json!({ "id": id })),
            Metric::L2,
        );
        request.compare = true;
        let found = db.search_vectors(&request, None).await.unwrap();
        assert_eq!(found.index.as_deref(), Some("finas_media"));
        // Se muestra la distancia de verdad, y en orden.
        let real = scratch
            .sql(&format!(
                "SELECT o.id, o.v <-> t.v FROM {{s}}.finas o, {{s}}.finas t
                 WHERE t.id = {id} AND o.id <> {id} ORDER BY 2"
            ))
            .await;
        let distance = |id: i64| {
            let row = real.rows.iter().find(|r| r[0] == json!(id)).unwrap();
            row[1].as_f64()
        };
        let ids_found = ids(&found.result);
        let expected: Vec<_> = ids_found.iter().map(|id| distance(*id)).collect();
        assert_distances(&found.distances, &expected);
        assert!(found.distances.is_sorted(), "{:?}", found.distances);

        let nearest: Vec<i64> = ids(&real).into_iter().take(10).collect();
        let hits = nearest.iter().filter(|id| ids_found.contains(id)).count();
        let exact = found.exact.unwrap();
        assert_eq!((exact.hits, exact.expected), (hits, 10));
        let missing: Vec<i64> = nearest
            .into_iter()
            .filter(|id| !ids_found.contains(id))
            .collect();
        assert_eq!(ids(&exact.missing), missing);
        lost += missing.len();
    }
    assert!(lost > 0, "con estos datos se tiene que perder alguna");
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn a_value_that_does_not_fit_in_the_index_is_compared_without_it() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    fine(&scratch).await;
    scratch.sql("SET enable_seqscan = off").await;
    for (first, index) in [
        ("65504", Some("finas_media")),
        ("-70000", None),
        ("1e30", None),
    ] {
        let request = from(
            scratch.target("finas", "v"),
            vector(format!("[{first},1,1,1,1,1,1,1]")),
            Metric::L2,
        );
        let found = db.search_vectors(&request, None).await.unwrap();
        assert_eq!(found.index.as_deref(), index, "{first}");
        assert_eq!(found.result.rows.len(), 10);
    }
    scratch.finish().await;
}
