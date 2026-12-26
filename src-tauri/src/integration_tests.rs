//! Pruebas contra un PostgreSQL real. Cada una crea sus propios esquemas y los
//! borra al terminar.
//!
//! `TEST_DATABASE_URL=postgresql://... cargo test -- --include-ignored`

use crate::connection_profile::{ConnectionConfig, Environment, ProfileDetails, SslMode};
use crate::connections::{ConnectionInput, Connections};
use crate::export::{ExportOptions, Format};
use crate::simple_db::*;
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::time::{Duration, Instant};

struct Fixture {
    app: Connections,
    schema: String,
    dir: tempfile::TempDir,
    vault: String,
}

fn url() -> String {
    std::env::var("TEST_DATABASE_URL").expect("definí TEST_DATABASE_URL")
}

fn by_url() -> ConnectionInput {
    ConnectionInput {
        connection_string: Some(url()),
        ..Default::default()
    }
}

fn details(value: Value) -> ProfileDetails {
    serde_json::from_value(value).unwrap()
}

fn object(value: Value) -> Map<String, Value> {
    value.as_object().unwrap().clone()
}

/// Datos para llegar a la base por un intermediario que demora cada conexión, en
/// orden, los milisegundos indicados.
async fn behind_proxy(delays: &'static [u64]) -> ConnectionInput {
    let (mut config, password) = ConnectionConfig::parse(&url()).unwrap();
    let server = (config.host.clone(), config.port);
    let proxy = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    config.host = "127.0.0.1".into();
    config.port = proxy.local_addr().unwrap().port();
    config.ssl_mode = SslMode::Disable;
    tokio::spawn(async move {
        for delay in delays {
            let (mut client, _) = proxy.accept().await.unwrap();
            let server = server.clone();
            tokio::spawn(async move {
                pause(*delay).await;
                let mut server = tokio::net::TcpStream::connect(server).await.unwrap();
                let _ = tokio::io::copy_bidirectional(&mut client, &mut server).await;
            });
        }
    });
    ConnectionInput {
        config: Some(config),
        password,
        ..Default::default()
    }
}

async fn pause(milliseconds: u64) {
    tokio::time::sleep(Duration::from_millis(milliseconds)).await;
}

impl Fixture {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let id = uuid::Uuid::new_v4().simple().to_string();
        let vault = format!("postgressadmin_test_{id}");
        let app = Connections::open(&dir.path().join("conexiones.json"), &vault).unwrap();
        app.connect(&by_url()).await.unwrap();
        // Mayúsculas, espacio y comilla: si algo no cita bien, falla.
        let fixture = Self {
            app,
            schema: format!("Pr\"ueba {}", &id[..12]),
            dir,
            vault,
        };
        fixture.sql("CREATE SCHEMA {s}").await;
        fixture
    }

    fn with_schema(&self, query: &str) -> String {
        query.replace("{s}", &crate::sql::quote_ident(&self.schema))
    }

    async fn try_sql(&self, query: &str) -> Result<QueryResult, String> {
        self.app
            .db
            .execute_query(&self.with_schema(query), None)
            .await
    }

    async fn sql(&self, query: &str) -> QueryResult {
        self.try_sql(query)
            .await
            .unwrap_or_else(|e| panic!("{query}\n{e}"))
    }

    /// Como la ejecuta el editor, con un id para poder cancelarla.
    async fn run(&self, query: &str, id: &str) -> Result<QueryResult, String> {
        let query = self.with_schema(query);
        self.app.db.execute_query(&query, Some(id)).await
    }

    /// Otra aplicación conectada a la misma base.
    async fn other_app(&self) -> Connections {
        let app = Connections::open(&self.dir.path().join("otra.json"), &self.vault).unwrap();
        app.connect(&by_url()).await.unwrap();
        app
    }

    /// Cierra la sesión desde el servidor, como hace Neon por inactividad.
    async fn kill(&self, killer: &Connections) {
        let pid = self.sql("SELECT pg_backend_pid()").await.rows[0][0].clone();
        let kill = format!("SELECT pg_terminate_backend({pid})");
        killer.db.execute_query(&kill, None).await.unwrap();
        pause(200).await;
    }

    fn table(&self, name: &str) -> TableRef {
        TableRef {
            schema: self.schema.clone(),
            name: name.to_string(),
        }
    }

    async fn browse(&self, request: Value) -> Result<QueryResult, String> {
        let mut request = object(request);
        let name = request["table"].clone();
        request.insert(
            "table".into(),
            json!({ "schema": self.schema, "name": name }),
        );
        request.entry("page").or_insert(json!(1));
        request.entry("page_size").or_insert(json!(100));
        let request = serde_json::from_value(Value::Object(request)).unwrap();
        self.app.db.browse_table(&request, Some("tabla")).await
    }

    async fn export(&self, table: &str, format: Format) -> Result<String, String> {
        let options = self.options(format);
        self.app
            .db
            .export_table(&self.table(table), &[], &options)
            .await?;
        Ok(std::fs::read_to_string(options.path).unwrap())
    }

    fn options(&self, format: Format) -> ExportOptions {
        ExportOptions {
            format,
            path: self.dir.path().join("export.txt"),
            include_headers: true,
            pretty_json: false,
        }
    }

    async fn import(
        &self,
        content: impl AsRef<[u8]>,
    ) -> Result<crate::export::ImportSummary, String> {
        let path = self.dir.path().join("import.sql");
        std::fs::write(&path, content).unwrap();
        self.app.db.import_sql(&path).await
    }

    /// Todas las filas como texto exacto, para comparar antes y después.
    async fn dump(&self, table: &str) -> Vec<Vec<Value>> {
        self.sql(&format!("SELECT t::text FROM {{s}}.{table} t ORDER BY 1"))
            .await
            .rows
    }

    async fn finish(self) {
        self.app.db.disconnect();
        self.app.connect(&by_url()).await.unwrap();
        self.sql("DROP SCHEMA {s} CASCADE").await;
    }
}

/// Una columna de cada tipo problemático y textos pensados para romper el SQL.
async fn create_everything_table(f: &Fixture) {
    f.sql(
        "CREATE TYPE {s}.\"Estado\" AS ENUM ('activo', 'dado de baja', 'o''tro');
         CREATE SEQUENCE {s}.numeros START 100 INCREMENT 5;
         CREATE TABLE {s}.todo (
            id bigint GENERATED ALWAYS AS IDENTITY (START 7) PRIMARY KEY,
            corto smallint, entero int4, grande int8,
            precio numeric(30,10), flotante float8, simple float4,
            activo boolean NOT NULL DEFAULT true,
            texto text DEFAULT 'sin; definir', codigo varchar(20) COLLATE \"C\",
            clave uuid, datos jsonb, crudo json,
            etiquetas text[], matriz int[][], estado {s}.\"Estado\" DEFAULT 'activo',
            estados {s}.\"Estado\"[],
            fecha date, hora time, momento timestamp, zona timestamptz, lapso interval,
            binario bytea, ip inet, rango int4range,
            numero int DEFAULT nextval('{s}.numeros'),
            doble numeric GENERATED ALWAYS AS (precio * 2) STORED,
            \"Columna rara\"\"\" text,
            CONSTRAINT \"precio positivo\" CHECK (precio IS NULL OR precio >= 0),
            UNIQUE (codigo)
         );
         CREATE INDEX \"índice raro\" ON {s}.todo (lower(texto)) WHERE activo"
            .replace("nextval('{s}.numeros')", "nextval('{s}.numeros'::regclass)")
            .as_str(),
    )
    .await;
    f.sql(
        r#"INSERT INTO {s}.todo (corto, entero, grande, precio, flotante, simple, activo, texto, codigo,
              clave, datos, crudo, etiquetas, matriz, estado, estados, fecha, hora, momento, zona, lapso,
              binario, ip, rango, "Columna rara""")
           VALUES
            (1, -2147483648, 9223372036854775807, 12345678901234567890.1234567891, 0.1, 1.1, true,
             E'a; b -- c ''d'' $1 $$ \\ \n ñandú 🐘', 'x', '00000000-0000-0000-0000-000000000001',
             '{"a": [1, null, "b;''"]}', '{"z":1,  "a":2}', ARRAY['a,b', 'c"d', NULL, ''], '{{1,2},{3,4}}',
             'o''tro', ARRAY['activo', 'dado de baja']::{s}."Estado"[],
             '2024-02-29', '23:59:59.999999', '2024-01-01 00:00:00.123456', '2024-06-01 12:00:00-03',
             '1 year 2 mons -3 days 04:05:06', '\x00ff5c27', '192.168.0.1/24', '[1,10)', 'NULL'),
            (NULL, NULL, NULL, NULL, 'NaN', '-Infinity', false, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
             NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
            (0, 0, 0, 0, 1e300, 3.4e38, true, '', '', NULL, 'null', '[]', '{}', '{}', 'activo', '{}',
             '0044-03-15 BC', '00:00', 'infinity', '-infinity', '0', '', '::1', 'empty', '')"#,
    )
    .await;
}

macro_rules! needs_database {
    ($(async fn $name:ident($f:ident) $body:block)*) => {$(
        #[tokio::test]
        #[ignore = "necesita TEST_DATABASE_URL"]
        async fn $name() {
            let $f = Fixture::new().await;
            $body
            $f.finish().await;
        }
    )*};
}

needs_database! {
    async fn reads_every_type_without_losing_data(f) {
        create_everything_table(&f).await;
        let result = f.sql("SELECT * FROM {s}.todo ORDER BY id").await;
        let value = |row: usize, column: &str| {
            result.rows[row][result.columns.iter().position(|c| c == column).unwrap()].clone()
        };
        assert_eq!(value(0, "entero"), json!(-2147483648));
        assert_eq!(value(0, "grande"), json!("9223372036854775807"));
        assert_eq!(value(2, "grande"), json!(0));
        assert_eq!(value(0, "precio"), json!("12345678901234567890.1234567891"));
        assert_eq!(value(0, "flotante"), json!(0.1));
        assert_eq!(value(1, "flotante"), json!("NaN"));
        assert_eq!(value(0, "activo"), json!(true));
        assert_eq!(value(0, "texto"), json!("a; b -- c 'd' $1 $$ \\ \n ñandú 🐘"));
        assert_eq!(value(2, "texto"), json!(""));
        assert_eq!(value(1, "texto"), Value::Null);
        assert_eq!(value(0, "estado"), json!("o'tro"));
        assert_eq!(value(0, "datos"), json!(r#"{"a": [1, null, "b;'"]}"#));
        assert_eq!(value(0, "etiquetas"), json!(r#"{"a,b","c\"d",NULL,""}"#));
        assert_eq!(value(0, "fecha"), json!("2024-02-29"));
        let precio = result.columns.iter().position(|c| c == "precio").unwrap();
        assert_eq!(result.column_types[precio], "numeric");
    }

    async fn empty_results_still_have_columns(f) {
        f.sql("CREATE TABLE {s}.vacia (id int, nombre text)").await;
        let result = f.sql("SELECT * FROM {s}.vacia").await;
        assert_eq!(result.columns, ["id", "nombre"]);
        assert_eq!(result.column_types, ["int4", "text"]);
        assert!(result.rows.is_empty());
    }

    async fn reports_affected_rows_and_clear_errors(f) {
        f.sql("CREATE TABLE {s}.t (id int PRIMARY KEY)").await;
        assert_eq!(f.sql("INSERT INTO {s}.t SELECT generate_series(1, 7)").await.rows_affected, 7);
        let many = f.sql("DELETE FROM {s}.t WHERE id < 3; SELECT 1 AS uno; SELECT count(*) AS n FROM {s}.t").await;
        assert_eq!((many.rows_affected, many.columns, many.rows), (2, vec!["n".into()], vec![vec![json!("5")]]));

        let error = f.try_sql("INSERT INTO {s}.t VALUES (5)").await.unwrap_err();
        assert!(error.contains("Detalle:") && error.contains("5"), "{error}");
        assert_eq!(f.sql("UPDATE {s}.t SET id = id + 10 WHERE id > 5 RETURNING id").await.rows_affected, 2);
        assert_eq!(f.sql("SELECT * FROM {s}.t").await.rows_affected, 0);
        assert!(f.try_sql(" -- nada ").await.is_err());
        assert!(f.try_sql("COPY {s}.t TO STDOUT").await.unwrap_err().contains("Exportar"));
        assert!(f.try_sql("COPY {s}.t FROM stdin").await.unwrap_err().contains("--inserts"));
        assert_eq!(f.sql("SELECT 1").await.rows, [[json!(1)]], "la conexión sigue sana");
    }

    async fn follows_the_transaction_opened_in_the_editor(f) {
        f.sql("CREATE TABLE {s}.t (id int PRIMARY KEY)").await;
        f.sql("BEGIN").await;
        assert!(f.app.status().in_transaction);
        f.sql("INSERT INTO {s}.t VALUES (1)").await;
        assert!(f.export("t", Format::Csv).await.unwrap_err().contains("transacción abierta"));

        let error = f.try_sql("INSERT INTO {s}.t VALUES (1)").await.unwrap_err();
        assert!(error.contains("Detalle:"), "muestra el error original: {error}");
        assert!(f.app.status().in_transaction, "quedó abortada, falta ROLLBACK");
        f.sql("ROLLBACK").await;
        assert!(!f.app.status().in_transaction);
        assert!(f.sql("SELECT * FROM {s}.t").await.rows.is_empty());

        assert!(f.try_sql("BEGIN; INSERT INTO {s}.t VALUES (1), (1)").await.is_err());
        assert!(f.app.status().in_transaction, "BEGIN sí se ejecutó");
        f.sql("ROLLBACK").await;
        assert!(f.try_sql("SELECT 1/0").await.is_err());
        assert!(!f.app.status().in_transaction);
    }

    async fn pages_never_repeat_or_skip_rows(f) {
        // Muchos empates en `grupo`; la segunda tabla no tiene clave primaria.
        f.sql("CREATE TABLE {s}.con_clave (id int PRIMARY KEY, grupo int);
               CREATE TABLE {s}.sin_clave (id int, grupo int);
               INSERT INTO {s}.con_clave SELECT n, n % 3 FROM generate_series(1, 250) n;
               INSERT INTO {s}.sin_clave SELECT * FROM {s}.con_clave;
               CREATE VIEW {s}.vista AS SELECT * FROM {s}.con_clave").await;
        for table in ["con_clave", "sin_clave"] {
            let mut seen = HashSet::new();
            for page in 1..=5 {
                let result = f.browse(json!({
                    "table": table, "page": page, "page_size": 50, "order_by": "grupo", "descending": true
                })).await.unwrap();
                let pagination = result.pagination.unwrap();
                assert_eq!((pagination.total_rows, pagination.has_more), (250, page < 5));
                assert!(result.rows.iter().all(|r| seen.insert(r[0].to_string())), "{table}: fila repetida");
            }
            assert_eq!(seen.len(), 250);
        }
        assert_eq!(f.browse(json!({ "table": "vista" })).await.unwrap().rows.len(), 100);
        assert!(f.browse(json!({ "table": "no_existe" })).await.is_err());
    }

    async fn pages_of_partitioned_and_inherited_tables_are_stable(f) {
        // La posición física se repite entre las tablas hijas.
        f.sql("CREATE TABLE {s}.por_partes (id int, grupo int) PARTITION BY HASH (id);
               CREATE TABLE {s}.p0 PARTITION OF {s}.por_partes FOR VALUES WITH (MODULUS 2, REMAINDER 0);
               CREATE TABLE {s}.p1 PARTITION OF {s}.por_partes FOR VALUES WITH (MODULUS 2, REMAINDER 1);
               CREATE TABLE {s}.madre (id int, grupo int);
               CREATE TABLE {s}.hija () INHERITS ({s}.madre)").await;
        let client = f.app.db.separate_client().await.unwrap();
        for table in ["por_partes", "madre"] {
            let relation = Relation::load(&client, &f.table(table)).await.unwrap();
            assert_eq!(relation.stable_order(), ["tableoid", "ctid"], "{table}");
            assert!(f.browse(json!({ "table": table, "order_by": "grupo" })).await.is_ok());
        }
    }

    async fn filters_are_literal_and_safe(f) {
        create_everything_table(&f).await;
        let ids = |filters: Value| {
            let f = &f;
            async move {
                let result = f.browse(json!({ "table": "todo", "filters": filters })).await?;
                Ok::<_, String>(result.rows.iter().map(|r| r[0].as_i64().unwrap()).collect::<Vec<_>>())
            }
        };
        let filter = |column: &str, operator: &str, value: &str| {
            json!([{ "column": column, "operator": operator, "value": value }])
        };
        assert_eq!(ids(filter("texto", "CONTAINS", "$1 $$ \\")).await.unwrap(), [7]);
        assert_eq!(ids(filter("texto", "CONTAINS", "A; B -- C")).await.unwrap(), [7]);
        assert_eq!(ids(filter("texto", "CONTAINS", "ñandú")).await.unwrap(), [7]);
        assert_eq!(ids(filter("texto", "=", "")).await.unwrap(), [9]);
        assert_eq!(ids(filter("texto", "IS NULL", "")).await.unwrap(), [8]);
        assert_eq!(ids(filter("entero", "<", "0")).await.unwrap(), [7]);
        assert_eq!(ids(filter("datos", "ILIKE", "%B;%")).await.unwrap(), [7]);
        assert_eq!(ids(filter("estado", "=", "o'tro")).await.unwrap(), [7]);
        assert_eq!(ids(filter("texto", "=", "' OR true --")).await.unwrap(), Vec::<i64>::new());
        assert!(ids(filter("entero", "=", "hola")).await.is_err());
        assert!(ids(filter("entero", "= 1 OR 1 =", "1")).await.is_err());
        assert_eq!(ids(json!([
            { "column": "activo", "operator": "=", "value": "true" },
            { "column": "entero", "operator": ">=", "value": "0" }
        ])).await.unwrap(), [9]);
    }

    async fn edits_rows_and_returns_them_as_stored(f) {
        create_everything_table(&f).await;
        let table = f.table("todo");
        let columns = f.sql("SELECT * FROM {s}.todo LIMIT 0").await.columns;
        let at = |name: &str| columns.iter().position(|c| c == name).unwrap();

        let tricky = "O'Brien; -- $1 \\ \"x\"";
        let row = f.app.db.update_row(&table, &object(json!({ "id": 8 })), &object(json!({
            "texto": tricky, "precio": "1.5", "activo": true, "entero": 42,
            "datos": "{\"b\":1,\"a\":null}", "etiquetas": "{x,\"y z\"}", "fecha": null,
            "Columna rara\"": "NULL"
        }))).await.unwrap().unwrap();
        assert_eq!(row[at("texto")], json!(tricky));
        assert_eq!(row[at("precio")], json!("1.5000000000"));
        assert_eq!(row[at("doble")], json!("3.0000000000"), "la columna generada se recalcula");
        assert_eq!(row[at("datos")], json!("{\"a\": null, \"b\": 1}"));
        assert_eq!(row[at("fecha")], Value::Null);
        assert_eq!(row[at("Columna rara\"")], json!("NULL"), "el texto NULL no es un nulo");

        let missing = object(json!({ "id": 999 }));
        assert!(f.app.db.update_row(&table, &missing, &object(json!({ "entero": 1 }))).await.unwrap().is_none());
        let bad = f.app.db.update_row(&table, &object(json!({ "id": 8 })), &object(json!({ "estado": "x" }))).await;
        assert!(bad.unwrap_err().contains("Estado"));
        assert!(f.app.db.update_row(&table, &Map::new(), &object(json!({ "entero": 1 }))).await.is_err());

        let inserted = f.app.db.insert_row(&table, &Map::new()).await.unwrap().unwrap();
        assert_eq!((&inserted[at("id")], &inserted[at("texto")]), (&json!(10), &json!("sin; definir")));
        let inserted = f.app.db.insert_row(&table, &object(json!({ "entero": 5 }))).await.unwrap().unwrap();
        assert_eq!(inserted[at("numero")], json!(120));

        assert_eq!(f.app.db.delete_row(&table, &object(json!({ "id": 8 }))).await.unwrap(), 1);
        assert_eq!(f.app.db.delete_row(&table, &object(json!({ "id": 8 }))).await.unwrap(), 0);
        assert!(f.app.db.delete_row(&table, &Map::new()).await.is_err());
        assert_eq!(f.dump("todo").await.len(), 4);
    }

    async fn describes_tables(f) {
        create_everything_table(&f).await;
        f.sql("CREATE TABLE {s}.padre (a int, b int, PRIMARY KEY (b, a));
               CREATE TABLE {s}.hija (id serial PRIMARY KEY, x int, y int,
                                      FOREIGN KEY (y, x) REFERENCES {s}.padre (b, a));
               CREATE VIEW {s}.vista AS SELECT 1 AS uno;
               CREATE MATERIALIZED VIEW {s}.materializada AS SELECT 2 AS dos;
               CREATE FUNCTION {s}.sumar(a int, b int DEFAULT 1) RETURNS int LANGUAGE sql AS 'SELECT a + b'").await;

        let metadata = f.app.db.get_table_metadata(&f.table("todo")).await.unwrap();
        let column = |name: &str| metadata.columns.iter().find(|c| c.name == name).unwrap();
        assert_eq!(column("estado").enum_values.as_ref().unwrap(), &["activo", "dado de baja", "o'tro"]);
        assert_eq!(column("precio").data_type, "numeric(30,10)");
        assert!(column("id").is_primary_key && column("id").identity_always);
        assert!(column("doble").is_generated && !column("activo").is_nullable);

        let keys = f.app.db.get_table_metadata(&f.table("hija")).await.unwrap().foreign_keys;
        assert_eq!(keys.len(), 1);
        assert_eq!(keys[0].referenced_schema, f.schema);
        assert_eq!((&keys[0].columns[..], &keys[0].referenced_columns[..]),
                   (&["y".to_string(), "x".to_string()][..], &["b".to_string(), "a".to_string()][..]));

        let own = |schemas: Vec<String>| schemas.iter().filter(|s| **s == f.schema).count();
        assert_eq!(own(f.app.db.get_tables().await.unwrap().into_iter().map(|t| t.schema).collect()), 3);
        assert_eq!(own(f.app.db.get_views().await.unwrap().into_iter().map(|t| t.schema).collect()), 2);
        let functions = f.app.db.get_stored_procedures().await.unwrap();
        let function = functions.iter().find(|p| p.schema == f.schema).unwrap();
        assert_eq!(function.arguments, "a integer, b integer DEFAULT 1");
        assert!(f.app.db.get_statistics().await.unwrap().table_count >= 3);
    }

    async fn columns_included_in_the_primary_key_are_not_part_of_it(f) {
        f.sql("CREATE TABLE {s}.t (id int, extra json, PRIMARY KEY (id) INCLUDE (extra));
               INSERT INTO {s}.t VALUES (2, '{}'), (1, '{}')").await;
        let metadata = f.app.db.get_table_metadata(&f.table("t")).await.unwrap();
        let key: Vec<_> = metadata.columns.iter().filter(|c| c.is_primary_key).map(|c| &c.name).collect();
        assert_eq!(key, ["id"]);
        // `json` no se puede comparar: ordenar o buscar por esa columna falla.
        let page = f.browse(json!({ "table": "t" })).await.unwrap();
        assert_eq!(page.rows.len(), 2);
        f.app.db.delete_row(&f.table("t"), &object(json!({ "id": 1 }))).await.unwrap();
        assert_eq!(f.sql("SELECT id FROM {s}.t").await.rows, [[json!(2)]]);
    }

    async fn creates_and_drops_indexes(f) {
        create_everything_table(&f).await;
        let mut options = CreateIndexOptions {
            name: "por \"texto\"".into(),
            table: f.table("todo"),
            columns: vec!["texto".into(), "Columna rara\"".into()],
            is_unique: false,
            index_type: "btree".into(),
            where_clause: Some("activo".into()),
        };
        f.app.db.create_index(&options).await.unwrap();
        let indexes = f.app.db.get_table_indexes(&f.table("todo")).await.unwrap();
        assert!(indexes[0].is_primary);
        let created = indexes.iter().find(|i| i.name == options.name).unwrap();
        assert_eq!(created.columns, ["texto", "\"Columna rara\"\"\""]);
        assert!(indexes.iter().any(|i| i.columns == ["lower(texto)"]));

        f.app.db.drop_index(&f.schema, &options.name).await.unwrap();
        assert_eq!(f.app.db.get_table_indexes(&f.table("todo")).await.unwrap().len(), indexes.len() - 1);
        options.index_type = "btree (id); DROP TABLE x; --".into();
        assert!(f.app.db.create_index(&options).await.is_err());
        options.index_type = "btree".into();
        options.where_clause = Some(f.with_schema("activo; DROP TABLE {s}.todo"));
        assert!(f.app.db.create_index(&options).await.is_err());
        assert_eq!(f.dump("todo").await.len(), 3, "la condición no puede traer otra sentencia");
    }

    async fn insert_export_restores_identical_rows(f) {
        create_everything_table(&f).await;
        let before = f.dump("todo").await;
        for format in [Format::SqlInsert, Format::SqlSeed] {
            let file = f.export("todo", format).await.unwrap();
            f.sql("TRUNCATE {s}.todo RESTART IDENTITY").await;
            let summary = f.import(file).await.unwrap();
            assert_eq!(summary.rows_affected, 3);
            assert_eq!(f.dump("todo").await, before);
        }
        // La identidad sigue después de los ids importados.
        let next = f.app.db.insert_row(&f.table("todo"), &Map::new()).await.unwrap().unwrap();
        assert_eq!(next[0], json!(10));

        // SEED se puede repetir; INSERT choca y no deja nada a medias.
        let seed = f.export("todo", Format::SqlSeed).await.unwrap();
        assert_eq!(f.import(seed).await.unwrap().rows_affected, 0);
        let insert = f.export("todo", Format::SqlInsert).await.unwrap();
        assert!(f.import(insert).await.unwrap_err().contains("No se aplicó ningún cambio"));
    }

    async fn full_backup_recreates_the_table(f) {
        create_everything_table(&f).await;
        f.sql("CREATE TABLE {s}.usuarios (id serial PRIMARY KEY, jefe int REFERENCES {s}.usuarios ON DELETE CASCADE);
               INSERT INTO {s}.usuarios SELECT n, nullif(251 - n, 0) FROM generate_series(1, 250) n;
               SELECT setval(pg_get_serial_sequence('{s}.usuarios', 'id'), 400)").await;
        for table in ["todo", "usuarios"] {
            let rows = f.dump(table).await;
            let file = f.export(table, Format::SqlBackup).await.unwrap();
            assert!(f.import(&file).await.is_err(), "no pisa una tabla que ya existe");
            assert_eq!(f.dump(table).await, rows);

            f.sql(&format!("DROP TABLE {{s}}.{table}")).await;
            if table == "todo" {
                f.sql("DROP TYPE {s}.\"Estado\"; DROP SEQUENCE {s}.numeros").await;
            }
            f.import(&file).await.unwrap_or_else(|e| panic!("{e}\n{file}"));
            assert_eq!(f.dump(table).await, rows);

            // Volver a exportar tiene que dar exactamente la misma estructura.
            let again = f.export(table, Format::SqlBackup).await.unwrap();
            let without_date = |s: &str| s.lines().filter(|l| !l.starts_with("--")).collect::<Vec<_>>().join("\n");
            assert_eq!(without_date(&again), without_date(&file));
        }
        let next = f.app.db.insert_row(&f.table("usuarios"), &Map::new()).await.unwrap().unwrap();
        assert_eq!(next[0], json!(401));
    }

    async fn backup_survives_dollar_quotes_in_the_names(f) {
        // Antes el bloque DO iba entre $enum$, y estos nombres lo cerraban antes de tiempo.
        f.sql(r#"CREATE TYPE {s}."raro $enum$; '\" AS ENUM ('$enum$', '$enum$;', E'it''s \\ $$', '$1');
                 CREATE TYPE {s}.vacio AS ENUM ();
                 CREATE TABLE {s}."$enum$" (id int, estado {s}."raro $enum$; '\" DEFAULT '$enum$;', nada {s}.vacio);
                 INSERT INTO {s}."$enum$" VALUES (1, '$enum$'), (2, E'it''s \\ $$'), (3, DEFAULT)"#).await;
        let rows = f.dump("\"$enum$\"").await;
        assert_eq!(rows.len(), 3);
        let file = f.export("$enum$", Format::SqlBackup).await.unwrap();
        f.sql("DROP TABLE {s}.\"$enum$\"").await;
        f.sql(r#"DROP TYPE {s}."raro $enum$; '\"; DROP TYPE {s}.vacio"#).await;
        f.import(&file).await.unwrap_or_else(|e| panic!("{e}\n{file}"));
        assert_eq!(f.dump("\"$enum$\"").await, rows);

        // Con el tipo ya creado, el respaldo lo reutiliza.
        f.sql("DROP TABLE {s}.\"$enum$\"").await;
        f.import(&file).await.unwrap_or_else(|e| panic!("{e}\n{file}"));
    }

    async fn filtered_exports_match_what_the_screen_shows(f) {
        // Los operadores de citext viven en `public`: sin él, comparar distingue mayúsculas.
        f.sql("CREATE EXTENSION IF NOT EXISTS citext SCHEMA public").await;
        f.sql("CREATE TABLE {s}.t (correo public.citext); INSERT INTO {s}.t VALUES ('ANA@x'), ('eva@x')").await;
        let filter = json!([{ "column": "correo", "operator": "=", "value": "ana@X" }]);
        assert_eq!(f.browse(json!({ "table": "t", "filters": filter })).await.unwrap().rows, [[json!("ANA@x")]]);
        let filters: Vec<Filter> = serde_json::from_value(filter).unwrap();
        for format in [Format::Csv, Format::Json, Format::SqlInsert] {
            let summary = f.app.db.export_table(&f.table("t"), &filters, &f.options(format)).await.unwrap();
            assert_eq!(summary.rows, 1);
        }
    }

    async fn data_export_of_a_self_referencing_table_can_be_imported(f) {
        f.sql("CREATE TABLE {s}.arbol (id int PRIMARY KEY, padre int REFERENCES {s}.arbol);
               INSERT INTO {s}.arbol SELECT n, nullif(n + 1, 251) FROM generate_series(1, 250) n").await;
        let file = f.export("arbol", Format::SqlInsert).await.unwrap();
        f.sql("TRUNCATE {s}.arbol").await;
        assert_eq!(f.import(file).await.unwrap().rows_affected, 250);
    }

    async fn exports_big_tables_and_filtered_rows(f) {
        f.sql("CREATE TABLE {s}.grande (id int PRIMARY KEY, nombre text);
               INSERT INTO {s}.grande SELECT n, 'fila ' || n FROM generate_series(1, 4001) n;
               CREATE VIEW {s}.vista AS SELECT * FROM {s}.grande").await;
        for format in [Format::Csv, Format::Json] {
            assert!(f.export("vista", format).await.unwrap().contains("fila 4001"));
        }
        assert!(f.export("vista", Format::SqlInsert).await.unwrap_err().contains("CSV o JSON"));
        let csv = f.export("grande", Format::Csv).await.unwrap();
        assert_eq!(csv.lines().count(), 4002);
        assert!(csv.starts_with("id,nombre\r\n1,fila 1\r\n"));
        let json: Vec<Value> = serde_json::from_str(&f.export("grande", Format::Json).await.unwrap()).unwrap();
        assert_eq!((json.len(), &json[4000]), (4001, &json!({ "id": 4001, "nombre": "fila 4001" })));

        let filters = [Filter { column: "id".into(), operator: "<=".into(), value: "3".into() }];
        let summary = f.app.db
            .export_table(&f.table("grande"), &filters, &f.options(Format::SqlInsert)).await.unwrap();
        assert_eq!(summary.rows, 3);
        f.sql("DELETE FROM {s}.grande").await;
        assert_eq!(f.export("grande", Format::Csv).await.unwrap(), "id,nombre\r\n");
        assert_eq!(f.export("grande", Format::Json).await.unwrap(), "[]\n");
        assert!(!f.export("grande", Format::SqlInsert).await.unwrap().contains("INSERT"));
    }

    async fn json_export_keeps_types(f) {
        create_everything_table(&f).await;
        let text = f.export("todo", Format::Json).await.unwrap();
        assert!(text.contains("12345678901234567890.1234567891"), "sin redondear");
        let rows: Vec<Value> = serde_json::from_str(&text).unwrap();
        assert_eq!(rows[0]["datos"], json!({ "a": [1, null, "b;'"] }));
        assert_eq!(rows[0]["etiquetas"], json!(["a,b", "c\"d", null, ""]));
        assert_eq!(rows[1]["flotante"], json!("NaN"));
    }

    async fn import_is_all_or_nothing(f) {
        f.sql("CREATE TABLE {s}.t (id int PRIMARY KEY, nota text)").await;
        let good = f.with_schema("-- encabezado; con punto y coma\nINSERT INTO {s}.t VALUES (1, 'a;b -- c');\n/* x */ INSERT INTO {s}.t VALUES (2, $$d;'e$$);");
        assert_eq!(f.import(format!("\u{feff}{good}")).await.unwrap().statements, 2);
        assert_eq!(f.dump("t").await, [[json!("(1,\"a;b -- c\")")], [json!("(2,d;'e)")]]);

        let bad = f.with_schema("INSERT INTO {s}.t VALUES (3, 'ñ');\nINSERT INTO {s}.t VALUES (4, 'x');\nINSERT INTO {s}.no_existe VALUES (1);");
        let error = f.import(bad).await.unwrap_err();
        assert!(error.starts_with("Línea 3:") && error.contains("No se aplicó"), "{error}");
        assert_eq!(f.dump("t").await.len(), 2);

        let partial = f.with_schema("BEGIN; INSERT INTO {s}.t VALUES (5); COMMIT; SELECT 1/0;");
        assert!(f.import(partial).await.unwrap_err().contains("aplicado en parte"));
        assert_eq!(f.dump("t").await.len(), 3);

        assert!(f.import(f.with_schema("BEGIN; DELETE FROM {s}.t;")).await.unwrap_err().contains("COMMIT"));
        assert!(f.import("COPY t FROM stdin;\n1\n\\.\n").await.unwrap_err().contains("--inserts"));
        assert!(f.import(b"SELECT '\xf1'").await.unwrap_err().contains("UTF-8"));
        assert_eq!(f.dump("t").await.len(), 3);

        // Como los dumps de pg_dump: no tiene que afectar a la sesión del editor.
        f.import("\\restrict abc\nSELECT pg_catalog.set_config('search_path', '', false);\n\\unrestrict abc\n").await.unwrap();
        assert_ne!(f.sql("SHOW search_path").await.rows, [[json!("\"\"")]]);
    }

    async fn saved_connection_works_after_a_restart(f) {
        let path = f.dir.path().join("conexiones.json");
        let saved = f.app.save(None, details(json!({ "name": "Prueba", "environment": "production", "autoConnect": true })), &by_url()).unwrap();
        let stored = std::fs::read_to_string(&path).unwrap();
        assert!(!stored.contains("w:rd"), "la contraseña no va al archivo");

        // Otra instancia equivale a cerrar y volver a abrir la aplicación.
        let reopened = Connections::open(&path, &f.vault).unwrap();
        let status = reopened.auto_connect().await.unwrap().unwrap();
        assert!(status.connected);
        assert_eq!(status.profile_name.as_deref(), Some("Prueba"));
        assert_eq!(reopened.db.execute_query("SELECT 1", None).await.unwrap().rows, [[json!(1)]]);
        assert_eq!(reopened.list()[0].use_count, 1);

        // Editar sin escribir la contraseña conserva la guardada.
        let fields = ConnectionInput { config: Some(saved.config.clone()), ..Default::default() };
        reopened.save(Some(&saved.id), details(json!({ "name": "Otro nombre" })), &fields).unwrap();
        assert!(reopened.connect_saved(&saved.id).await.unwrap().connected);
        assert!(reopened.test(Some(&saved.id), &fields).await.unwrap().server_version.starts_with("1"));
        assert!(reopened.auto_connect().await.unwrap().is_none());

        let wrong = ConnectionInput { password: Some("incorrecta".into()), ..fields.clone() };
        assert!(reopened.test(None, &wrong).await.unwrap_err().contains("Usuario o contraseña"));
        assert!(reopened.connect(&wrong).await.is_err());
        assert!(reopened.status().connected, "un intento fallido no corta la conexión actual");

        reopened.delete(&saved.id).unwrap();
        assert!(reopened.list().is_empty());
        assert_eq!(crate::credential_vault::CredentialVault::new(&f.vault).get(&saved.id).unwrap(), None);
        assert_eq!(reopened.status().profile_id, None);
        assert!(reopened.connect_saved(&saved.id).await.is_err());
    }

    async fn reconnects_when_the_server_drops_the_connection(f) {
        let killer = f.other_app().await;
        f.kill(&killer).await;
        assert_eq!(f.sql("SELECT 1").await.rows, [[json!(1)]], "reconecta sola");

        f.sql("CREATE TABLE {s}.t (id int)").await;
        f.sql("BEGIN").await;
        f.sql("INSERT INTO {s}.t VALUES (1)").await;
        f.kill(&killer).await;
        let error = f.try_sql("COMMIT").await.unwrap_err();
        assert!(error.contains("transacción abierta"), "avisa que se perdieron los cambios: {error}");
        assert!(!f.app.status().in_transaction);
        assert!(f.sql("SELECT * FROM {s}.t").await.rows.is_empty());
    }

    async fn a_row_is_only_touched_with_its_whole_key(f) {
        f.sql("CREATE TABLE {s}.t (tenant int, id int, v text, PRIMARY KEY (tenant, id));
               INSERT INTO {s}.t VALUES (1, 1, 'a'), (1, 2, 'a'), (2, 1, 'a');
               CREATE TABLE {s}.madre (id int PRIMARY KEY, v text);
               CREATE TABLE {s}.hija () INHERITS ({s}.madre);
               INSERT INTO {s}.madre VALUES (1, 'a');
               INSERT INTO {s}.hija VALUES (1, 'a')").await;
        let changes = object(json!({ "v": "b" }));
        f.sql("BEGIN").await;
        f.sql("INSERT INTO {s}.t VALUES (3, 1, 'a')").await;
        for (table, key, reason) in [
            ("t", json!({ "tenant": 1 }), "Actualizá la tabla"),
            ("t", json!({ "tenant": 1, "v": "a" }), "Actualizá la tabla"),
            ("t", json!({ "tenant": 1, "id": 1, "v": "a" }), "Actualizá la tabla"),
            // La clave de la madre no impide que una hija la repita.
            ("madre", json!({ "id": 1 }), "más de una fila"),
        ] {
            let (table, key) = (f.table(table), object(key));
            let error = f.app.db.update_row(&table, &key, &changes).await.unwrap_err();
            assert!(error.contains(reason), "{key:?}: {error}");
            let error = f.app.db.delete_row(&table, &key).await.unwrap_err();
            assert!(error.contains(reason), "{key:?}: {error}");
        }
        f.sql("COMMIT").await;
        assert_eq!(f.sql("SELECT v FROM {s}.t UNION ALL SELECT v FROM {s}.madre").await.rows,
                   vec![[json!("a")]; 6], "no se tocó nada y la transacción siguió en pie");

        let (table, key) = (f.table("t"), object(json!({ "id": 1, "tenant": 1 })));
        let row = f.app.db.update_row(&table, &key, &changes).await.unwrap().unwrap();
        assert_eq!(row, [json!(1), json!(1), json!("b")]);
        assert_eq!(f.app.db.delete_row(&table, &key).await.unwrap(), 1);
        assert_eq!(f.sql("SELECT * FROM {s}.t").await.row_count, 3);
    }

    async fn a_failed_transaction_is_never_shown_as_committed(f) {
        f.sql("CREATE TABLE {s}.t (id int PRIMARY KEY)").await;
        f.sql("BEGIN").await;
        f.sql("INSERT INTO {s}.t VALUES (1)").await;
        assert!(f.try_sql("INSERT INTO {s}.t VALUES (1)").await.is_err());
        for confirm in ["COMMIT", "end;", "COMMIT AND CHAIN", "PREPARE TRANSACTION 'x'", "SELECT 1; COMMIT"] {
            let error = f.try_sql(confirm).await.expect_err(confirm);
            assert!(error.contains("falló") && error.contains("ROLLBACK"), "{confirm}: {error}");
            assert!(f.app.status().in_transaction, "{confirm}: no se ejecutó nada");
        }
        // Estas sí confirman algo: primero salen de la transacción que falló.
        f.sql("ROLLBACK; BEGIN; INSERT INTO {s}.t VALUES (2); COMMIT").await;
        f.sql("BEGIN; INSERT INTO {s}.t VALUES (3); SAVEPOINT a").await;
        assert!(f.try_sql("INSERT INTO {s}.t VALUES (3)").await.is_err());
        f.sql("ROLLBACK TO a; COMMIT").await;
        assert!(!f.app.status().in_transaction);
        assert_eq!(f.sql("SELECT * FROM {s}.t ORDER BY id").await.rows, [[json!(2)], [json!(3)]]);
    }

    async fn a_transaction_cut_in_the_middle_of_a_query_is_not_forgotten(f) {
        f.sql("CREATE TABLE {s}.t (id int)").await;
        let killer = f.other_app().await;
        let pid = f.sql("SELECT pg_backend_pid()").await.rows[0][0].clone();
        f.sql("BEGIN; INSERT INTO {s}.t VALUES (1)").await;
        let (cut, ()) = tokio::join!(f.try_sql("SELECT pg_sleep(20)"), async {
            pause(300).await;
            let kill = format!("SELECT pg_terminate_backend({pid})");
            killer.db.execute_query(&kill, None).await.unwrap();
        });
        assert!(cut.is_err());
        pause(200).await;
        // Si se olvidara, esta fila quedaría confirmada sola y sin la primera.
        let error = f.try_sql("INSERT INTO {s}.t VALUES (2)").await.unwrap_err();
        assert!(error.contains("transacción abierta"), "{error}");
        assert!(!f.app.status().in_transaction);
        assert!(f.sql("SELECT * FROM {s}.t").await.rows.is_empty());
    }

    async fn a_query_that_is_never_sent_leaves_the_transaction_open(f) {
        f.sql("CREATE TABLE {s}.t (id int)").await;
        f.sql("BEGIN; INSERT INTO {s}.t VALUES (1)").await;
        let error = f.try_sql("SELECT 'a\0b'").await.unwrap_err();
        assert!(error.contains("carácter nulo"), "{error}");
        assert!(f.app.status().in_transaction);
        f.sql("COMMIT").await;
        assert_eq!(f.sql("SELECT * FROM {s}.t").await.row_count, 1);
    }

    async fn an_error_in_the_grid_does_not_spoil_the_open_transaction(f) {
        f.sql("CREATE TABLE {s}.t (id int PRIMARY KEY, datos json, n int);
               INSERT INTO {s}.t VALUES (1, '{}', 1)").await;
        let (table, key) = (f.table("t"), object(json!({ "id": 1 })));
        f.sql("BEGIN; UPDATE {s}.t SET n = 2").await;
        let filter = json!([{ "column": "n", "operator": "=", "value": "hola" }]);
        assert!(f.browse(json!({ "table": "t", "order_by": "datos" })).await.is_err());
        assert!(f.browse(json!({ "table": "t", "filters": filter })).await.is_err());
        assert!(f.app.db.update_row(&table, &key, &object(json!({ "n": "1o" }))).await.is_err());
        assert!(f.app.db.insert_row(&table, &key).await.is_err(), "clave repetida");
        let error = f.app.db.drop_index(&f.schema, "no existe").await.unwrap_err();
        assert!(error.contains("does not exist") || error.contains("no existe"), "{error}");
        // Lo que sí funciona queda dentro de la misma transacción.
        f.app.db.insert_row(&table, &object(json!({ "id": 2 }))).await.unwrap();
        assert_eq!(f.browse(json!({ "table": "t" })).await.unwrap().row_count, 2);
        f.sql("COMMIT").await;
        assert_eq!(f.sql("SELECT id, n FROM {s}.t ORDER BY id").await.rows, [[json!(1), json!(2)], [json!(2), Value::Null]]);
    }

    async fn a_table_that_does_not_answer_can_be_cancelled(f) {
        f.sql("CREATE TABLE {s}.t (id int); CREATE TABLE {s}.trabada (id int)").await;
        let other = f.other_app().await;
        other.db.execute_query(&f.with_schema("BEGIN; LOCK TABLE {s}.trabada"), None).await.unwrap();
        for in_transaction in [false, true] {
            if in_transaction {
                f.sql("BEGIN; INSERT INTO {s}.t VALUES (1)").await;
            }
            let browse = tokio::time::timeout(Duration::from_secs(5), f.browse(json!({ "table": "trabada" })));
            let (browse, ()) = tokio::join!(browse, async {
                pause(300).await;
                f.app.db.cancel_query("tabla").await.unwrap();
            });
            assert_eq!(browse.expect("sigue esperando el bloqueo").unwrap_err(), "Consulta cancelada.");
            // No quedó nada corriendo que demore lo siguiente.
            let next = tokio::time::timeout(Duration::from_secs(2), f.sql("SELECT 1"));
            assert_eq!(next.await.expect("quedó algo corriendo").rows, [[json!(1)]]);
        }
        f.sql("COMMIT").await;
        assert_eq!(f.sql("SELECT * FROM {s}.t").await.row_count, 1);
        other.disconnect();
    }

    async fn a_change_stopped_by_a_trigger_is_not_a_missing_row(f) {
        f.sql("CREATE TABLE {s}.t (id int PRIMARY KEY, v text, borrado bool DEFAULT false);
               INSERT INTO {s}.t VALUES (1, 'a'), (2, 'a');
               CREATE FUNCTION {s}.marcar() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
                 EXECUTE format('UPDATE %I.t SET borrado = true WHERE id = $1', TG_TABLE_SCHEMA) USING OLD.id;
                 RETURN NULL; END $$;
               CREATE TRIGGER al_borrar BEFORE DELETE ON {s}.t FOR EACH ROW EXECUTE FUNCTION {s}.marcar();
               CREATE FUNCTION {s}.no() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
               CREATE TRIGGER al_editar BEFORE UPDATE OF v ON {s}.t FOR EACH ROW EXECUTE FUNCTION {s}.no()").await;
        let table = f.table("t");
        for (id, in_transaction) in [(1, false), (2, true)] {
            if in_transaction {
                f.sql("BEGIN").await;
            }
            let key = object(json!({ "id": id }));
            let error = f.app.db.update_row(&table, &key, &object(json!({ "v": "b" }))).await.unwrap_err();
            assert!(error.contains("trigger"), "{error}");
            let error = f.app.db.delete_row(&table, &key).await.unwrap_err();
            assert!(error.contains("trigger"), "{error}");
        }
        f.sql("COMMIT").await;
        assert_eq!(f.sql("SELECT DISTINCT borrado FROM {s}.t").await.rows, [[json!(true)]], "lo que hizo el trigger queda");
        assert_eq!(f.app.db.delete_row(&table, &object(json!({ "id": 9 }))).await.unwrap(), 0);
    }

    async fn restoring_a_backup_never_rewinds_a_shared_sequence(f) {
        f.sql("CREATE SEQUENCE {s}.comun;
               CREATE TABLE {s}.a (id bigint PRIMARY KEY DEFAULT nextval('{s}.comun'), v text);
               CREATE TABLE {s}.b (id bigint PRIMARY KEY DEFAULT nextval('{s}.comun'), v text);
               INSERT INTO {s}.a (v) SELECT 'a' FROM generate_series(1, 5)").await;
        let file = f.export("a", Format::SqlBackup).await.unwrap();
        f.sql("INSERT INTO {s}.b (v) SELECT 'b' FROM generate_series(1, 100)").await;
        f.sql("DROP TABLE {s}.a").await;
        f.import(&file).await.unwrap();
        f.sql("INSERT INTO {s}.b (v) VALUES ('nueva')").await;
        assert_eq!(f.sql("SELECT max(id) FROM {s}.b").await.rows, [[json!(106)]]);

        // En una base donde no estaba, sigue desde donde quedó.
        f.sql("DROP TABLE {s}.a, {s}.b; DROP SEQUENCE {s}.comun").await;
        f.import(&file).await.unwrap();
        assert_eq!(f.sql("SELECT nextval('{s}.comun')").await.rows, [[json!(6)]]);
    }

    async fn json_export_does_not_confuse_a_column_with_the_row(f) {
        f.sql("CREATE TYPE {s}.par AS (x int, y int);
               CREATE TABLE {s}.a (id int, t {s}.par); INSERT INTO {s}.a VALUES (7, '(1,2)');
               CREATE TABLE {s}.b (t date); INSERT INTO {s}.b VALUES ('2026-01-02')").await;
        for (table, expected) in [
            ("a", json!([{ "id": 7, "t": { "x": 1, "y": 2 } }])),
            ("b", json!([{ "t": "2026-01-02" }])),
        ] {
            let text = f.export(table, Format::Json).await.unwrap();
            assert_eq!(serde_json::from_str::<Value>(&text).unwrap(), expected);
        }
    }

    async fn a_backup_has_exactly_the_rows_of_its_table(f) {
        f.sql("CREATE TABLE {s}.madre (id int); CREATE TABLE {s}.hija () INHERITS ({s}.madre);
               INSERT INTO {s}.madre VALUES (1); INSERT INTO {s}.hija VALUES (2);
               CREATE TABLE {s}.t (id int); INSERT INTO {s}.t VALUES (1), (2);
               ALTER TABLE {s}.t ENABLE ROW LEVEL SECURITY; CREATE POLICY p ON {s}.t USING (id = 1)").await;
        f.export("madre", Format::SqlBackup).await.unwrap();
        let file = f.export("madre", Format::SqlBackup).await.unwrap();
        assert!(file.contains("(1)") && !file.contains("(2)"), "{file}");

        // Un rol que no ve todas las filas no puede hacer un respaldo completo.
        let separator = if url().contains('?') { '&' } else { '?' };
        let limited = format!("{}{separator}options=-c%20role%3Dpg_read_all_data", url());
        let limited = ConnectionInput { connection_string: Some(limited), ..Default::default() };
        f.app.connect(&limited).await.unwrap();
        assert!(f.export("t", Format::SqlBackup).await.is_err());
        assert!(f.export("t", Format::SqlInsert).await.unwrap().contains("(1)"), "los datos que ve, sí");
    }

    async fn an_import_that_commits_on_its_own_does_not_promise_it_changed_nothing(f) {
        f.sql("CREATE TABLE {s}.t (id int); INSERT INTO {s}.t SELECT generate_series(1, 10)").await;
        let file = f.with_schema("DO $$ BEGIN DELETE FROM {s}.t WHERE id <= 5; COMMIT; RAISE EXCEPTION 'fallo'; END $$;");
        let error = f.import(file).await.unwrap_err();
        assert!(error.contains("aplicado en parte") && !error.contains("No se aplicó"), "{error}");
        assert_eq!(f.sql("SELECT * FROM {s}.t").await.row_count, 5);
        f.sql("INSERT INTO {s}.t VALUES (9)").await;
        let error = f.import(f.with_schema("CREATE UNIQUE INDEX CONCURRENTLY u ON {s}.t (id)")).await.unwrap_err();
        assert!(error.contains("aplicado en parte"), "{error}");
    }

    async fn discard_all_does_not_break_the_next_transaction(f) {
        f.sql("CREATE TYPE {s}.uno AS ENUM ('a'); CREATE TYPE {s}.dos AS ENUM ('b');
               CREATE TABLE {s}.t (e {s}.uno); CREATE TABLE {s}.u (e {s}.dos)").await;
        f.sql("SELECT * FROM {s}.t").await;
        f.sql("DISCARD ALL").await;
        f.sql("BEGIN; INSERT INTO {s}.u VALUES ('b')").await;
        f.sql("SELECT * FROM {s}.u").await;
        f.sql("COMMIT").await;
        assert_eq!(f.sql("SELECT * FROM {s}.u").await.row_count, 1);
    }

    async fn the_status_tells_servers_apart_by_port(f) {
        let port = || serde_json::to_value(f.app.status()).unwrap().get("port").cloned();
        let (config, _) = ConnectionConfig::parse(&url()).unwrap();
        assert_eq!(port(), Some(json!(config.port)));
        f.app.disconnect();
        assert_eq!(port(), Some(Value::Null));
        f.app.connect(&by_url()).await.unwrap();
    }

    async fn settings_lost_with_the_connection_are_reported_once(f) {
        f.sql("CREATE TABLE {s}.t (id int PRIMARY KEY); INSERT INTO {s}.t VALUES (1)").await;
        let killer = f.other_app().await;
        for change in [
            "SET search_path TO {s}",
            "SET ROLE NONE",
            "SELECT set_config('app.tenant', '5', false)",
            "CREATE TEMP TABLE auxiliar (id int)",
        ] {
            f.sql(change).await;
            f.kill(&killer).await;
            assert!(f.browse(json!({ "table": "t" })).await.is_ok(), "leer no corre riesgo");
            assert!(f.app.db.get_tables().await.is_ok());
            let error = f.try_sql("DELETE FROM {s}.t").await.expect_err(change);
            assert!(error.contains("volvió a abrir") && error.contains("ajustes"), "{change}: {error}");
            assert_eq!(f.sql("SELECT * FROM {s}.t").await.row_count, 1, "no borró, y la siguiente ya corre");
            f.kill(&killer).await;
            f.sql("SELECT 1").await;
        }
        // Lo que no cambió la sesión no molesta.
        assert!(f.try_sql("SET no_existe = 1").await.is_err());
        f.sql("BEGIN; SET LOCAL search_path TO {s}; COMMIT").await;
        f.kill(&killer).await;
        f.sql("SELECT 1").await;

        // Editar desde la grilla también usa el rol y los ajustes de la sesión.
        f.sql("SET ROLE NONE").await;
        f.kill(&killer).await;
        let (table, key) = (f.table("t"), object(json!({ "id": 1 })));
        assert!(f.app.db.delete_row(&table, &key).await.unwrap_err().contains("ajustes"));
        assert_eq!(f.app.db.delete_row(&table, &key).await.unwrap(), 1);
    }

    async fn a_read_does_not_hide_that_the_transaction_was_lost(f) {
        f.sql("CREATE TABLE {s}.t (id int)").await;
        let killer = f.other_app().await;
        f.sql("BEGIN; SET search_path TO {s}").await;
        f.sql("INSERT INTO {s}.t VALUES (1)").await;
        f.kill(&killer).await;
        let error = f.browse(json!({ "table": "t" })).await.unwrap_err();
        assert!(error.contains("transacción abierta"), "{error}");
        assert!(f.browse(json!({ "table": "t" })).await.unwrap().rows.is_empty());
        // Sin esto quedaría confirmada por su cuenta.
        let error = f.try_sql("INSERT INTO {s}.t VALUES (2)").await.unwrap_err();
        assert!(error.contains("transacción abierta") && error.contains("ajustes"), "{error}");
        assert!(f.sql("SELECT * FROM {s}.t").await.rows.is_empty());
    }

    async fn a_long_query_can_be_cancelled_and_does_not_block_the_status(f) {
        let start = Instant::now();
        let (query, ()) = tokio::join!(f.run("SELECT pg_sleep(20)", "a"), async {
            pause(300).await;
            assert!(f.app.status().connected);
            f.app.db.cancel_query("a").await.unwrap();
        });
        assert_eq!(query.unwrap_err(), "Consulta cancelada.");
        assert!(start.elapsed() < Duration::from_secs(5));
        assert_eq!(f.sql("SELECT 1").await.rows, [[json!(1)]]);
    }

    async fn cancelling_a_waiting_query_does_not_touch_the_running_one(f) {
        f.sql("CREATE TABLE {s}.t (id int)").await;
        let start = Instant::now();
        let (a, b, ()) = tokio::join!(
            f.run("SELECT pg_sleep(1), 7 AS n", "a"),
            async {
                pause(100).await;
                let result = f.run("INSERT INTO {s}.t VALUES (1)", "b").await;
                (result, start.elapsed())
            },
            async {
                pause(300).await;
                f.app.db.cancel_query("b").await.unwrap();
            }
        );
        assert_eq!(a.unwrap().rows[0][1], json!(7));
        let (b, waited) = b;
        assert!(b.unwrap_err().starts_with("Consulta cancelada"));
        assert!(waited < Duration::from_millis(900), "avisa sin esperar a la otra");
        assert!(f.sql("SELECT * FROM {s}.t").await.rows.is_empty(), "nunca se ejecutó");
    }

    async fn cancelling_the_running_query_lets_the_next_one_through(f) {
        f.sql("CREATE TABLE {s}.t (id int)").await;
        let (a, b, browse, ()) = tokio::join!(
            f.run("SELECT pg_sleep(20)", "a"),
            async {
                pause(100).await;
                f.run("INSERT INTO {s}.t SELECT 1 FROM pg_sleep(0.5)", "b").await
            },
            async {
                pause(150).await;
                f.browse(json!({ "table": "t" })).await
            },
            async {
                pause(300).await;
                f.app.db.cancel_query("a").await.unwrap();
            }
        );
        assert!(a.unwrap_err().starts_with("Consulta cancelada"));
        assert_eq!(b.unwrap().rows_affected, 1);
        assert_eq!(browse.unwrap().rows.len(), 1, "la tabla se leyó en su turno");
    }

    async fn cancelling_a_finished_query_does_not_touch_the_running_one(f) {
        f.run("SELECT 1", "a").await.unwrap();
        let (b, ()) = tokio::join!(f.run("SELECT pg_sleep(0.6), 7 AS n", "b"), async {
            pause(200).await;
            f.app.db.cancel_query("a").await.unwrap();
            f.app.db.cancel_query("nunca existió").await.unwrap();
        });
        assert_eq!(b.unwrap().rows[0][1], json!(7));
    }

    async fn a_late_cancel_never_falls_on_the_next_query(f) {
        // El corte tarda en llegar y la consulta termina antes que él.
        f.app.connect(&behind_proxy(&[0, 300]).await).await.unwrap();
        let (a, b, ()) = tokio::join!(
            f.run("SELECT pg_sleep(0.2)", "a"),
            async {
                pause(50).await;
                f.run("SELECT pg_sleep(0.6), 7 AS n", "b").await
            },
            async {
                pause(100).await;
                f.app.db.cancel_query("a").await.unwrap();
            }
        );
        assert!(a.is_ok(), "ya había terminado");
        assert_eq!(b.unwrap().rows[0][1], json!(7));
    }

    async fn cancelling_once_is_enough_when_waiting_for_a_lock(f) {
        f.sql("CREATE TABLE {s}.t (id int)").await;
        let other = f.other_app().await;
        other.db.execute_query(&f.with_schema("BEGIN; LOCK TABLE {s}.t"), None).await.unwrap();

        for in_transaction in [false, true] {
            if in_transaction {
                f.sql("BEGIN").await;
            }
            let query = tokio::time::timeout(Duration::from_secs(5), f.run("SELECT * FROM {s}.t", "a"));
            let (query, ()) = tokio::join!(query, async {
                pause(300).await;
                f.app.db.cancel_query("a").await.unwrap();
            });
            assert_eq!(query.expect("sigue esperando el bloqueo").unwrap_err(), "Consulta cancelada.");
            assert_eq!(f.app.status().in_transaction, in_transaction);
        }
        f.sql("ROLLBACK").await;
        other.disconnect();
        assert_eq!(f.sql("SELECT 1").await.rows, [[json!(1)]]);
    }

    async fn a_query_that_ends_despite_the_cancel_keeps_its_types(f) {
        f.sql("CREATE TABLE {s}.t (id int); INSERT INTO {s}.t VALUES (7)").await;
        let other = f.other_app().await;
        for _ in 0..5 {
            other.db.execute_query(&f.with_schema("BEGIN; LOCK TABLE {s}.t"), None).await.unwrap();
            let (result, cancelled) = tokio::join!(f.run("SELECT * FROM {s}.t", "a"), async {
                pause(300).await;
                // El corte frena la preparación, y enseguida la tabla queda libre.
                let (cancelled, ()) = tokio::join!(f.app.db.cancel_query("a"), async {
                    pause(100).await;
                    other.db.execute_query("ROLLBACK", None).await.unwrap();
                });
                cancelled
            });
            if let Ok(result) = result {
                assert_eq!((result.column_types, result.rows), (vec!["int4".to_string()], vec![vec![json!(7)]]));
            }
            cancelled.ok();
        }
    }

    async fn what_was_waiting_never_runs_on_another_connection(f) {
        f.sql("CREATE TABLE {s}.t (id int)").await;
        let row = object(json!({ "id": 2 }));
        let table = f.table("t");
        // La primera ocupa el turno hasta que la conexión ya cambió.
        let other = f.other_app().await;
        let hold = f.with_schema("SELECT pg_advisory_lock(hashtext('{s}'))");
        let release = f.with_schema("SELECT pg_advisory_unlock(hashtext('{s}'))");
        other.db.execute_query(&hold, None).await.unwrap();
        let first = format!("BEGIN; {hold}");
        let (a, b, c, ()) = tokio::join!(
            f.try_sql(&first),
            async {
                pause(100).await;
                f.try_sql("INSERT INTO {s}.t VALUES (1)").await
            },
            async {
                pause(100).await;
                f.app.db.insert_row(&table, &row).await
            },
            async {
                pause(300).await;
                f.app.connect(&by_url()).await.unwrap();
                assert_eq!(f.sql("SELECT 1").await.rows, [[json!(1)]], "la nueva no espera a la vieja");
                other.db.execute_query(&release, None).await.unwrap();
            }
        );
        assert!(a.is_ok());
        assert!(b.unwrap_err().contains("la conexión cambió"));
        assert!(c.unwrap_err().contains("la conexión cambió"));
        assert!(!f.app.status().in_transaction, "la transacción era de la otra conexión");
        assert!(f.sql("SELECT * FROM {s}.t").await.rows.is_empty());
    }

    async fn the_environment_belongs_to_the_open_connection(f) {
        let (config, password) = ConnectionConfig::parse(&url()).unwrap();
        let input = |database: &str| {
            let mut config = config.clone();
            config.database = database.into();
            ConnectionInput { config: Some(config), password: password.clone(), ..Default::default() }
        };
        let named = |environment: &str| details(json!({ "name": "Tienda", "environment": environment }));
        let environment = || f.app.status().environment;

        let saved = f.app.save(None, named("development"), &input(&config.database)).unwrap();
        f.app.connect_saved(&saved.id).await.unwrap();
        // Corregir la etiqueta vale enseguida.
        f.app.save(Some(&saved.id), named("production"), &input(&config.database)).unwrap();
        assert_eq!(environment(), Some(Environment::Production));
        f.app.connect_saved(&saved.id).await.unwrap();

        // Apuntar la guardada a otra base, o borrarla, no cambia dónde se está escribiendo.
        f.app.save(Some(&saved.id), named("development"), &input("otra")).unwrap();
        assert_eq!(environment(), Some(Environment::Production));
        f.app.delete(&saved.id).unwrap();
        assert_eq!(environment(), Some(Environment::Production));
        assert_eq!(f.app.status().profile_id, None);
    }

    async fn a_slow_connection_does_not_replace_the_one_asked_for_later(f) {
        let slow = behind_proxy(&[500]).await;
        let slow = f.app.save(None, details(json!({ "name": "Lenta" })), &slow).unwrap();

        let (first, second) = tokio::join!(f.app.connect_saved(&slow.id), async {
            pause(100).await;
            f.app.connect(&by_url()).await
        });
        f.app.delete(&slow.id).unwrap();
        assert!(first.unwrap_err().contains("pediste otra"));
        assert!(second.unwrap().connected);
        assert_eq!(f.app.status().profile_name, None);
    }
}
