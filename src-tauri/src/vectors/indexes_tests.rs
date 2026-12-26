use super::super::testing::{connected, target, Fixture};
use super::super::{SearchRequest, SearchSource};
use super::*;
use crate::export::{ExportOptions, Format};
use crate::simple_db::{QueryResult, SimpleDatabase};
use serde_json::{json, Value};
use std::time::Instant;

/// Un esquema propio en una base de prueba: las tablas sembradas son de todos y un
/// índice en ellas cambiaría lo que miden las demás pruebas.
pub(in crate::vectors) struct Scratch {
    pub test: Fixture,
    pub schema: String,
}

impl Scratch {
    pub async fn new(database: &str) -> Self {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let scratch = Self {
            test: connected(database).await,
            // Mayúsculas, espacio y comilla: si algo no cita bien, falla.
            schema: format!("Pr\"ueba {}", &id[..12]),
        };
        scratch.sql("CREATE SCHEMA {s}").await;
        scratch
    }

    pub fn db(&self) -> &SimpleDatabase {
        &self.test.app.db
    }

    pub async fn sql(&self, query: &str) -> QueryResult {
        let query = query.replace("{s}", &sql::quote_ident(&self.schema));
        self.db()
            .execute_query(&query, None)
            .await
            .unwrap_or_else(|e| panic!("{query}\n{e}"))
    }

    pub async fn value(&self, query: &str) -> Value {
        self.sql(query).await.rows.swap_remove(0).swap_remove(0)
    }

    pub fn target(&self, table: &str, column: &str) -> VectorTarget {
        VectorTarget {
            table: TableRef {
                schema: self.schema.clone(),
                name: table.to_string(),
            },
            column: column.to_string(),
        }
    }

    pub async fn finish(self) {
        self.sql("SET client_min_messages = warning; DROP SCHEMA {s} CASCADE")
            .await;
    }
}

fn new_index(
    target: VectorTarget,
    dimensions: i32,
    name: &str,
    metric: Metric,
) -> CreateVectorIndex {
    CreateVectorIndex {
        target,
        dimensions,
        name: name.to_string(),
        method: IndexMethod::Hnsw,
        stored_as: VectorType::Vector,
        metric,
        m: None,
        ef_construction: None,
        lists: None,
        concurrently: false,
    }
}

impl Scratch {
    /// Copia de una tabla sembrada, con su clave.
    async fn copy(&self, table: &str) {
        self.sql(&format!(
            "CREATE TABLE {{s}}.{table} (LIKE public.{table} INCLUDING ALL);
             INSERT INTO {{s}}.{table} OVERRIDING SYSTEM VALUE SELECT * FROM public.{table};
             ANALYZE {{s}}.{table}"
        ))
        .await;
    }

    /// `(nombre, válido)` de los índices vectoriales del esquema.
    async fn indexes(&self) -> Vec<(String, bool)> {
        self.sql(
            "SELECT ic.relname, i.indisvalid FROM pg_index i
             JOIN pg_class ic ON ic.oid = i.indexrelid
             JOIN pg_am am ON am.oid = ic.relam AND am.amname IN ('hnsw', 'ivfflat')
             WHERE ic.relnamespace = $${s}$$::regnamespace ORDER BY 1",
        )
        .await
        .rows
        .into_iter()
        .map(|r| (r[0].as_str().unwrap().to_string(), r[1] == json!(true)))
        .collect()
    }

    /// El índice que usa una búsqueda desde esa fila.
    async fn index_used(&self, target: VectorTarget, id: Value, metric: Metric) -> Option<String> {
        let request = SearchRequest {
            target,
            source: SearchSource::Row {
                key: json!({ "id": id }).as_object().unwrap().clone(),
            },
            metric,
            filters: Vec::new(),
            limit: 5,
            compare: false,
        };
        let found = self.db().search_vectors(&request, None).await.unwrap();
        assert_eq!(found.result.rows.len(), 5);
        found.index
    }
}

fn forms(indexes: &VectorIndexes) -> Vec<(IndexMethod, VectorType)> {
    let options = indexes.options.iter();
    options.map(|o| (o.method, o.stored_as)).collect()
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn offers_what_each_column_admits() {
    use IndexMethod::{Hnsw, Ivfflat};
    use VectorType::{Bit, Halfvec, Sparsevec, Vector};
    let test = connected("vectores").await;
    let db = &test.app.db;
    let both = vec![
        (Hnsw, Vector),
        (Hnsw, Halfvec),
        (Ivfflat, Vector),
        (Ivfflat, Halfvec),
    ];
    for (table, column, options, note, lists) in [
        ("documentos", "embedding", both.clone(), None, 20),
        ("mezclada", "embedding", both, Some("vectores de 16"), 1),
        (
            "grandes",
            "embedding",
            vec![(Hnsw, Halfvec), (Ivfflat, Halfvec)],
            Some("halfvec"),
            1,
        ),
        (
            "medias",
            "embedding",
            vec![(Hnsw, Halfvec), (Ivfflat, Halfvec)],
            None,
            1,
        ),
        (
            "ralas",
            "embedding",
            vec![(Hnsw, Sparsevec)],
            Some("1000 valores"),
            1,
        ),
        (
            "binarias",
            "huella",
            vec![(Hnsw, Bit), (Ivfflat, Bit)],
            None,
            1,
        ),
        (
            "vacia",
            "embedding",
            vec![(Hnsw, Vector), (Hnsw, Halfvec)],
            Some("ivfflat"),
            1,
        ),
        ("puntos_vista", "v", vec![], Some("vista"), 1),
    ] {
        let found = db
            .vector_indexes(&target(table, column), None)
            .await
            .unwrap();
        assert!(found.indexes.is_empty(), "{table}");
        assert_eq!(forms(&found), options, "{table}");
        assert_eq!(found.suggested_lists, lists, "{table}");
        match note {
            Some(text) => assert!(found.note.unwrap().contains(text), "{table}"),
            None => assert_eq!(found.note, None, "{table}"),
        }
    }
    let bits = db.vector_indexes(&target("binarias", "huella"), None).await;
    let bits = bits.unwrap();
    assert_eq!(bits.options[0].metrics, [Metric::Hamming, Metric::Jaccard]);
    assert_eq!(bits.options[1].metrics, [Metric::Hamming]);

    let test = connected("sinext").await;
    let error = test.app.db.vector_indexes(&target("t", "v"), None).await;
    assert!(error.unwrap_err().contains("no tiene instalada"));
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn describes_the_indexes_of_a_column() {
    let scratch = Scratch::new("vectores").await;
    scratch
        .sql(
            "CREATE TABLE {s}.t (id int PRIMARY KEY, v vector(3), \"Otro V\" vector(3), sin vector);
             INSERT INTO {s}.t SELECT n, ARRAY[n, 1, 2]::vector, ARRAY[1, n, 2]::vector, ARRAY[1, n]::vector
                FROM generate_series(1, 200) n;
             CREATE INDEX a_hnsw ON {s}.t USING hnsw (v vector_l2_ops) WITH (m = 8, ef_construction = 40) WHERE id > 5;
             CREATE INDEX b_ivf ON {s}.t USING ivfflat (\"Otro V\" vector_ip_ops) WITH (lists = 7);
             CREATE INDEX c_media ON {s}.t USING hnsw ((v::halfvec(3)) halfvec_cosine_ops);
             CREATE INDEX d_parte ON {s}.t USING hnsw ((subvector(v, 1, 2)::vector(2)) vector_l1_ops);
             CREATE INDEX e_bits ON {s}.t USING hnsw ((binary_quantize(v)::bit(3)) bit_hamming_ops);
             CREATE INDEX f_sin ON {s}.t USING hnsw ((sin::vector(2)) vector_l2_ops) WHERE vector_dims(sin) = 2;
             CREATE INDEX g_btree ON {s}.t (v)",
        )
        .await;
    let db = scratch.db();
    let found = db
        .vector_indexes(&scratch.target("t", "v"), None)
        .await
        .unwrap();
    let names: Vec<_> = found.indexes.iter().map(|i| i.name.as_str()).collect();
    assert_eq!(names, ["a_hnsw", "c_media", "d_parte", "e_bits"]);

    let plain = &found.indexes[0];
    assert_eq!(plain.schema, scratch.schema);
    assert_eq!(
        (plain.method, plain.metric),
        (IndexMethod::Hnsw, Metric::L2)
    );
    assert_eq!(plain.expression, "v");
    assert_eq!(plain.predicate.as_deref(), Some("id > 5"));
    assert_eq!((plain.m, plain.ef_construction), (Some(8), Some(40)));
    assert_eq!(plain.lists, None);
    assert!(plain.valid && plain.size_bytes > 0);
    assert!(plain.definition.starts_with("CREATE INDEX a_hnsw"));

    let half = &found.indexes[1];
    assert_eq!((half.stored_as, half.m), (VectorType::Halfvec, None));
    assert_eq!(half.expression, "(v::halfvec(3))");
    assert_eq!(found.indexes[3].stored_as, VectorType::Bit);

    let other = db
        .vector_indexes(&scratch.target("t", "Otro V"), None)
        .await;
    let other = other.unwrap().indexes;
    assert_eq!(other.len(), 1);
    assert_eq!(other[0].method, IndexMethod::Ivfflat);
    assert_eq!(other[0].metric, Metric::InnerProduct);
    assert_eq!(other[0].lists, Some(7));

    // Solo los que guardan el vector entero sirven para buscarlo.
    let whole = async |column: &str| {
        let target = scratch.target("t", column);
        db.operate(Purpose::Read, async |client| {
            load(client, &Resolved::load(client, &target).await?).await
        })
        .await
        .unwrap()
        .iter()
        .map(|f| f.whole_dimensions())
        .collect::<Vec<_>>()
    };
    assert_eq!(whole("v").await, [Some(3), Some(3), None, None]);
    assert_eq!(whole("sin").await, [Some(2)]);
    // También si la extensión queda fuera del `search_path`.
    scratch.sql("SET search_path = ''").await;
    assert_eq!(whole("v").await, [Some(3), Some(3), None, None]);
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn creates_exactly_what_it_showed_and_the_search_uses_it() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    for table in ["documentos", "mezclada", "grandes", "medias", "ralas"] {
        scratch.copy(table).await;
    }
    scratch.copy("binarias").await;
    let schema = sql::quote_ident(&scratch.schema);

    let mut full = new_index(
        scratch.target("medias", "embedding"),
        64,
        "medias_l1",
        Metric::L1,
    );
    full.stored_as = VectorType::Halfvec;
    full.m = Some(8);
    full.ef_construction = Some(32);
    full.concurrently = true;
    assert_eq!(
        db.vector_index_sql(&full, None).await.unwrap(),
        format!(
            "CREATE INDEX CONCURRENTLY \"medias_l1\" ON {schema}.\"medias\"\nUSING hnsw (\"embedding\" \"public\".\"halfvec_l1_ops\")\nWITH (m = 8, ef_construction = 32)"
        )
    );
    let mut partial = new_index(
        scratch.target("mezclada", "embedding"),
        16,
        "Mezclada \"16\"",
        Metric::Cosine,
    );
    partial.stored_as = VectorType::Halfvec;
    assert_eq!(
        db.vector_index_sql(&partial, None).await.unwrap(),
        format!(
            "CREATE INDEX \"Mezclada \"\"16\"\"\" ON {schema}.\"mezclada\"\nUSING hnsw ((\"embedding\"::\"public\".\"halfvec\"(16)) \"public\".\"halfvec_cosine_ops\")\nWHERE \"public\".\"vector_dims\"(\"embedding\") = 16"
        )
    );

    let mut long = new_index(
        scratch.target("grandes", "embedding"),
        3072,
        "grandes_ip",
        Metric::InnerProduct,
    );
    long.stored_as = VectorType::Halfvec;
    let mut sparse = new_index(
        scratch.target("ralas", "embedding"),
        1000,
        "ralas_l2",
        Metric::L2,
    );
    sparse.stored_as = VectorType::Sparsevec;
    let mut bits = new_index(
        scratch.target("binarias", "huella"),
        64,
        "binarias_j",
        Metric::Jaccard,
    );
    bits.stored_as = VectorType::Bit;
    let mut lists = new_index(
        scratch.target("documentos", "embedding"),
        384,
        "documentos_ivf",
        Metric::Cosine,
    );
    lists.method = IndexMethod::Ivfflat;
    lists.lists = Some(20);

    // Las tablas chicas se recorren enteras más rápido.
    scratch.sql("SET enable_seqscan = off").await;
    let sixteen = scratch
        .value("SELECT id FROM {s}.mezclada WHERE vector_dims(embedding) = 16 LIMIT 1")
        .await;
    for options in [full, partial, long, sparse, bits, lists] {
        db.create_vector_index(&options, Some("crear"))
            .await
            .unwrap_or_else(|e| panic!("{}: {e}", options.name));
        let found = db.vector_indexes(&options.target, None).await.unwrap();
        assert_eq!(found.indexes.len(), 1);
        let index = &found.indexes[0];
        assert_eq!(index.name, options.name);
        assert_eq!(index.metric, options.metric);
        assert_eq!(index.stored_as, options.stored_as);
        assert_eq!((index.m, index.lists), (options.m, options.lists));
        assert!(index.valid);

        let id = match options.target.table.name.as_str() {
            "mezclada" => sixteen.clone(),
            _ => json!(600),
        };
        let id = if options.name == "grandes_ip" {
            json!(7)
        } else {
            id
        };
        let used = scratch
            .index_used(options.target.clone(), id, options.metric)
            .await;
        assert_eq!(used.as_ref(), Some(&options.name));
    }
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn creates_indexes_when_the_extension_is_in_another_schema() {
    let scratch = Scratch::new("aparte").await;
    scratch
        .sql(
            "CREATE TABLE {s}.notas (id int PRIMARY KEY, embedding extensions.vector);
             INSERT INTO {s}.notas SELECT id, embedding FROM public.notas; ANALYZE {s}.notas",
        )
        .await;
    let options = new_index(
        scratch.target("notas", "embedding"),
        16,
        "notas_l2",
        Metric::L2,
    );
    scratch
        .db()
        .create_vector_index(&options, None)
        .await
        .unwrap();
    scratch.sql("SET enable_seqscan = off").await;
    let used = scratch.index_used(options.target, json!(5), Metric::L2);
    assert_eq!(used.await.as_deref(), Some("notas_l2"));
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn rejects_what_would_fail_before_starting() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    scratch
        .sql(
            "CREATE TABLE {s}.t (id int, v vector(3)); INSERT INTO {s}.t VALUES (1, '[1,2,3]');
             CREATE TABLE {s}.larga (v vector(4096));
             CREATE TABLE {s}.partida (id int, v vector(3)) PARTITION BY RANGE (id);
             CREATE TABLE {s}.partida_1 PARTITION OF {s}.partida FOR VALUES FROM (0) TO (100)",
        )
        .await;
    let base = |table: &str| {
        let dimensions = if table == "larga" { 4096 } else { 3 };
        new_index(
            scratch.target(table, "v"),
            dimensions,
            "nuevo",
            Metric::Cosine,
        )
    };
    // La tabla se volvió a crear con otra dimensión después de mostrarla.
    let changed = CreateVectorIndex {
        dimensions: 2,
        ..base("t")
    };
    let hamming = CreateVectorIndex {
        metric: Metric::Hamming,
        ..base("t")
    };
    let l1 = CreateVectorIndex {
        method: IndexMethod::Ivfflat,
        metric: Metric::L1,
        ..base("t")
    };
    let taken = CreateVectorIndex {
        name: "larga".to_string(),
        ..base("t")
    };
    let without_blocking = CreateVectorIndex {
        concurrently: true,
        ..base("partida")
    };
    let narrow = CreateVectorIndex {
        m: Some(50),
        ..base("t")
    };
    for (options, expected) in [
        (hamming, "no admite un índice hnsw"),
        (l1, "no admite un índice ivfflat"),
        (base("larga"), "hasta 4000"),
        (taken, "Elegí otro nombre"),
        (without_blocking, "particionada"),
        (narrow, "poné 100 o más"),
        (changed, "ahora tiene 3 dimensiones"),
    ] {
        let shown = db.vector_index_sql(&options, None).await.unwrap_err();
        assert!(shown.contains(expected), "{shown}");
        let created = db.create_vector_index(&options, None).await.unwrap_err();
        assert_eq!(created, shown);
    }
    let view = new_index(target("puntos_vista", "v"), 3, "nuevo", Metric::Cosine);
    let error = db.vector_index_sql(&view, None).await.unwrap_err();
    assert!(error.contains("vista no se puede indexar"), "{error}");
    assert!(scratch.indexes().await.is_empty());
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn a_partitioned_table_works_through_its_parts() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    scratch
        .sql(
            "CREATE TABLE {s}.t (id int PRIMARY KEY, embedding vector(384)) PARTITION BY RANGE (id);
             CREATE TABLE {s}.uno PARTITION OF {s}.t FOR VALUES FROM (0) TO (1500);
             CREATE TABLE {s}.dos PARTITION OF {s}.t FOR VALUES FROM (1500) TO (3000);
             INSERT INTO {s}.t SELECT id, embedding FROM public.documentos WHERE id < 3000;
             ANALYZE {s}.uno; ANALYZE {s}.dos; SET enable_seqscan = off",
        )
        .await;
    let options = new_index(
        scratch.target("t", "embedding"),
        384,
        "partes",
        Metric::Cosine,
    );
    db.create_vector_index(&options, None).await.unwrap();
    let found = db.vector_indexes(&options.target, None).await.unwrap();
    assert_eq!(found.suggested_lists, 2, "suma las filas de las partes");
    let index = &found.indexes[0];
    assert!(index.valid && index.size_bytes > 0, "suma lo de las partes");
    let used = scratch.index_used(options.target, json!(1000), Metric::Cosine);
    assert!(used.await.is_some());
    scratch.finish().await;
}

/// Un índice que tarda varios segundos en crearse.
async fn slow_index(scratch: &Scratch) -> CreateVectorIndex {
    scratch.copy("documentos").await;
    CreateVectorIndex {
        ef_construction: Some(1000),
        m: Some(48),
        ..new_index(
            scratch.target("documentos", "embedding"),
            384,
            "lento",
            Metric::Cosine,
        )
    }
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn cancelling_shows_progress_and_leaves_nothing_behind() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    let mut options = slow_index(&scratch).await;
    assert!(db
        .vector_index_progress(&options.target)
        .await
        .unwrap()
        .is_none());

    for concurrently in [true, false] {
        options.concurrently = concurrently;
        let (result, seen) =
            tokio::join!(db.create_vector_index(&options, Some("indice")), async {
                let mut seen = Vec::new();
                let limit = Instant::now() + Duration::from_secs(20);
                // Hasta ver que avanza.
                while Instant::now() < limit {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    if let Some(progress) = db.vector_index_progress(&options.target).await.unwrap()
                    {
                        let advancing = progress.percent.is_some_and(|p| p > 0.0);
                        seen.push(progress);
                        if advancing {
                            break;
                        }
                    }
                }
                db.cancel_query("indice").await.unwrap();
                seen
            });
        let error = result.unwrap_err();
        assert_eq!(error, "Consulta cancelada.");
        let last = seen.last().expect("no informó ningún avance");
        assert_eq!(last.phase, "Agregando los vectores al índice");
        // Sin CONCURRENTLY, las demás conexiones no lo ven hasta que termina.
        let shown = last.index.as_deref().map(|name| name.starts_with("lento"));
        assert_eq!(shown, concurrently.then_some(true));
        assert!((0.0..100.0).contains(&last.percent.unwrap()));
        assert!(scratch.indexes().await.is_empty(), "{concurrently}");
        let progress = db.vector_index_progress(&options.target).await.unwrap();
        assert!(progress.is_none());
    }
    // El nombre quedó libre.
    options.ef_construction = None;
    options.m = None;
    options.concurrently = true;
    db.create_vector_index(&options, Some("indice"))
        .await
        .unwrap();
    assert_eq!(scratch.indexes().await, [("lento".to_string(), true)]);
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn a_failed_creation_is_cleaned_up_but_never_the_index_of_someone_else() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    // hnsw no admite más de 1000 valores distintos de cero: falla con el índice ya anotado.
    scratch
        .sql(
            "CREATE TABLE {s}.densas (id int PRIMARY KEY, e sparsevec(2000));
             INSERT INTO {s}.densas VALUES (1, '{1:1}/2000');
             INSERT INTO {s}.densas SELECT 2, array_fill(1::real, ARRAY[2000])::vector::sparsevec",
        )
        .await;
    let options = CreateVectorIndex {
        stored_as: VectorType::Sparsevec,
        concurrently: true,
        ..new_index(scratch.target("densas", "e"), 2000, "falla", Metric::L2)
    };
    let error = db.create_vector_index(&options, None).await.unwrap_err();
    assert!(error.contains("non-zero"), "{error}");
    assert!(scratch.indexes().await.is_empty());

    // Uno inválido que ya estaba lo dejó otro: ni se empieza ni se borra.
    scratch
        .db()
        .execute_query(
            &format!(
                "CREATE INDEX CONCURRENTLY falla ON {}.densas USING hnsw (e sparsevec_l2_ops)",
                sql::quote_ident(&scratch.schema)
            ),
            None,
        )
        .await
        .unwrap_err();
    let left = [("falla".to_string(), false)];
    assert_eq!(scratch.indexes().await, left);
    let error = db.create_vector_index(&options, None).await.unwrap_err();
    assert!(error.contains("Elegí otro nombre"), "{error}");
    assert_eq!(scratch.indexes().await, left);

    // Y no se usa para buscar ni para medir.
    let found = db.vector_indexes(&options.target, None).await.unwrap();
    assert!(!found.indexes[0].valid);
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn says_so_if_what_was_left_cannot_be_deleted() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    // Como queda uno a medio crear.
    scratch
        .sql(
            "CREATE TABLE {s}.t (v vector(2)); INSERT INTO {s}.t VALUES ('[1,2]');
             CREATE INDEX sobra ON {s}.t USING hnsw (v vector_l2_ops);
             UPDATE pg_index SET indisvalid = false WHERE indexrelid = $${s}.sobra$$::regclass",
        )
        .await;
    let session = db.separate_client().await.unwrap();
    // No llegó a crearse nada.
    discard(&session, &scratch.schema, "no existe")
        .await
        .unwrap();

    // Otra sesión lo está usando y no lo suelta: el error lo nombra.
    let table = scratch.target("t", "v").table;
    let holder = db.separate_client().await.unwrap();
    let hold = format!("BEGIN; LOCK TABLE {} IN SHARE MODE", table.quoted());
    holder.batch_execute(&hold).await.unwrap();
    let started = Instant::now();
    let error = discard(&session, &scratch.schema, "sobra").await;
    let error = error.unwrap_err();
    assert!(started.elapsed() < Duration::from_secs(20));
    assert!(
        error.contains("\"sobra\"") && error.contains("DROP INDEX"),
        "{error}"
    );
    assert!(!error.starts_with(CANCELLED));
    holder.batch_execute("ROLLBACK").await.unwrap();

    discard(&session, &scratch.schema, "sobra").await.unwrap();
    assert!(scratch.indexes().await.is_empty());

    // Detrás de un pooler, esta conexión la usa después otro cliente: tiene que quedar igual.
    let changed = "SELECT name, setting FROM pg_settings WHERE source = 'session'
                   AND name NOT IN ('DateStyle', 'IntervalStyle', 'extra_float_digits')";
    let changed: Vec<serde_json::Value> = fetch(&session, changed).await.unwrap();
    assert!(changed.is_empty(), "{changed:?}");
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn an_index_that_took_the_name_in_the_meantime_is_not_deleted() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    let schema = sql::quote_ident(&scratch.schema);
    let other = db.separate_client().await.unwrap();
    let holder = db.separate_client().await.unwrap();
    for cancel in [false, true] {
        scratch
            .sql(
                "DROP TABLE IF EXISTS {s}.t; CREATE TABLE {s}.t (v vector(2));
                 INSERT INTO {s}.t VALUES ('[1,2]')",
            )
            .await;
        let options = CreateVectorIndex {
            concurrently: true,
            ..new_index(scratch.target("t", "v"), 2, "disputado", Metric::L2)
        };
        let hold = format!("BEGIN; LOCK TABLE {schema}.t IN SHARE MODE");
        other.batch_execute(&hold).await.unwrap();
        holder.batch_execute(&hold).await.unwrap();
        let ours = db.create_vector_index(&options, Some("nuestro"));
        let (result, ()) = tokio::join!(ours, async {
            // La nuestra ya vio que el nombre estaba libre y espera la tabla.
            let waiting = "SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a USING (pid)
                           WHERE NOT l.granted AND a.query LIKE 'CREATE INDEX%disputado%'";
            let limit = Instant::now() + Duration::from_secs(10);
            while scratch.value(waiting).await != json!(1) {
                assert!(Instant::now() < limit, "no llegó a esperar la tabla");
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            // Inválido, como si al otro también se le hubiera cortado.
            let create = format!(
                "CREATE INDEX disputado ON {schema}.t USING hnsw (v vector_l2_ops);
                 UPDATE pg_index SET indisvalid = false WHERE indexrelid = $${schema}.disputado$$::regclass;
                 COMMIT"
            );
            other.batch_execute(&create).await.unwrap();
            if cancel {
                db.cancel_query("nuestro").await.unwrap();
            }
            holder.batch_execute("COMMIT").await.unwrap();
        });
        let error = result.unwrap_err();
        let expected = match cancel {
            true => "Consulta cancelada.",
            false => "Elegí otro nombre",
        };
        assert!(error.contains(expected), "{error}");
        assert_eq!(scratch.indexes().await, [("disputado".to_string(), false)]);
    }
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn a_backup_keeps_the_vectors_and_their_index() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    scratch
        .sql(
            "CREATE TABLE {s}.t (id int PRIMARY KEY, v vector(3), h halfvec(2), r sparsevec(9), b bit(40), libre vector);
             INSERT INTO {s}.t SELECT n, ARRAY[n, 0.1, -n]::vector, ARRAY[n, 0.5]::halfvec, '{3:0.25}/9', n::bit(40),
                CASE WHEN n % 2 = 0 THEN ARRAY[n, 1]::vector ELSE ARRAY[n]::vector END FROM generate_series(1, 300) n;
             INSERT INTO {s}.t (id) VALUES (301);
             CREATE INDEX t_hnsw ON {s}.t USING hnsw (v vector_cosine_ops) WITH (m = 8, ef_construction = 40);
             CREATE INDEX t_media ON {s}.t USING hnsw ((v::halfvec(3)) halfvec_l2_ops);
             CREATE INDEX t_libre ON {s}.t USING hnsw ((libre::vector(2)) vector_l2_ops) WHERE vector_dims(libre) = 2",
        )
        .await;
    let dump = async || {
        scratch
            .sql("SELECT t::text FROM {s}.t ORDER BY id")
            .await
            .rows
    };
    let definitions = async || {
        let found = db
            .vector_indexes(&scratch.target("t", "v"), None)
            .await
            .unwrap();
        let free = db.vector_indexes(&scratch.target("t", "libre"), None).await;
        found
            .indexes
            .into_iter()
            .chain(free.unwrap().indexes)
            .map(|i| (i.definition, i.valid))
            .collect::<Vec<_>>()
    };
    let (rows, indexes) = (dump().await, definitions().await);
    assert_eq!((rows.len(), indexes.len()), (301, 3));

    let dir = tempfile::tempdir().unwrap();
    let options = ExportOptions {
        format: Format::SqlBackup,
        path: dir.path().join("respaldo.sql"),
        include_headers: true,
        pretty_json: false,
    };
    let table = scratch.target("t", "v").table;
    db.export_table(&table, &[], &options).await.unwrap();
    scratch.sql("DROP TABLE {s}.t").await;
    if let Err(e) = db.import_sql(&options.path).await {
        panic!("{e}\n{}", std::fs::read_to_string(&options.path).unwrap());
    }
    assert_eq!(dump().await, rows);
    assert_eq!(definitions().await, indexes);
    scratch.finish().await;
}

/// Una tabla que cambió de modelo: primero están los vectores viejos, más cortos.
pub(in crate::vectors) async fn migrated(scratch: &Scratch) {
    scratch
        .sql(
            "CREATE TABLE {s}.migrada (id int PRIMARY KEY, v vector);
             INSERT INTO {s}.migrada SELECT n, ARRAY[n % 7, n % 5, 1]::vector FROM generate_series(1, 1500) n;
             INSERT INTO {s}.migrada SELECT n, ARRAY[n % 7, n % 5, 1, 2]::vector FROM generate_series(1501, 9000) n",
        )
        .await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn an_index_covers_the_most_common_dimension_of_the_whole_table() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    migrated(&scratch).await;
    let target = scratch.target("migrada", "v");
    let found = db.vector_indexes(&target, None).await.unwrap();
    assert_eq!(found.dimensions, Some(4));
    assert!(found.note.unwrap().contains("vectores de 4"));

    // Se crea lo que se mostró, aunque mientras tanto cambien los datos.
    scratch.sql("DELETE FROM {s}.migrada WHERE id > 1600").await;
    let options = new_index(target.clone(), 4, "cuatro", Metric::L2);
    let shown = db.vector_index_sql(&options, None).await.unwrap();
    assert!(shown.contains("(4)") && shown.ends_with("= 4"), "{shown}");
    db.create_vector_index(&options, None).await.unwrap();
    let found = db.vector_indexes(&target, None).await.unwrap();
    assert!(found.indexes[0].expression.contains("vector(4)"));
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn suggests_lists_for_the_rows_that_there_are_now() {
    let scratch = Scratch::new("vectores").await;
    // Las estadísticas son de cuando estaba vacía, o de cuando tenía la mitad.
    scratch
        .sql(
            "CREATE TABLE {s}.t (id int, v vector(2)) WITH (autovacuum_enabled = false);
             ANALYZE {s}.t; INSERT INTO {s}.t SELECT n, '[1,2]' FROM generate_series(1, 30000) n",
        )
        .await;
    let target = scratch.target("t", "v");
    let lists = async || {
        let found = scratch.db().vector_indexes(&target, None).await.unwrap();
        found.suggested_lists
    };
    assert_eq!(lists().await, 30);
    scratch
        .sql("ANALYZE {s}.t; INSERT INTO {s}.t SELECT * FROM {s}.t")
        .await;
    let doubled = lists().await;
    assert!((58..=62).contains(&doubled), "{doubled}");
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn lists_the_indexes_even_if_the_rows_cannot_be_read() {
    let scratch = Scratch::new("vectores").await;
    let role = format!("sin_lectura_{}", uuid::Uuid::new_v4().simple());
    scratch
        .sql(&format!(
            "CREATE TABLE {{s}}.t (id int, v vector); INSERT INTO {{s}}.t VALUES (1, '[1,2]');
             CREATE INDEX t_hnsw ON {{s}}.t USING hnsw ((v::vector(2)) vector_l2_ops);
             CREATE ROLE {role}; GRANT USAGE ON SCHEMA {{s}} TO {role}"
        ))
        .await;
    let target = scratch.target("t", "v");
    let mut found = Vec::new();
    for start in ["", "BEGIN;"] {
        scratch.sql(&format!("{start} SET ROLE {role}")).await;
        found.push(scratch.db().vector_indexes(&target, None).await);
        // Lo que falla en la pantalla no arruina la transacción del editor.
        assert_eq!(scratch.value("SELECT 1").await, json!(1));
        scratch.sql("RESET ROLE; COMMIT").await;
    }
    scratch
        .sql(&format!("DROP OWNED BY {role}; DROP ROLE {role}"))
        .await;
    scratch.finish().await;
    for found in found {
        let found = found.unwrap();
        assert_eq!(found.indexes[0].name, "t_hnsw");
        assert!(found.options.is_empty());
        assert!(found.note.unwrap().contains("permiso"));
    }
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn reading_the_indexes_of_a_locked_table_can_be_cancelled() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    scratch
        .sql("CREATE TABLE {s}.t (v vector); INSERT INTO {s}.t VALUES ('[1,2]')")
        .await;
    let options = new_index(scratch.target("t", "v"), 2, "nuevo", Metric::L2);
    let holder = db.separate_client().await.unwrap();
    let hold = format!(
        "BEGIN; LOCK TABLE {} IN ACCESS EXCLUSIVE MODE",
        options.target.table.quoted()
    );
    holder.batch_execute(&hold).await.unwrap();
    let cut = async || {
        tokio::time::sleep(Duration::from_millis(300)).await;
        db.cancel_query("lista").await
    };
    let limit = Duration::from_secs(5);
    let list = tokio::time::timeout(limit, db.vector_indexes(&options.target, Some("lista")));
    let (list, cancelled) = tokio::join!(list, cut());
    cancelled.unwrap();
    let list = list.expect("sigue esperando la tabla").map(|_| ());
    assert_eq!(list.unwrap_err(), "Consulta cancelada.");

    let shown = tokio::time::timeout(limit, db.vector_index_sql(&options, Some("lista")));
    let (shown, cancelled) = tokio::join!(shown, cut());
    cancelled.unwrap();
    let shown = shown.expect("sigue esperando la tabla");
    assert_eq!(shown.unwrap_err(), "Consulta cancelada.");
    holder.batch_execute("ROLLBACK").await.unwrap();
    scratch.finish().await;
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn an_index_of_another_kind_is_not_shown_as_progress() {
    let scratch = Scratch::new("vectores").await;
    let db = scratch.db();
    scratch
        .sql(
            "CREATE FUNCTION {s}.lenta(int) RETURNS int LANGUAGE plpgsql IMMUTABLE AS
                'BEGIN PERFORM pg_sleep(0.01); RETURN $1; END';
             CREATE TABLE {s}.t (id int, v vector(2));
             INSERT INTO {s}.t SELECT n, '[1,2]' FROM generate_series(1, 120) n",
        )
        .await;
    let target = scratch.target("t", "v");
    let other = db.separate_client().await.unwrap();
    let create = format!(
        "CREATE INDEX comun ON {} ({}.lenta(id))",
        target.table.quoted(),
        sql::quote_ident(&scratch.schema)
    );
    let (created, ()) = tokio::join!(other.batch_execute(&create), async {
        let running = "SELECT count(*) FROM pg_stat_progress_create_index p
                       WHERE p.relid = $${s}.t$$::regclass";
        let limit = Instant::now() + Duration::from_secs(5);
        while scratch.value(running).await != json!(1) {
            assert!(Instant::now() < limit, "no empezó");
        }
        let progress = db.vector_index_progress(&target).await.unwrap();
        assert!(progress.is_none(), "{progress:?}");
    });
    created.unwrap();
    scratch.finish().await;
}
