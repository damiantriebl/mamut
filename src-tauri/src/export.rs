//! Exportar tablas y resultados a archivos, e importar archivos SQL.

use crate::simple_db::{
    describe_error, fetch, query_text, table_metadata, where_clause, Filter, QueryResult, Relation,
    SimpleDatabase, TableMetadata, TableRef,
};
use crate::sql;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::time::Instant;
use tokio_postgres::types::Type;
use tokio_postgres::{Client, SimpleQueryMessage};

pub const COPY_NOT_SUPPORTED: &str = "COPY ... FROM stdin no se puede ejecutar acá. Si es un respaldo de pg_dump, generalo de nuevo con la opción --inserts.";

/// Filas que se piden por vez, para no cargar tablas enteras en memoria.
const FETCH_SIZE: usize = 2_000;
const ROWS_PER_INSERT: usize = 100;

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Format {
    Csv,
    Json,
    /// Solo los datos.
    SqlInsert,
    /// Los datos, salteando las filas que ya existan.
    SqlSeed,
    /// Estructura y datos, para recrear la tabla en otra base.
    SqlBackup,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ExportOptions {
    pub format: Format,
    pub path: PathBuf,
    #[serde(default = "yes")]
    pub include_headers: bool,
    #[serde(default)]
    pub pretty_json: bool,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Serialize)]
pub struct ExportSummary {
    pub path: PathBuf,
    pub rows: usize,
    pub size_bytes: u64,
}

#[derive(Debug, Serialize)]
pub struct ImportSummary {
    pub statements: usize,
    pub rows_affected: u64,
    pub execution_time_ms: u64,
}

/// Escribe en un archivo temporal y lo renombra al terminar: si algo falla no
/// queda un export a medias ni se pierde el archivo anterior.
struct Output {
    path: PathBuf,
    temporary: PathBuf,
    writer: Option<BufWriter<File>>,
}

impl Output {
    fn create(path: &Path) -> Result<Self, String> {
        let mut name = path
            .file_name()
            .ok_or("Elegí un nombre de archivo.")?
            .to_os_string();
        // Nombre único: no pisa un archivo ajeno ni choca con otra exportación.
        let id = uuid::Uuid::new_v4().simple().to_string();
        name.push(format!(".{}.parcial", &id[..8]));
        let temporary = path.with_file_name(name);
        let file = File::create_new(&temporary).map_err(write_error)?;
        Ok(Self {
            path: path.to_path_buf(),
            temporary,
            writer: Some(BufWriter::new(file)),
        })
    }

    fn write(&mut self, text: &str) -> Result<(), String> {
        let writer = self.writer.as_mut().expect("el archivo sigue abierto");
        writer.write_all(text.as_bytes()).map_err(write_error)
    }

    fn finish(mut self, rows: usize) -> Result<ExportSummary, String> {
        let writer = self.writer.take().expect("el archivo sigue abierto");
        let file = writer
            .into_inner()
            .map_err(|e| write_error(e.into_error()))?;
        let size_bytes = file.metadata().map_err(write_error)?.len();
        drop(file);
        std::fs::rename(&self.temporary, &self.path).map_err(write_error)?;
        Ok(ExportSummary {
            path: self.path.clone(),
            rows,
            size_bytes,
        })
    }
}

impl Drop for Output {
    fn drop(&mut self) {
        // Solo queda algo para borrar si no se llegó a `finish`.
        drop(self.writer.take());
        let _ = std::fs::remove_file(&self.temporary);
    }
}

fn write_error(error: std::io::Error) -> String {
    format!("No se pudo escribir el archivo. Revisá que no esté abierto en otro programa y que se pueda escribir en esa carpeta.\n{error}")
}

// ----- Formatos -----

fn csv_field(value: &str) -> String {
    // El texto vacío va entre comillas para distinguirlo de NULL.
    if value.is_empty()
        || value.contains([',', '"', '\n', '\r'])
        || value.starts_with(' ')
        || value.ends_with(' ')
    {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

fn csv_line<S: AsRef<str>>(values: impl IntoIterator<Item = Option<S>>) -> String {
    let fields: Vec<String> = values
        .into_iter()
        .map(|v| v.map(|v| csv_field(v.as_ref())).unwrap_or_default())
        .collect();
    fields.join(",") + "\r\n"
}

fn is_numeric(column_type: &Type) -> bool {
    matches!(
        *column_type,
        Type::INT2 | Type::INT4 | Type::INT8 | Type::FLOAT4 | Type::FLOAT8 | Type::NUMERIC
    )
}

/// Literal SQL a partir del texto exacto que devolvió Postgres.
fn text_literal(value: Option<&str>, column_type: &Type) -> String {
    match value {
        None => "NULL".to_string(),
        Some("t") if *column_type == Type::BOOL => "true".to_string(),
        Some("f") if *column_type == Type::BOOL => "false".to_string(),
        // `NaN` e `Infinity` sí necesitan comillas. `-0` también, para no perder el signo.
        Some(v)
            if is_numeric(column_type)
                && v.ends_with(|c: char| c.is_ascii_digit())
                && v != "-0" =>
        {
            v.to_string()
        }
        Some(v) => sql::quote_literal(v),
    }
}

// ----- Exportar una tabla -----

impl SimpleDatabase {
    pub async fn export_table(
        &self,
        table: &TableRef,
        filters: &[Filter],
        options: &ExportOptions,
    ) -> Result<ExportSummary, String> {
        let client = self.separate_client().await?;
        // Todo sale de la misma foto de la base. Con `search_path` vacío, Postgres
        // escribe los nombres completos y el archivo sirve en cualquier base.
        client
            .batch_execute(
                "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL search_path = ''",
            )
            .await
            .map_err(|e| describe_error(&e))?;
        if options.format == Format::SqlBackup {
            // Si una política oculta filas, falla en vez de respaldar solo algunas.
            client
                .batch_execute("SET LOCAL row_security = off")
                .await
                .map_err(|e| describe_error(&e))?;
        }

        let relation = Relation::load(&client, table).await?;
        let mut output = Output::create(&options.path)?;
        let rows = match options.format {
            Format::Csv => {
                let source = select(&table.quoted(), "*", filters, &relation)?;
                export_csv(&client, &source, options.include_headers, &mut output).await?
            }
            Format::Json => {
                let source = select(&table.quoted(), "*", filters, &relation)?;
                export_json(&client, &source, options.pretty_json, &mut output).await?
            }
            Format::SqlInsert | Format::SqlSeed | Format::SqlBackup => {
                if !relation.is_table() {
                    return Err("Una vista solo se puede exportar como CSV o JSON.".to_string());
                }
                export_sql(
                    &client,
                    table,
                    filters,
                    &relation,
                    options.format,
                    &mut output,
                )
                .await?
            }
        };
        output.finish(rows)
    }
}

fn select(
    source: &str,
    columns: &str,
    filters: &[Filter],
    relation: &Relation,
) -> Result<String, String> {
    let order = relation.stable_order();
    let order = if order.is_empty() {
        String::new()
    } else {
        format!(" ORDER BY {}", order.join(", "))
    };
    Ok(format!(
        "SELECT {columns} FROM {source}{}{order}",
        where_clause(filters)?
    ))
}

/// Recorre una consulta de a tandas y entrega cada una con sus tipos.
async fn for_each_batch(
    client: &Client,
    query: &str,
    mut handle: impl FnMut(&[String], &[Type], Vec<Vec<Option<String>>>) -> Result<(), String>,
) -> Result<usize, String> {
    // Los filtros se interpretan como en la pantalla, con el `search_path` habitual:
    // los operadores de una extensión no se encuentran si está vacío.
    let set_path = |path: &'static str| async move {
        client
            .batch_execute(&format!("SET LOCAL search_path = {path}"))
            .await
            .map_err(|e| describe_error(&e))
    };
    set_path("DEFAULT").await?;
    // FETCH no informa los tipos de las columnas; la consulta original sí.
    let statement = client
        .prepare(query)
        .await
        .map_err(|e| describe_error(&e))?;
    let types: Vec<Type> = statement
        .columns()
        .iter()
        .map(|c| c.type_().clone())
        .collect();
    client
        .batch_execute(&format!("DECLARE export_rows NO SCROLL CURSOR FOR {query}"))
        .await
        .map_err(|e| describe_error(&e))?;
    set_path("''").await?;
    let mut total = 0;
    loop {
        let batch = query_text(client, &format!("FETCH {FETCH_SIZE} FROM export_rows")).await?;
        let count = batch.rows.len();
        // La primera tanda se entrega siempre: lleva los nombres de las columnas.
        if count > 0 || total == 0 {
            handle(&batch.columns, &types, batch.rows)?;
        }
        total += count;
        if count < FETCH_SIZE {
            break;
        }
    }
    client
        .batch_execute("CLOSE export_rows")
        .await
        .map_err(|e| describe_error(&e))?;
    Ok(total)
}

async fn export_csv(
    client: &Client,
    source: &str,
    include_headers: bool,
    output: &mut Output,
) -> Result<usize, String> {
    let mut first = true;
    for_each_batch(client, source, |columns, types, rows| {
        if std::mem::take(&mut first) && include_headers {
            output.write(&csv_line(columns.iter().map(Some)))?;
        }
        for row in rows {
            output.write(&csv_line(row.into_iter().zip(types).map(
                |(value, column_type)| match value.as_deref() {
                    Some("t") if *column_type == Type::BOOL => Some("true".to_string()),
                    Some("f") if *column_type == Type::BOOL => Some("false".to_string()),
                    _ => value,
                },
            )))?;
        }
        Ok(())
    })
    .await
}

async fn export_json(
    client: &Client,
    source: &str,
    pretty: bool,
    output: &mut Output,
) -> Result<usize, String> {
    // Postgres arma cada objeto: conserva los decimales, los arrays y el JSON.
    // Con `t` a secas usaría la columna que se llame así, si hay una.
    let query = format!("SELECT row_to_json(t.*, {pretty})::text FROM ({source}) t");
    let mut separator = "[\n";
    let rows = for_each_batch(client, &query, |_, _, rows| {
        for row in rows {
            let object = row
                .into_iter()
                .next()
                .flatten()
                .ok_or("Una fila no se pudo leer.")?;
            output.write(std::mem::replace(&mut separator, ",\n"))?;
            output.write(&object)?;
        }
        Ok(())
    })
    .await?;
    output.write(if rows == 0 { "[]\n" } else { "\n]\n" })?;
    Ok(rows)
}

#[derive(Deserialize)]
struct Sequence {
    name: String,
    column: Option<String>,
    is_identity: bool,
    data_type: String,
    start: i64,
    min: i64,
    max: i64,
    increment: i64,
    cache: i64,
    cycle: bool,
}

impl Sequence {
    fn options(&self) -> String {
        format!(
            "INCREMENT BY {} MINVALUE {} MAXVALUE {} START WITH {} CACHE {}{}",
            self.increment,
            self.min,
            self.max,
            self.start,
            self.cache,
            if self.cycle { " CYCLE" } else { "" }
        )
    }
}

/// Secuencias propias de las columnas y las que usan sus valores por defecto.
async fn sequences(client: &Client, table: &TableRef) -> Result<Vec<Sequence>, String> {
    fetch(
        client,
        &format!(
            "SELECT DISTINCT ON (s.seqrelid)
                    s.seqrelid::regclass::text AS name,
                    a.attname AS column,
                    coalesce(own.deptype = 'i', false) AS is_identity,
                    format_type(s.seqtypid, NULL) AS data_type,
                    s.seqstart AS start, s.seqmin AS min, s.seqmax AS max,
                    s.seqincrement AS increment, s.seqcache AS cache, s.seqcycle AS cycle
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_sequence s ON true
             LEFT JOIN pg_depend own
                    ON own.classid = 'pg_class'::regclass AND own.objid = s.seqrelid
                   AND own.refobjid = c.oid AND own.refobjsubid > 0 AND own.deptype IN ('a', 'i')
             LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = own.refobjsubid
             WHERE {} AND (own.objid IS NOT NULL OR EXISTS (
                    SELECT 1 FROM pg_attrdef d
                    JOIN pg_depend used ON used.classid = 'pg_attrdef'::regclass
                                       AND used.objid = d.oid AND used.refobjid = s.seqrelid
                    WHERE d.adrelid = c.oid))
             ORDER BY s.seqrelid",
            table.catalog_filter()
        ),
    )
    .await
}

async fn export_sql(
    client: &Client,
    table: &TableRef,
    filters: &[Filter],
    relation: &Relation,
    format: Format,
    output: &mut Output,
) -> Result<usize, String> {
    let metadata = table_metadata(client, table).await?;
    let sequences = sequences(client, table).await?;
    let name = table.quoted();
    let backup = format == Format::SqlBackup;
    if backup && !filters.is_empty() {
        return Err("El respaldo completo no admite filtros.".to_string());
    }

    output.write(&format!(
        "-- {} de {}\n-- Generado por PostgressAdmin el {}\n",
        if backup { "Respaldo" } else { "Datos" },
        // Un salto de línea en el nombre cortaría el comentario.
        name.replace(['\n', '\r'], " "),
        chrono::Utc::now().format("%Y-%m-%d %H:%M UTC")
    ))?;
    if backup {
        output
            .write("-- No incluye triggers, permisos, políticas de seguridad, comentarios ni las filas de tablas hijas.\n-- Los dominios, tipos compuestos, extensiones y funciones que use tienen que existir antes.\n")?;
        output.write(&structure(client, table, relation, &sequences).await?)?;
    }
    output.write("\n")?;

    let rows = write_inserts(client, table, filters, relation, &metadata, format, output).await?;

    for sequence in &sequences {
        let target = sql::quote_literal(&sequence.name);
        if backup {
            let state = query_text(
                client,
                &format!("SELECT last_value, is_called FROM {}", sequence.name),
            )
            .await?;
            let [Some(last), Some(called)] = &state.rows[0][..] else {
                return Err(format!("No se pudo leer la secuencia {}.", sequence.name));
            };
            output.write(&format!(
                "SELECT pg_catalog.setval({target}, {last}, {})",
                called == "t"
            ))?;
            // Si no es de esta tabla, otras pueden seguir usándola: solo se adelanta,
            // porque retroceder repetiría ids.
            if sequence.column.is_none() {
                output.write(&format!(
                    " FROM {} WHERE last_value {} {last} OR (last_value = {last} AND NOT is_called)",
                    sequence.name,
                    if sequence.increment > 0 { "<" } else { ">" }
                ))?;
            }
            output.write(";\n")?;
        } else if let (Some(column), true) = (&sequence.column, sequence.increment > 0 && rows > 0)
        {
            // Los datos traen sus propios ids: sin esto, el próximo alta chocaría.
            let column = sql::quote_ident(column);
            output.write(&format!(
                "SELECT pg_catalog.setval({target}, greatest(max({column}), (SELECT last_value FROM {}))) FROM {name};\n",
                sequence.name
            ))?;
        }
    }
    if backup {
        output.write(&constraints_and_indexes(client, table).await?)?;
    }
    Ok(rows)
}

async fn write_inserts(
    client: &Client,
    table: &TableRef,
    filters: &[Filter],
    relation: &Relation,
    metadata: &TableMetadata,
    format: Format,
    output: &mut Output,
) -> Result<usize, String> {
    let columns: Vec<String> = metadata
        .columns
        .iter()
        .filter(|c| !c.is_generated)
        .map(|c| sql::quote_ident(&c.name))
        .collect();
    if columns.is_empty() {
        return Err("La tabla no tiene columnas para exportar.".to_string());
    }
    let columns = columns.join(", ");
    let insert = format!(
        "INSERT INTO {} ({columns}){} VALUES\n",
        table.quoted(),
        if metadata.columns.iter().any(|c| c.identity_always) {
            " OVERRIDING SYSTEM VALUE"
        } else {
            ""
        }
    );
    let end = if format == Format::SqlSeed {
        "\nON CONFLICT DO NOTHING;\n"
    } else {
        ";\n"
    };
    // Si la tabla se referencia a sí misma, una fila puede apuntar a otra que
    // viene después: tienen que entrar todas en la misma sentencia.
    let references_itself = metadata
        .foreign_keys
        .iter()
        .any(|k| k.referenced_schema == table.schema && k.referenced_table == table.name);

    let mut written = 0;
    let from = match format {
        // Las filas de las tablas hijas van en el respaldo de cada una.
        Format::SqlBackup => format!("ONLY {}", table.quoted()),
        _ => table.quoted(),
    };
    let source = select(&from, &columns, filters, relation)?;
    let rows = for_each_batch(client, &source, |_, types, rows| {
        for row in rows {
            let starts = written == 0 || (!references_itself && written % ROWS_PER_INSERT == 0);
            output.write(match (starts, written) {
                (true, 0) => "",
                (true, _) => end,
                _ => ",\n",
            })?;
            if starts {
                output.write(&insert)?;
            }
            let values: Vec<String> = row
                .iter()
                .zip(types)
                .map(|(v, t)| text_literal(v.as_deref(), t))
                .collect();
            output.write(&format!("  ({})", values.join(", ")))?;
            written += 1;
        }
        Ok(())
    })
    .await?;
    if rows > 0 {
        output.write(end)?;
    }
    Ok(rows)
}

/// Esquema, enums, secuencias y CREATE TABLE.
async fn structure(
    client: &Client,
    table: &TableRef,
    relation: &Relation,
    sequences: &[Sequence],
) -> Result<String, String> {
    if relation.kind != "r" {
        return Err(
            "El respaldo completo no admite tablas particionadas. Exportá los datos con INSERT."
                .to_string(),
        );
    }
    #[derive(Deserialize)]
    struct Enum {
        name: String,
        labels: Vec<String>,
    }
    #[derive(Deserialize)]
    struct Column {
        name: String,
        data_type: String,
        collation: Option<String>,
        default: Option<String>,
        identity: String,
        generated: String,
        not_null: bool,
    }
    let filter = table.catalog_filter();
    let enums: Vec<Enum> = fetch(
        client,
        &format!(
            "SELECT e.oid::regtype::text AS name,
                    (SELECT coalesce(json_agg(enumlabel ORDER BY enumsortorder), '[]')
                     FROM pg_enum WHERE enumtypid = e.oid) AS labels
             FROM pg_type e
             WHERE e.typtype = 'e' AND e.oid IN (
                    SELECT unnest(ARRAY[t.oid, t.typelem])
                    FROM pg_class c
                    JOIN pg_namespace n ON n.oid = c.relnamespace
                    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                    JOIN pg_type t ON t.oid = a.atttypid
                    WHERE {filter})
             ORDER BY 1"
        ),
    )
    .await?;
    let columns: Vec<Column> = fetch(
        client,
        &format!(
            "SELECT a.attname AS name,
                    format_type(a.atttypid, a.atttypmod) AS data_type,
                    CASE WHEN a.attcollation <> t.typcollation
                         THEN a.attcollation::regcollation::text END AS collation,
                    pg_get_expr(d.adbin, d.adrelid) AS default,
                    a.attidentity AS identity, a.attgenerated AS generated,
                    a.attnotnull AS not_null
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
             JOIN pg_type t ON t.oid = a.atttypid
             LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
             WHERE {filter}
             ORDER BY a.attnum"
        ),
    )
    .await?;

    let mut out = format!(
        "\nCREATE SCHEMA IF NOT EXISTS {};\n",
        sql::quote_ident(&table.schema)
    );
    for e in enums {
        let labels: Vec<_> = e.labels.iter().map(|l| sql::quote_literal(l)).collect();
        // CREATE TYPE no tiene IF NOT EXISTS. El bloque va como texto citado porque
        // un delimitador `$...$` podría aparecer dentro de un nombre o un valor.
        let block = format!(
            "BEGIN CREATE TYPE {} AS ENUM ({}); EXCEPTION WHEN duplicate_object THEN NULL; END",
            e.name,
            labels.join(", ")
        );
        out.push_str(&format!("DO {};\n", sql::quote_literal(&block)));
    }
    for s in sequences.iter().filter(|s| !s.is_identity) {
        out.push_str(&format!(
            "CREATE SEQUENCE IF NOT EXISTS {} AS {} {};\n",
            s.name,
            s.data_type,
            s.options()
        ));
    }
    let definitions: Vec<String> = columns
        .iter()
        .map(|c| {
            let mut line = format!("  {} {}", sql::quote_ident(&c.name), c.data_type);
            if let Some(collation) = &c.collation {
                line.push_str(&format!(" COLLATE {collation}"));
            }
            match (
                c.default.as_deref(),
                c.generated.as_str(),
                c.identity.as_str(),
            ) {
                (Some(expression), "s", _) => {
                    line.push_str(&format!(" GENERATED ALWAYS AS ({expression}) STORED"))
                }
                (Some(expression), "v", _) => {
                    line.push_str(&format!(" GENERATED ALWAYS AS ({expression}) VIRTUAL"))
                }
                (Some(expression), _, _) => line.push_str(&format!(" DEFAULT {expression}")),
                (None, _, kind @ ("a" | "d")) => {
                    let own = sequences
                        .iter()
                        .find(|s| s.is_identity && s.column.as_ref() == Some(&c.name));
                    line.push_str(&format!(
                        " GENERATED {} AS IDENTITY",
                        if kind == "a" { "ALWAYS" } else { "BY DEFAULT" }
                    ));
                    if let Some(s) = own {
                        line.push_str(&format!(" (SEQUENCE NAME {} {})", s.name, s.options()));
                    }
                }
                _ => {}
            }
            if c.not_null {
                line.push_str(" NOT NULL");
            }
            line
        })
        .collect();
    out.push_str(&format!(
        "CREATE TABLE {} (\n{}\n);\n",
        table.quoted(),
        definitions.join(",\n")
    ));
    for s in sequences.iter().filter(|s| !s.is_identity) {
        if let Some(column) = &s.column {
            out.push_str(&format!(
                "ALTER SEQUENCE {} OWNED BY {}.{};\n",
                s.name,
                table.quoted(),
                sql::quote_ident(column)
            ));
        }
    }
    Ok(out)
}

/// Va después de los datos: carga más rápido y las claves foráneas quedan al final.
async fn constraints_and_indexes(client: &Client, table: &TableRef) -> Result<String, String> {
    #[derive(Deserialize)]
    struct Statement {
        sql: String,
    }
    let filter = table.catalog_filter();
    let name = sql::quote_literal(&table.quoted());
    let statements: Vec<Statement> = fetch(
        client,
        &format!(
            "SELECT * FROM (
                SELECT CASE k.contype WHEN 'p' THEN 1 WHEN 'f' THEN 4 ELSE 2 END AS step,
                       k.conname::text AS name,
                       'ALTER TABLE ' || {name} || ' ADD CONSTRAINT ' || quote_ident(k.conname)
                           || ' ' || pg_get_constraintdef(k.oid) AS sql
                FROM pg_constraint k
                JOIN pg_class c ON c.oid = k.conrelid
                JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE k.contype IN ('p', 'u', 'c', 'x', 'f') AND {filter}
                UNION ALL
                SELECT 3, ic.relname::text, pg_get_indexdef(i.indexrelid)
                FROM pg_index i
                JOIN pg_class ic ON ic.oid = i.indexrelid
                JOIN pg_class c ON c.oid = i.indrelid
                JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE {filter} AND NOT EXISTS (
                    SELECT 1 FROM pg_constraint k
                    WHERE k.conindid = i.indexrelid AND k.contype IN ('p', 'u', 'x'))
             ) steps ORDER BY step, name"
        ),
    )
    .await?;
    Ok(statements.into_iter().map(|s| s.sql + ";\n").collect())
}

// ----- Exportar un resultado que ya está en pantalla -----

pub fn export_result(
    result: &QueryResult,
    options: &ExportOptions,
) -> Result<ExportSummary, String> {
    let mut output = Output::create(&options.path)?;
    match options.format {
        Format::Csv => {
            if options.include_headers {
                output.write(&csv_line(result.columns.iter().map(Some)))?;
            }
            for row in &result.rows {
                output.write(&csv_line(row.iter().map(|value| match value {
                    Value::Null => None,
                    Value::String(s) => Some(s.clone()),
                    other => Some(other.to_string()),
                })))?;
            }
        }
        Format::Json => {
            let names = unique_names(&result.columns);
            let (open, indent, close) = if options.pretty_json {
                ("{\n", "    ", "\n  }")
            } else {
                ("{", "", "}")
            };
            let separator = if options.pretty_json { ",\n" } else { "," };
            for (i, row) in result.rows.iter().enumerate() {
                let fields: Vec<String> = row
                    .iter()
                    .enumerate()
                    .map(|(c, value)| {
                        let column_type = result.column_types.get(c).map(String::as_str);
                        format!(
                            "{indent}{}: {}",
                            Value::from(names[c].as_str()),
                            json_text(value, column_type)
                        )
                    })
                    .collect();
                output.write(if i == 0 { "[\n  " } else { ",\n  " })?;
                output.write(&format!("{open}{}{close}", fields.join(separator)))?;
            }
            output.write(if result.rows.is_empty() {
                "[]\n"
            } else {
                "\n]\n"
            })?;
        }
        _ => return Err("Un resultado solo se puede exportar como CSV o JSON.".to_string()),
    }
    output.finish(result.rows.len())
}

/// Las columnas json y numeric llegan como texto: acá vuelven a ser valores.
fn json_text(value: &Value, column_type: Option<&str>) -> String {
    match (value, column_type) {
        (Value::String(text), Some("json" | "jsonb" | "numeric" | "int8"))
            if serde_json::from_str::<serde::de::IgnoredAny>(text).is_ok() =>
        {
            text.clone()
        }
        _ => value.to_string(),
    }
}

/// Dos columnas con el mismo nombre se pisarían dentro de un objeto JSON.
fn unique_names(columns: &[String]) -> Vec<String> {
    let mut names: Vec<String> = Vec::with_capacity(columns.len());
    for column in columns {
        let mut name = column.clone();
        let mut n = 2;
        while names.contains(&name) {
            name = format!("{column}_{n}");
            n += 1;
        }
        names.push(name);
    }
    names
}

// ----- Importar -----

impl SimpleDatabase {
    /// Ejecuta un archivo SQL completo: se aplica todo o nada, salvo que el propio
    /// archivo confirme partes con COMMIT.
    pub async fn import_sql(&self, path: &Path) -> Result<ImportSummary, String> {
        let bytes = std::fs::read(path).map_err(|e| format!("No se pudo leer el archivo: {e}"))?;
        let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes);
        let text = std::str::from_utf8(bytes).map_err(|_| {
            "El archivo no está en UTF-8. Guardalo con esa codificación e intentá de nuevo."
        })?;
        if sql::has_copy_from_stdin(text) {
            return Err(COPY_NOT_SUPPORTED.to_string());
        }
        let script = sql::without_psql_commands(text)?;
        let statements = sql::statement_count(&script);
        if statements == 0 {
            return Err("El archivo no tiene ninguna sentencia SQL.".to_string());
        }
        if sql::transaction_after(&script, false) {
            return Err(
                "El archivo abre una transacción con BEGIN y no la cierra con COMMIT.".to_string(),
            );
        }

        let start = Instant::now();
        let client = self.separate_client().await?;
        // Varias sentencias en un solo mensaje forman una transacción implícita.
        let messages = client.simple_query(&script).await.map_err(|error| {
            let line = error.as_db_error().and_then(|db| match db.position() {
                Some(tokio_postgres::error::ErrorPosition::Original(p)) => Some(
                    script
                        .chars()
                        .take(*p as usize)
                        .filter(|c| *c == '\n')
                        .count()
                        + 1,
                ),
                _ => None,
            });
            let place = line.map(|l| format!("Línea {l}: ")).unwrap_or_default();
            let outcome = if error.as_db_error().is_none() {
                // No fue el servidor el que rechazó algo: no se sabe hasta dónde llegó.
                ""
            } else if sql::may_apply_in_part(&script) {
                "\nEl archivo confirma cambios por su cuenta: puede haber quedado aplicado en parte."
            } else {
                "\nNo se aplicó ningún cambio."
            };
            format!("{place}{}{outcome}", describe_error(&error))
        })?;

        let mut rows_affected = 0;
        let mut returns_rows = false;
        for message in messages {
            match message {
                SimpleQueryMessage::RowDescription(_) => returns_rows = true,
                SimpleQueryMessage::CommandComplete(count) => {
                    rows_affected += if returns_rows { 0 } else { count };
                    returns_rows = false;
                }
                _ => {}
            }
        }
        Ok(ImportSummary {
            statements,
            rows_affected,
            execution_time_ms: start.elapsed().as_millis() as u64,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn csv_tells_null_from_empty_text() {
        assert_eq!(csv_line([Some("a"), None, Some("")]), "a,,\"\"\r\n");
        assert_eq!(
            csv_line([Some("di\"jo, hola\n")]),
            "\"di\"\"jo, hola\n\"\r\n"
        );
    }

    #[test]
    fn literals_keep_the_exact_value() {
        let numeric = |v| text_literal(Some(v), &Type::NUMERIC);
        assert_eq!(
            numeric("12345678901234567890.10"),
            "12345678901234567890.10"
        );
        assert_eq!(numeric("NaN"), "'NaN'");
        // Sin comillas, Postgres lee el entero 0 y pierde el signo.
        assert_eq!(text_literal(Some("-0"), &Type::FLOAT8), "'-0'");
        assert_eq!(text_literal(Some("t"), &Type::BOOL), "true");
        assert_eq!(text_literal(Some("t"), &Type::TEXT), "'t'");
        assert_eq!(text_literal(Some("5"), &Type::TEXT), "'5'");
        assert_eq!(text_literal(None, &Type::TEXT), "NULL");
    }

    fn result() -> QueryResult {
        QueryResult {
            columns: vec!["id".into(), "id".into(), "datos".into()],
            column_types: vec!["int4".into(), "numeric".into(), "jsonb".into()],
            rows: vec![vec![json!(1), json!("2.50"), json!("{\"a\": 1}")]],
            ..Default::default()
        }
    }

    fn export(format: Format, pretty_json: bool) -> String {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("salida.txt");
        let options = ExportOptions {
            format,
            path: path.clone(),
            include_headers: true,
            pretty_json,
        };
        export_result(&result(), &options).unwrap();
        assert_eq!(
            std::fs::read_dir(dir.path()).unwrap().count(),
            1,
            "no quedan temporales"
        );
        std::fs::read_to_string(path).unwrap()
    }

    #[test]
    fn exports_results_as_json_without_losing_repeated_columns() {
        for pretty in [true, false] {
            let text = export(Format::Json, pretty);
            assert!(text.contains("2.50"));
            let parsed: Value = serde_json::from_str(&text).unwrap();
            assert_eq!(
                parsed,
                json!([{ "id": 1, "id_2": 2.5, "datos": { "a": 1 } }])
            );
        }
    }

    #[test]
    fn exports_results_as_csv() {
        assert_eq!(
            export(Format::Csv, false),
            "id,id,datos\r\n1,2.50,\"{\"\"a\"\": 1}\"\r\n"
        );
    }

    #[test]
    fn a_failed_export_keeps_the_previous_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("salida.sql");
        std::fs::write(&path, "anterior").unwrap();
        let options = ExportOptions {
            format: Format::SqlInsert,
            path: path.clone(),
            include_headers: true,
            pretty_json: false,
        };
        assert!(export_result(&result(), &options).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "anterior");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn the_temporary_file_never_replaces_another_one() {
        let dir = tempfile::tempdir().unwrap();
        let other = dir.path().join("salida.csv.parcial");
        std::fs::write(&other, "ajeno").unwrap();
        let options = ExportOptions {
            format: Format::Csv,
            path: dir.path().join("salida.csv"),
            include_headers: true,
            pretty_json: false,
        };
        export_result(&result(), &options).unwrap();
        assert_eq!(std::fs::read_to_string(other).unwrap(), "ajeno");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[cfg(windows)]
    #[test]
    fn says_what_to_do_when_another_program_has_the_file_open() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("salida.csv");
        std::fs::write(&path, "anterior").unwrap();
        let _excel = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&path)
            .unwrap();
        let options = ExportOptions {
            format: Format::Csv,
            path: path.clone(),
            include_headers: true,
            pretty_json: false,
        };
        let error = export_result(&result(), &options).unwrap_err();
        assert!(error.contains("abierto en otro programa"), "{error}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "anterior");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
