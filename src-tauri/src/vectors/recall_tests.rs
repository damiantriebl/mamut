use super::super::indexes::integration::Scratch;
use super::*;
use crate::simple_db::CANCELLED;
use serde_json::json;
use std::time::{Duration, Instant};

fn request(
    scratch: &Scratch,
    table: &str,
    column: &str,
    index: &str,
    values: &[i32],
) -> RecallRequest {
    RecallRequest {
        target: scratch.target(table, column),
        index_schema: scratch.schema.clone(),
        index_name: index.to_string(),
        k: 10,
        queries: 20,
        values: values.to_vec(),
    }
}

fn recalls(report: &RecallReport) -> Vec<f64> {
    report.points.iter().map(|p| p.recall).collect()
}

/// Los documentos con vector: 5000 filas, con los cuatro en cero y las copias del 1000.
async fn documents(scratch: &Scratch) {
    scratch
        .sql(
            "CREATE TABLE {s}.docs AS SELECT id, categoria, embedding FROM public.documentos WHERE id <= 5000;
             ALTER TABLE {s}.docs ADD PRIMARY KEY (id); ANALYZE {s}.docs",
        )
        .await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn searching_more_finds_more() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    documents(&scratch).await;
    scratch
        .sql(
            "CREATE INDEX flojo ON {s}.docs USING hnsw (embedding vector_cosine_ops) WITH (m = 2, ef_construction = 4);
             CREATE INDEX listas ON {s}.docs USING ivfflat (embedding vector_l2_ops) WITH (lists = 25)",
        )
        .await;
    let hnsw = request(&scratch, "docs", "embedding", "flojo", &[1, 20, 1000]);
    let report = db.vector_recall(&hnsw, Some("aciertos")).await.unwrap();
    assert_eq!(report.parameter, "hnsw.ef_search");
    assert_eq!((report.current_value, report.queries), (40, 20));
    let found = recalls(&report);
    assert!(found.iter().all(|r| (0.0..=1.0).contains(r)), "{found:?}");
    assert!(found[0] < found[2], "{found:?}");
    assert!(report.exact_ms > 0.0);
    assert!(report.points.iter().all(|p| p.average_ms > 0.0));

    // Con tantas pruebas como listas mira todo: no puede perderse nada.
    let mut ivfflat = request(&scratch, "docs", "embedding", "listas", &[25, 1]);
    ivfflat.queries = 50;
    let report = db.vector_recall(&ivfflat, None).await.unwrap();
    assert_eq!(report.parameter, "ivfflat.probes");
    // El -1 que trae pgvector es la raíz cuadrada de las listas.
    assert_eq!((report.current_value, report.queries), (5, 50));
    let values: Vec<_> = report.points.iter().map(|p| p.value).collect();
    assert_eq!(values, [25, 1], "en el orden pedido");
    assert_eq!(report.points[0].recall, 1.0);
    assert!(report.points[1].recall <= 1.0);
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn measures_every_kind_of_index() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    scratch
        .sql(
            "CREATE TABLE {s}.mezclada AS SELECT * FROM public.mezclada;
             CREATE INDEX mezclada_16 ON {s}.mezclada USING hnsw ((embedding::vector(16)) vector_cosine_ops) WHERE vector_dims(embedding) = 16;
             CREATE TABLE {s}.grandes AS SELECT * FROM public.grandes;
             CREATE INDEX grandes_media ON {s}.grandes USING hnsw ((embedding::halfvec(3072)) halfvec_l2_ops);
             CREATE TABLE {s}.ralas AS SELECT * FROM public.ralas;
             CREATE INDEX ralas_ip ON {s}.ralas USING hnsw (embedding sparsevec_ip_ops);
             CREATE TABLE {s}.binarias AS SELECT * FROM public.binarias;
             CREATE INDEX binarias_h ON {s}.binarias USING hnsw (huella bit_hamming_ops);
             CREATE TABLE {s}.medias (id int, embedding halfvec(64)) PARTITION BY RANGE (id);
             CREATE TABLE {s}.medias_1 PARTITION OF {s}.medias FOR VALUES FROM (0) TO (500);
             CREATE TABLE {s}.medias_2 PARTITION OF {s}.medias FOR VALUES FROM (500) TO (2000);
             INSERT INTO {s}.medias SELECT * FROM public.medias;
             CREATE INDEX medias_l1 ON {s}.medias USING hnsw (embedding halfvec_l1_ops);
             CREATE TABLE {s}.docs AS SELECT id, categoria, embedding FROM public.documentos WHERE id <= 4000;
             CREATE INDEX docs_ventas ON {s}.docs USING hnsw (embedding vector_ip_ops) WHERE categoria = 'ventas'",
        )
        .await;
    for (table, column, index) in [
        ("mezclada", "embedding", "mezclada_16"),
        ("grandes", "embedding", "grandes_media"),
        ("ralas", "embedding", "ralas_ip"),
        ("binarias", "huella", "binarias_h"),
        ("medias", "embedding", "medias_l1"),
        ("docs", "embedding", "docs_ventas"),
    ] {
        let mut request = request(&scratch, table, column, index, &[400]);
        request.queries = 10;
        let report = db
            .vector_recall(&request, None)
            .await
            .unwrap_or_else(|e| panic!("{table}: {e}"));
        assert_eq!(report.queries, 10, "{table}");
        let found = recalls(&report);
        assert!(found[0] > 0.8, "{table}: {found:?}");
    }
    scratch.finish().await;

    // La extensión en otro esquema.
    let scratch = Scratch::new("aparte").await;
    let request = RecallRequest {
        target: super::super::testing::target("notas", "embedding"),
        index_schema: "public".to_string(),
        index_name: "notas_idx".to_string(),
        ..request(&scratch, "", "", "", &[100])
    };
    let report = scratch.db().vector_recall(&request, None).await.unwrap();
    assert!(recalls(&report)[0] > 0.9);
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn copies_and_zeros_do_not_count_as_misses() {
    let scratch = Scratch::new("vectores").await;
    // 60 copias de un vector y 20 en cero, que el índice de coseno no guarda.
    scratch
        .sql(
            "CREATE TABLE {s}.t (id int PRIMARY KEY, v vector(2));
             INSERT INTO {s}.t SELECT n, '[1,2]' FROM generate_series(1, 60) n;
             INSERT INTO {s}.t SELECT n, '[0,0]' FROM generate_series(61, 80) n;
             INSERT INTO {s}.t VALUES (81, NULL);
             CREATE INDEX t_hnsw ON {s}.t USING hnsw (v vector_cosine_ops);
             CREATE TABLE {s}.una (id int PRIMARY KEY, v vector(2)); INSERT INTO {s}.una VALUES (1, '[1,2]');
             CREATE INDEX una_hnsw ON {s}.una USING hnsw (v vector_cosine_ops);
             CREATE TABLE {s}.nada (id int PRIMARY KEY, v vector(2));
             CREATE INDEX nada_hnsw ON {s}.nada USING hnsw (v vector_cosine_ops)",
        )
        .await;
    let db = scratch.db();
    let mut many = request(&scratch, "t", "v", "t_hnsw", &[40]);
    many.queries = 50;
    let report = db.vector_recall(&many, None).await.unwrap();
    assert_eq!((report.queries, recalls(&report)), (50, vec![1.0]));
    // Se piden más de las que hay: solo se esperan las 59 que tienen distancia.
    many.k = 200;
    many.values = vec![200];
    let report = db.vector_recall(&many, None).await.unwrap();
    assert_eq!(recalls(&report), [1.0]);

    let one = request(&scratch, "una", "v", "una_hnsw", &[40]);
    let error = db.vector_recall(&one, None).await.unwrap_err();
    assert!(error.contains("suficientes vectores"), "{error}");
    let none = request(&scratch, "nada", "v", "nada_hnsw", &[40]);
    let error = db.vector_recall(&none, None).await.unwrap_err();
    assert!(error.contains("No hay vectores"), "{error}");
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn explains_why_an_index_cannot_be_measured() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    documents(&scratch).await;
    scratch
        .sql(
            "CREATE INDEX uno ON {s}.docs USING hnsw (embedding vector_cosine_ops) WITH (m = 4, ef_construction = 16);
             CREATE INDEX dos ON {s}.docs USING hnsw (embedding vector_cosine_ops) WITH (m = 40, ef_construction = 80);
             CREATE INDEX parte ON {s}.docs USING hnsw ((subvector(embedding, 1, 8)::vector(8)) vector_l2_ops);
             CREATE INDEX listas ON {s}.docs USING ivfflat (embedding vector_l2_ops) WITH (lists = 4)",
        )
        .await;
    let ask = async |index: &str, values: &[i32]| {
        let request = request(&scratch, "docs", "embedding", index, values);
        db.vector_recall(&request, None).await
    };
    for (index, values, expected) in [
        ("uno", [1001], "entre 1 y 1000"),
        ("uno", [0], "entre 1 y 1000"),
        // Postgres admite -1, pero no es una cantidad que se pueda comparar.
        ("listas", [-1], "entre 1 y 32768"),
        ("listas", [0], "entre 1 y 32768"),
        ("parte", [40], "no es el vector entero"),
        ("borrado", [40], "ya no existe"),
    ] {
        let error = ask(index, &values).await.unwrap_err();
        assert!(error.contains(expected), "{index}: {error}");
    }
    // Dos índices iguales: Postgres usa siempre el mismo y el otro no se puede medir.
    let results = [ask("uno", &[40]).await, ask("dos", &[40]).await];
    let errors: Vec<_> = results.iter().filter_map(|r| r.as_ref().err()).collect();
    assert_eq!(errors.len(), 1, "{results:?}");
    assert!(errors[0].contains("indexa lo mismo"), "{}", errors[0]);

    scratch
        .sql("UPDATE pg_index SET indisvalid = false WHERE indexrelid = $${s}.uno$$::regclass")
        .await;
    let error = ask("uno", &[40]).await.unwrap_err();
    assert!(error.contains("a medio crear"), "{error}");
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn measuring_changes_nothing_and_can_be_cancelled() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    documents(&scratch).await;
    scratch
        .sql(
            "CREATE FUNCTION {s}.lenta(int) RETURNS boolean LANGUAGE plpgsql IMMUTABLE COST 1 AS
                'BEGIN PERFORM pg_sleep(0.01); RETURN true; END';
             CREATE TABLE {s}.pocas AS SELECT id, embedding FROM {s}.docs WHERE id BETWEEN 2000 AND 2100;
             CREATE INDEX lento ON {s}.pocas USING hnsw (embedding vector_cosine_ops) WHERE {s}.lenta(id);
             CREATE INDEX docs_hnsw ON {s}.docs USING hnsw (embedding vector_cosine_ops)",
        )
        .await;
    // El índice parcial hace esperar en cada fila que se compara.
    let slow = request(&scratch, "pocas", "embedding", "lento", &[40]);
    let start = Instant::now();
    let (result, ()) = tokio::join!(db.vector_recall(&slow, Some("aciertos")), async {
        tokio::time::sleep(Duration::from_millis(3000)).await;
        db.cancel_query("aciertos").await.unwrap();
    });
    assert!(result.unwrap_err().starts_with(CANCELLED));
    assert!(start.elapsed() < Duration::from_secs(6));

    let quick = request(&scratch, "docs", "embedding", "docs_hnsw", &[10, 100]);
    db.vector_recall(&quick, Some("aciertos")).await.unwrap();
    // Los ajustes que probó no quedan en la conexión del editor.
    let current = scratch.value("SELECT current_setting('hnsw.ef_search')");
    assert_eq!(current.await, json!("40"));
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn half_precision_is_compared_with_the_real_distances() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    fine(&scratch).await;
    let mut request = request(&scratch, "finas", "v", "finas_media", &[1000]);
    request.queries = 50;
    let report = db.vector_recall(&request, None).await.unwrap();
    let found = recalls(&report)[0];
    // Mira casi toda la tabla: lo que pierde es por redondear.
    assert!((0.2..0.95).contains(&found), "{found}");
    scratch.finish().await;
}

/// Vectores que se parecen más entre sí de lo que distingue `halfvec`.
pub(in crate::vectors) async fn fine(scratch: &Scratch) {
    scratch
        .sql(
            "SELECT setseed(0.2);
             CREATE TABLE {s}.finas (id int PRIMARY KEY, v vector(8));
             INSERT INTO {s}.finas SELECT n, (SELECT array_agg((0.9 + random() * 0.002)::real)
                FROM generate_series(1, 8) WHERE n > 0)::vector FROM generate_series(1, 2000) n;
             CREATE INDEX finas_media ON {s}.finas USING hnsw ((v::halfvec(8)) halfvec_l2_ops);
             ANALYZE {s}.finas",
        )
        .await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn a_table_with_repeated_keys_in_a_child_can_be_measured() {
    let scratch = Scratch::new("vectores").await;
    scratch
        .sql(
            "CREATE TABLE {s}.madre (id int PRIMARY KEY, v vector(3));
             CREATE TABLE {s}.hija () INHERITS ({s}.madre);
             INSERT INTO {s}.madre SELECT n, ARRAY[n, n % 7, 1]::vector FROM generate_series(1, 300) n;
             INSERT INTO {s}.hija SELECT n, ARRAY[n, n % 5, 2]::vector FROM generate_series(1, 300) n;
             CREATE INDEX madre_hnsw ON {s}.madre USING hnsw (v vector_l2_ops)",
        )
        .await;
    let request = request(&scratch, "madre", "v", "madre_hnsw", &[100]);
    let report = scratch.db().vector_recall(&request, None).await.unwrap();
    assert_eq!(report.queries, 20);
    assert!(recalls(&report)[0] > 0.9);
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn picks_rows_of_the_right_dimension_also_before_version_1() {
    let scratch = Scratch::new("vectores").await;
    scratch
        .sql(
            "CREATE TABLE {s}.t (id int, v sparsevec);
             INSERT INTO {s}.t SELECT n, CASE WHEN n % 2 = 0 THEN '{1:1}/8' ELSE '{1:1,2:3}/5' END::sparsevec
                FROM generate_series(1, 100) n",
        )
        .await;
    let target = scratch.target("t", "v");
    let rows = scratch.db().separately(None, |client| async move {
        let mut resolved = Resolved::load(&client, &target).await?;
        resolved.extension.version = "0.8.0".to_string();
        let comparison = Comparison {
            resolved: &resolved,
            metric: crate::vectors::Metric::Cosine,
            kind: crate::vectors::VectorType::Sparsevec,
            dimensions: 8,
        };
        random_rows(&client, &comparison, &comparison.comparable(), 50).await
    });
    assert_eq!(rows.await.unwrap().len(), 50);
    scratch.finish().await;
}
