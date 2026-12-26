//! Pruebas contra un PostgreSQL real. Cada una crea sus propios esquemas y los
//! borra al terminar.
//!
//! `TEST_DATABASE_URL=postgresql://... cargo test -- --include-ignored`

use crate::connection_profile::ProfileDetails;
use crate::connections::{ConnectionInput, Connections};
use crate::export::{ExportOptions, Format};
use crate::simple_db::*;
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::path::Path;
use std::time::Duration;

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
        self.app.db.execute_query(&self.with_schema(query)).await
    }

    async fn sql(&self, query: &str) -> QueryResult {
        self.try_sql(query)
            .await
            .unwrap_or_else(|e| panic!("{query}\n{e}"))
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
        self.app.db.browse_table(&request).await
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
        self.app.db.disconnect().await;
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
        assert!(f.try_sql(" -- nada ").await.is_err());
        assert!(f.try_sql("COPY {s}.t FROM stdin").await.unwrap_err().contains("--inserts"));
        assert_eq!(f.sql("SELECT 1").await.rows, [[json!(1)]], "la conexión sigue sana");
    }

    async fn follows_the_transaction_opened_in_the_editor(f) {
        f.sql("CREATE TABLE {s}.t (id int PRIMARY KEY)").await;
        f.sql("BEGIN").await;
        assert!(f.app.status().await.in_transaction);
        f.sql("INSERT INTO {s}.t VALUES (1)").await;
        assert!(f.export("t", Format::Csv).await.unwrap_err().contains("transacción abierta"));

        let error = f.try_sql("INSERT INTO {s}.t VALUES (1)").await.unwrap_err();
        assert!(error.contains("Detalle:"), "muestra el error original: {error}");
        assert!(f.app.status().await.in_transaction, "quedó abortada, falta ROLLBACK");
        f.sql("ROLLBACK").await;
        assert!(!f.app.status().await.in_transaction);
        assert!(f.sql("SELECT * FROM {s}.t").await.rows.is_empty());

        assert!(f.try_sql("BEGIN; INSERT INTO {s}.t VALUES (1), (1)").await.is_err());
        assert!(f.app.status().await.in_transaction, "BEGIN sí se ejecutó");
        f.sql("ROLLBACK").await;
        assert!(f.try_sql("SELECT 1/0").await.is_err());
        assert!(!f.app.status().await.in_transaction);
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
        assert_eq!(reopened.db.execute_query("SELECT 1").await.unwrap().rows, [[json!(1)]]);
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
        assert!(reopened.status().await.connected, "un intento fallido no corta la conexión actual");

        reopened.delete(&saved.id).unwrap();
        assert!(reopened.list().is_empty());
        assert_eq!(crate::credential_vault::CredentialVault::new(&f.vault).get(&saved.id).unwrap(), None);
        assert_eq!(reopened.status().await.profile_id, None);
        assert!(reopened.connect_saved(&saved.id).await.is_err());
    }

    async fn reconnects_when_the_server_drops_the_connection(f) {
        let killer = Connections::open(Path::new(&f.dir.path().join("otro.json")), &f.vault).unwrap();
        killer.connect(&by_url()).await.unwrap();
        let kill = || async {
            let pid = f.sql("SELECT pg_backend_pid()").await.rows[0][0].clone();
            killer.db.execute_query(&format!("SELECT pg_terminate_backend({pid})")).await.unwrap();
            tokio::time::sleep(Duration::from_millis(200)).await;
        };

        kill().await;
        assert_eq!(f.sql("SELECT 1").await.rows, [[json!(1)]], "reconecta sola");

        f.sql("CREATE TABLE {s}.t (id int)").await;
        f.sql("BEGIN").await;
        f.sql("INSERT INTO {s}.t VALUES (1)").await;
        kill().await;
        let error = f.try_sql("COMMIT").await.unwrap_err();
        assert!(error.contains("transacción abierta"), "avisa que se perdieron los cambios: {error}");
        assert!(!f.app.status().await.in_transaction);
        assert!(f.sql("SELECT * FROM {s}.t").await.rows.is_empty());
    }

    async fn a_long_query_does_not_block_the_status(f) {
        let (_, elapsed) = tokio::join!(f.sql("SELECT pg_sleep(1)"), async {
            tokio::time::sleep(Duration::from_millis(100)).await;
            let start = std::time::Instant::now();
            assert!(f.app.status().await.connected);
            start.elapsed()
        });
        assert!(elapsed < Duration::from_millis(500));
    }
}
