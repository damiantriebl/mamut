//! Conexión activa: ejecuta consultas, navega tablas y edita filas.

use crate::sql;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{Map, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::RwLock;
use tokio_postgres::error::SqlState;
use tokio_postgres::{types::Type, Client, Config, SimpleQueryMessage};

/// Tope de filas que se mandan a la pantalla de una sola vez.
pub const MAX_ROWS: usize = 10_000;
/// Enteros más grandes pierden precisión en JavaScript y viajan como texto.
const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct QueryResult {
    pub columns: Vec<String>,
    #[serde(default)]
    pub column_types: Vec<String>,
    pub rows: Vec<Vec<Value>>,
    /// Filas devueltas por la consulta, aunque `rows` se haya recortado.
    #[serde(default)]
    pub row_count: usize,
    #[serde(default)]
    pub truncated: bool,
    /// Filas insertadas, modificadas o borradas.
    #[serde(default)]
    pub rows_affected: u64,
    #[serde(default)]
    pub execution_time_ms: u64,
    #[serde(default)]
    pub query_type: String,
    #[serde(default)]
    pub pagination: Option<Pagination>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Pagination {
    pub current_page: usize,
    pub page_size: usize,
    pub total_rows: u64,
    pub has_more: bool,
}

const NOT_CONNECTED: &str = "No hay una conexión activa.";

/// Resultado con los valores tal como los escribe Postgres.
pub(crate) struct TextResult {
    pub columns: Vec<String>,
    /// Vacío cuando se ejecutaron varias sentencias juntas.
    pub types: Vec<Type>,
    pub rows: Vec<Vec<Option<String>>>,
    pub affected: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TableRef {
    pub schema: String,
    pub name: String,
}

impl TableRef {
    pub fn quoted(&self) -> String {
        sql::qualified(&self.schema, &self.name)
    }
    /// Condición para ubicar la tabla en `pg_class c` + `pg_namespace n`.
    pub(crate) fn catalog_filter(&self) -> String {
        format!(
            "n.nspname = {} AND c.relname = {}",
            sql::quote_literal(&self.schema),
            sql::quote_literal(&self.name)
        )
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct Filter {
    pub column: String,
    pub operator: String,
    #[serde(default)]
    pub value: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct BrowseRequest {
    pub table: TableRef,
    #[serde(default)]
    pub filters: Vec<Filter>,
    #[serde(default)]
    pub order_by: Option<String>,
    #[serde(default)]
    pub descending: bool,
    pub page: usize,
    pub page_size: usize,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TableInfo {
    pub name: String,
    pub schema: String,
    /// Estimación del servidor; `None` si la tabla nunca se analizó.
    pub row_count: Option<i64>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ColumnInfo {
    pub name: String,
    pub data_type: String,
    pub udt_name: String,
    pub is_nullable: bool,
    pub default_value: Option<String>,
    pub is_identity: bool,
    pub identity_always: bool,
    pub is_generated: bool,
    pub is_primary_key: bool,
    pub is_foreign_key: bool,
    pub enum_values: Option<Vec<String>>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ForeignKeyInfo {
    pub name: String,
    pub columns: Vec<String>,
    pub referenced_schema: String,
    pub referenced_table: String,
    pub referenced_columns: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct TableMetadata {
    pub columns: Vec<ColumnInfo>,
    pub foreign_keys: Vec<ForeignKeyInfo>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct IndexInfo {
    pub name: String,
    pub table_name: String,
    pub schema_name: String,
    pub columns: Vec<String>,
    pub is_unique: bool,
    pub is_primary: bool,
    pub index_type: String,
    pub definition: String,
    pub size_bytes: Option<i64>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ViewInfo {
    pub name: String,
    pub schema: String,
    pub definition: String,
    pub is_materialized: bool,
    pub size_bytes: Option<i64>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct StoredProcedureInfo {
    pub name: String,
    pub schema: String,
    pub language: String,
    pub is_procedure: bool,
    pub return_type: Option<String>,
    pub arguments: String,
    pub definition: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DatabaseStatistics {
    pub database_size: i64,
    pub table_count: i64,
    pub index_count: i64,
    pub schema_count: i64,
}

#[derive(Debug, Deserialize)]
pub struct CreateIndexOptions {
    pub name: String,
    pub table: TableRef,
    pub columns: Vec<String>,
    pub is_unique: bool,
    pub index_type: String,
    #[serde(default)]
    pub where_clause: Option<String>,
}

struct Connected {
    client: Arc<Client>,
    config: Config,
}

#[derive(Default)]
pub struct SimpleDatabase {
    connected: RwLock<Option<Connected>>,
    /// El usuario abrió una transacción con BEGIN desde el editor.
    in_transaction: AtomicBool,
}

/// Abre una conexión nueva. TLS valida siempre certificado y host.
pub async fn open_client(config: &Config) -> Result<Client, String> {
    let connector =
        native_tls::TlsConnector::new().map_err(|e| format!("No se pudo iniciar TLS: {e}"))?;
    let tls = postgres_native_tls::MakeTlsConnector::new(connector);
    let (client, connection) = config.connect(tls).await.map_err(describe_connect_error)?;
    tokio::spawn(async move {
        if let Err(e) = connection.await {
            log::info!("La conexión terminó: {e}");
        }
    });
    // Formatos de texto fijos, aunque el servidor tenga otros configurados.
    client
        .batch_execute(
            "SET datestyle = ISO; SET intervalstyle = postgres; SET extra_float_digits = 3",
        )
        .await
        .map_err(|e| describe_error(&e))?;
    Ok(client)
}

/// Ejecuta SQL con el protocolo simple: el servidor devuelve cada valor como
/// texto, sea del tipo que sea, y acepta varias sentencias juntas.
pub(crate) async fn query_text(client: &Client, query: &str) -> Result<TextResult, String> {
    // Ese protocolo no informa los tipos, así que se piden aparte. Las dos
    // operaciones salen juntas y no suman otra ida y vuelta.
    let (statement, messages) = if sql::statement_count(query) == 1 {
        let (statement, messages) = tokio::join!(client.prepare(query), client.simple_query(query));
        (Some(statement), messages)
    } else {
        (None, client.simple_query(query).await)
    };
    let messages = match (messages, &statement) {
        (Ok(messages), _) => messages,
        // En una transacción, si `prepare` falla primero la consulta solo informa
        // que la transacción está abortada: el error útil es el de `prepare`.
        (Err(e), Some(Err(first))) if is_aborted(&e) => return Err(describe_error(first)),
        (Err(e), _) => return Err(describe_error(&e)),
    };

    let mut result = TextResult {
        columns: Vec::new(),
        types: match &statement {
            Some(Ok(s)) => s.columns().iter().map(|c| c.type_().clone()).collect(),
            _ => Vec::new(),
        },
        rows: Vec::new(),
        affected: 0,
    };
    let mut returns_rows = false;
    for message in messages {
        match message {
            SimpleQueryMessage::RowDescription(columns) => {
                // Con varias consultas se muestra el último resultado.
                returns_rows = true;
                result.columns = columns.iter().map(|c| c.name().to_string()).collect();
                result.rows.clear();
            }
            SimpleQueryMessage::Row(row) => result.rows.push(
                (0..row.len())
                    .map(|i| row.get(i).map(str::to_string))
                    .collect(),
            ),
            SimpleQueryMessage::CommandComplete(count) => {
                if !returns_rows {
                    result.affected += count;
                }
                returns_rows = false;
            }
            _ => {}
        }
    }
    if result.types.len() != result.columns.len() {
        result.types.clear();
    }
    Ok(result)
}

fn is_aborted(error: &tokio_postgres::Error) -> bool {
    error.code() == Some(&SqlState::IN_FAILED_SQL_TRANSACTION)
}

/// Consulta de catálogo convertida a structs: Postgres arma el JSON.
pub(crate) async fn fetch<T: DeserializeOwned>(
    client: &Client,
    query: &str,
) -> Result<Vec<T>, String> {
    let wrapped = format!("SELECT coalesce(json_agg(t), '[]')::text FROM ({query}) t");
    let result = query_text(client, &wrapped).await?;
    let json = result
        .rows
        .into_iter()
        .next()
        .and_then(|row| row.into_iter().next().flatten())
        .ok_or("El servidor no devolvió datos.")?;
    serde_json::from_str(&json).map_err(|e| format!("Respuesta inesperada del servidor: {e}"))
}

/// Tipo de objeto y columnas de su clave primaria.
#[derive(Deserialize)]
pub(crate) struct Relation {
    pub kind: String,
    pub key: Option<Vec<String>>,
}

impl Relation {
    pub async fn load(client: &Client, table: &TableRef) -> Result<Self, String> {
        fetch(
            client,
            &format!(
                "SELECT c.relkind AS kind, (
                    SELECT json_agg(a.attname ORDER BY k.ord)
                    FROM pg_index i
                    CROSS JOIN LATERAL unnest(i.indkey::int2[]) WITH ORDINALITY k(num, ord)
                    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.num
                    WHERE i.indrelid = c.oid AND i.indisprimary
                 ) AS key
                 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE {}",
                table.catalog_filter()
            ),
        )
        .await?
        .into_iter()
        .next()
        .ok_or_else(|| format!("{} no existe.", table.quoted()))
    }

    pub fn is_table(&self) -> bool {
        self.kind == "r" || self.kind == "p"
    }

    /// Orden que no deja empates: la clave primaria o, si no hay, la posición
    /// física. Sin eso, dos páginas pueden repetir o saltear filas.
    pub fn stable_order(&self) -> Vec<String> {
        match &self.key {
            Some(key) => key.iter().map(|c| sql::quote_ident(c)).collect(),
            None if self.kind == "r" || self.kind == "m" => vec!["ctid".to_string()],
            None => Vec::new(),
        }
    }
}

pub(crate) async fn table_metadata(
    client: &Client,
    table: &TableRef,
) -> Result<TableMetadata, String> {
    let columns_query = format!(
        "SELECT a.attname AS name,
                format_type(a.atttypid, a.atttypmod) AS data_type,
                t.typname AS udt_name,
                NOT a.attnotnull AS is_nullable,
                pg_get_expr(d.adbin, d.adrelid) AS default_value,
                a.attidentity <> '' AS is_identity,
                a.attidentity = 'a' AS identity_always,
                a.attgenerated <> '' AS is_generated,
                coalesce(a.attnum = ANY (pk.indkey::int2[]), false) AS is_primary_key,
                EXISTS (SELECT 1 FROM pg_constraint f
                        WHERE f.conrelid = c.oid AND f.contype = 'f'
                          AND a.attnum = ANY (f.conkey)) AS is_foreign_key,
                (SELECT json_agg(e.enumlabel ORDER BY e.enumsortorder)
                 FROM pg_enum e WHERE e.enumtypid = t.oid) AS enum_values
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
         JOIN pg_type t ON t.oid = a.atttypid
         LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
         LEFT JOIN pg_index pk ON pk.indrelid = c.oid AND pk.indisprimary
         WHERE {}
         ORDER BY a.attnum",
        table.catalog_filter()
    );
    let keys_query = format!(
        "SELECT f.conname AS name,
                (SELECT json_agg(a.attname ORDER BY k.ord)
                 FROM unnest(f.conkey) WITH ORDINALITY k(num, ord)
                 JOIN pg_attribute a ON a.attrelid = f.conrelid AND a.attnum = k.num) AS columns,
                rn.nspname AS referenced_schema,
                rc.relname AS referenced_table,
                (SELECT json_agg(a.attname ORDER BY k.ord)
                 FROM unnest(f.confkey) WITH ORDINALITY k(num, ord)
                 JOIN pg_attribute a ON a.attrelid = f.confrelid AND a.attnum = k.num) AS referenced_columns
         FROM pg_constraint f
         JOIN pg_class c ON c.oid = f.conrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_class rc ON rc.oid = f.confrelid
         JOIN pg_namespace rn ON rn.oid = rc.relnamespace
         WHERE f.contype = 'f' AND {}
         ORDER BY f.conname",
        table.catalog_filter()
    );
    let (columns, foreign_keys) =
        tokio::try_join!(fetch(client, &columns_query), fetch(client, &keys_query))?;
    Ok(TableMetadata {
        columns,
        foreign_keys,
    })
}

/// Mensaje completo de un error de Postgres.
pub(crate) fn describe_error(error: &tokio_postgres::Error) -> String {
    let Some(db) = error.as_db_error() else {
        if error.is_closed() {
            return "Se cortó la conexión mientras se ejecutaba la consulta. No se sabe si llegó a aplicarse: revisalo antes de repetirla.".to_string();
        }
        let mut message = error.to_string();
        if let Some(source) = std::error::Error::source(error) {
            let source = source.to_string();
            if !message.contains(&source) {
                message = format!("{message}: {source}");
            }
        }
        return message;
    };
    let mut message = db.message().to_string();
    if let Some(detail) = db.detail() {
        message.push_str(&format!("\nDetalle: {detail}"));
    }
    if let Some(hint) = db.hint() {
        message.push_str(&format!("\nSugerencia: {hint}"));
    }
    message
}

fn describe_connect_error(error: tokio_postgres::Error) -> String {
    let help = match error.code() {
        Some(&SqlState::INVALID_PASSWORD) => "Usuario o contraseña incorrectos.",
        Some(&SqlState::INVALID_CATALOG_NAME) => "La base de datos no existe en ese servidor.",
        Some(&SqlState::TOO_MANY_CONNECTIONS) => "El servidor no acepta más conexiones.",
        _ => "",
    };
    let detail = describe_error(&error);
    let lower = detail.to_lowercase();
    let help = match help {
        "" if lower.contains("password missing") => "Falta la contraseña.",
        "" if lower.contains("certificate") || lower.contains("tls") => {
            "Falló la conexión segura (TLS). Revisá el modo SSL y el certificado del servidor."
        }
        "" if error.code().is_none() => {
            "No se pudo llegar al servidor. Revisá el host, el puerto y tu conexión."
        }
        known => known,
    };
    if help.is_empty() {
        detail
    } else {
        format!("{help}\n{detail}")
    }
}

/// Valor para la pantalla. Lo que JSON no representa sin pérdida (numeric,
/// fechas, uuid, json...) viaja como el texto exacto de Postgres.
fn to_json(text: Option<String>, column_type: Option<&Type>) -> Value {
    let Some(text) = text else {
        return Value::Null;
    };
    match column_type {
        Some(&Type::BOOL) => Value::Bool(text == "t"),
        Some(&Type::INT2 | &Type::INT4 | &Type::INT8) => match text.parse::<i64>() {
            Ok(n) if n.abs() <= MAX_SAFE_INTEGER => n.into(),
            _ => Value::String(text),
        },
        Some(&Type::FLOAT4 | &Type::FLOAT8) => text
            .parse::<f64>()
            .ok()
            .and_then(serde_json::Number::from_f64)
            .map_or(Value::String(text), Value::Number),
        _ => Value::String(text),
    }
}

pub(crate) fn where_clause(filters: &[Filter]) -> Result<String, String> {
    if filters.is_empty() {
        return Ok(String::new());
    }
    let conditions = filters
        .iter()
        .map(|f| {
            let column = sql::quote_ident(&f.column);
            let value = sql::quote_literal(&f.value);
            Ok(match f.operator.as_str() {
                op @ ("=" | "<>" | ">" | "<" | ">=" | "<=") => format!("{column} {op} {value}"),
                op @ ("LIKE" | "ILIKE") => format!("{column}::text {op} {value}"),
                "CONTAINS" => format!("strpos(lower({column}::text), lower({value})) > 0"),
                op @ ("IS NULL" | "IS NOT NULL") => format!("{column} {op}"),
                other => return Err(format!("Operador de filtro desconocido: {other}")),
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    Ok(format!(" WHERE {}", conditions.join(" AND ")))
}

fn key_condition(key: &Map<String, Value>) -> Result<String, String> {
    if key.is_empty() {
        return Err("La tabla no tiene clave primaria, así que no se puede ubicar la fila.".into());
    }
    Ok(key
        .iter()
        .map(|(column, value)| match value {
            Value::Null => format!("{} IS NULL", sql::quote_ident(column)),
            _ => format!(
                "{} = {}",
                sql::quote_ident(column),
                sql::json_literal(value)
            ),
        })
        .collect::<Vec<_>>()
        .join(" AND "))
}

impl SimpleDatabase {
    pub async fn connect(&self, config: Config) -> Result<(), String> {
        let client = Arc::new(open_client(&config).await?);
        *self.connected.write().await = Some(Connected { client, config });
        self.in_transaction.store(false, Ordering::SeqCst);
        Ok(())
    }

    pub async fn disconnect(&self) {
        *self.connected.write().await = None;
        self.in_transaction.store(false, Ordering::SeqCst);
    }

    pub async fn is_connected(&self) -> bool {
        self.connected.read().await.is_some()
    }

    pub fn in_transaction(&self) -> bool {
        self.in_transaction.load(Ordering::SeqCst)
    }

    /// Cliente listo para usar. Si el servidor cerró la conexión (Neon lo hace por
    /// inactividad) la vuelve a abrir. Pasa *antes* de enviar nada, por lo que
    /// nunca se repite una consulta que ya había salido.
    async fn client(&self) -> Result<Arc<Client>, String> {
        match &*self.connected.read().await {
            Some(c) if !c.client.is_closed() => return Ok(c.client.clone()),
            Some(_) => {}
            None => return Err(NOT_CONNECTED.to_string()),
        }
        let mut connected = self.connected.write().await;
        let connected = connected.as_mut().ok_or(NOT_CONNECTED)?;
        if connected.client.is_closed() {
            let client = open_client(&connected.config)
                .await
                .map_err(|e| format!("La conexión se cortó y no se pudo restablecer.\n{e}"))?;
            connected.client = Arc::new(client);
            if self.in_transaction.swap(false, Ordering::SeqCst) {
                return Err("La conexión se cortó con una transacción abierta y sus cambios se descartaron. Ya hay conexión de nuevo: empezá la transacción otra vez.".to_string());
            }
        }
        Ok(connected.client.clone())
    }

    pub(crate) async fn run_text(&self, query: &str) -> Result<TextResult, String> {
        query_text(&*self.client().await?, query).await
    }

    async fn run(&self, query: &str) -> Result<QueryResult, String> {
        let start = Instant::now();
        let text = self.run_text(query).await?;
        let row_count = text.rows.len();
        let types = text.types;
        Ok(QueryResult {
            column_types: types.iter().map(|t| t.name().to_string()).collect(),
            rows: text
                .rows
                .into_iter()
                .take(MAX_ROWS)
                .map(|row| {
                    row.into_iter()
                        .enumerate()
                        .map(|(i, value)| to_json(value, types.get(i)))
                        .collect()
                })
                .collect(),
            columns: text.columns,
            row_count,
            truncated: row_count > MAX_ROWS,
            rows_affected: text.affected,
            execution_time_ms: start.elapsed().as_millis() as u64,
            query_type: String::new(),
            pagination: None,
        })
    }

    /// Consulta escrita por el usuario en el editor.
    pub async fn execute_query(&self, query: &str) -> Result<QueryResult, String> {
        if sql::statement_count(query) == 0 {
            return Err("No hay ninguna consulta para ejecutar.".to_string());
        }
        if sql::has_copy_from_stdin(query) {
            return Err(crate::export::COPY_NOT_SUPPORTED.to_string());
        }
        let result = self.run(query).await;
        let open = match &result {
            Ok(_) => sql::transaction_after(query, self.in_transaction()),
            Err(_) => self.is_transaction_aborted().await,
        };
        self.in_transaction.store(open, Ordering::SeqCst);
        let mut result = result?;
        result.query_type = sql::analyze(query).query_type;
        Ok(result)
    }

    /// Después de un error, o no hay transacción o quedó abortada y espera ROLLBACK.
    async fn is_transaction_aborted(&self) -> bool {
        let client = match &*self.connected.read().await {
            Some(c) => c.client.clone(),
            None => return false,
        };
        matches!(client.simple_query("SELECT 1").await, Err(e) if is_aborted(&e))
    }

    async fn fetch<T: DeserializeOwned>(&self, query: &str) -> Result<Vec<T>, String> {
        fetch(&*self.client().await?, query).await
    }

    // ----- Datos de una tabla -----

    pub async fn browse_table(&self, request: &BrowseRequest) -> Result<QueryResult, String> {
        let page = request.page.max(1);
        let page_size = request.page_size.clamp(1, MAX_ROWS);
        let table = request.table.quoted();
        let conditions = where_clause(&request.filters)?;

        let mut order: Vec<String> = request
            .order_by
            .iter()
            .map(|c| {
                let direction = if request.descending { "DESC" } else { "ASC" };
                format!("{} {direction}", sql::quote_ident(c))
            })
            .collect();
        order.extend(
            Relation::load(&*self.client().await?, &request.table)
                .await?
                .stable_order(),
        );
        let order = if order.is_empty() {
            String::new()
        } else {
            format!(" ORDER BY {}", order.join(", "))
        };

        let rows_query = format!(
            "SELECT * FROM {table}{conditions}{order} LIMIT {page_size} OFFSET {}",
            (page - 1) * page_size
        );
        let count_query = format!("SELECT count(*) FROM {table}{conditions}");
        let (mut result, count) =
            tokio::try_join!(self.run(&rows_query), self.run_text(&count_query))?;

        let total_rows = count.rows[0][0]
            .as_deref()
            .and_then(|n| n.parse().ok())
            .ok_or("No se pudo contar las filas.")?;
        result.query_type = "SELECT".to_string();
        result.pagination = Some(Pagination {
            current_page: page,
            page_size,
            total_rows,
            has_more: ((page * page_size) as u64) < total_rows,
        });
        Ok(result)
    }

    /// Devuelve la fila como quedó en la base, con valores normalizados y
    /// cambios hechos por triggers, o `None` si la fila ya no existe.
    pub async fn update_row(
        &self,
        table: &TableRef,
        key: &Map<String, Value>,
        changes: &Map<String, Value>,
    ) -> Result<Option<Vec<Value>>, String> {
        if changes.is_empty() {
            return Err("No hay cambios para guardar.".to_string());
        }
        let assignments: Vec<String> = changes
            .iter()
            .map(|(column, value)| {
                format!(
                    "{} = {}",
                    sql::quote_ident(column),
                    sql::json_literal(value)
                )
            })
            .collect();
        let query = format!(
            "UPDATE {} SET {} WHERE {} RETURNING *",
            table.quoted(),
            assignments.join(", "),
            key_condition(key)?
        );
        Ok(self.run(&query).await?.rows.into_iter().next())
    }

    /// Las columnas que no se indican usan su valor por defecto.
    pub async fn insert_row(
        &self,
        table: &TableRef,
        values: &Map<String, Value>,
    ) -> Result<Option<Vec<Value>>, String> {
        let body = if values.is_empty() {
            "DEFAULT VALUES".to_string()
        } else {
            let columns: Vec<_> = values.keys().map(|c| sql::quote_ident(c)).collect();
            let literals: Vec<_> = values.values().map(sql::json_literal).collect();
            format!("({}) VALUES ({})", columns.join(", "), literals.join(", "))
        };
        let query = format!("INSERT INTO {} {body} RETURNING *", table.quoted());
        Ok(self.run(&query).await?.rows.into_iter().next())
    }

    pub async fn delete_row(
        &self,
        table: &TableRef,
        key: &Map<String, Value>,
    ) -> Result<u64, String> {
        let query = format!(
            "DELETE FROM {} WHERE {}",
            table.quoted(),
            key_condition(key)?
        );
        Ok(self.run_text(&query).await?.affected)
    }

    // ----- Estructura -----

    pub async fn get_tables(&self) -> Result<Vec<TableInfo>, String> {
        self.fetch(
            "SELECT c.relname AS name, n.nspname AS schema,
                    CASE WHEN c.reltuples < 0 THEN NULL ELSE c.reltuples::bigint END AS row_count
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
               AND n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\\_%'
             ORDER BY n.nspname, c.relname",
        )
        .await
    }

    pub async fn get_table_metadata(&self, table: &TableRef) -> Result<TableMetadata, String> {
        table_metadata(&*self.client().await?, table).await
    }

    pub async fn get_table_indexes(&self, table: &TableRef) -> Result<Vec<IndexInfo>, String> {
        self.fetch(&format!(
            "SELECT ic.relname AS name, c.relname AS table_name, n.nspname AS schema_name,
                    (SELECT json_agg(pg_get_indexdef(i.indexrelid, k::int, true) ORDER BY k)
                     FROM generate_series(1, i.indnkeyatts) k) AS columns,
                    i.indisunique AS is_unique, i.indisprimary AS is_primary,
                    am.amname AS index_type,
                    pg_get_indexdef(i.indexrelid) AS definition,
                    pg_relation_size(i.indexrelid) AS size_bytes
             FROM pg_index i
             JOIN pg_class ic ON ic.oid = i.indexrelid
             JOIN pg_am am ON am.oid = ic.relam
             JOIN pg_class c ON c.oid = i.indrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE {}
             ORDER BY i.indisprimary DESC, ic.relname",
            table.catalog_filter()
        ))
        .await
    }

    pub async fn get_views(&self) -> Result<Vec<ViewInfo>, String> {
        self.fetch(
            "SELECT c.relname AS name, n.nspname AS schema,
                    pg_get_viewdef(c.oid, true) AS definition,
                    c.relkind = 'm' AS is_materialized,
                    CASE WHEN c.relkind = 'm' THEN pg_total_relation_size(c.oid) END AS size_bytes
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE c.relkind IN ('v', 'm')
               AND n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\\_%'
             ORDER BY n.nspname, c.relname",
        )
        .await
    }

    /// Funciones y procedimientos propios (no los que instalan las extensiones).
    pub async fn get_stored_procedures(&self) -> Result<Vec<StoredProcedureInfo>, String> {
        self.fetch(
            "SELECT p.proname AS name, n.nspname AS schema, l.lanname AS language,
                    p.prokind = 'p' AS is_procedure,
                    pg_get_function_result(p.oid) AS return_type,
                    pg_get_function_arguments(p.oid) AS arguments,
                    pg_get_functiondef(p.oid) AS definition
             FROM pg_proc p
             JOIN pg_namespace n ON n.oid = p.pronamespace
             JOIN pg_language l ON l.oid = p.prolang
             WHERE p.prokind IN ('f', 'p')
               AND n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\\_%'
               AND NOT EXISTS (SELECT 1 FROM pg_depend d
                               WHERE d.classid = 'pg_proc'::regclass
                                 AND d.objid = p.oid AND d.deptype = 'e')
             ORDER BY n.nspname, p.proname",
        )
        .await
    }

    pub async fn get_statistics(&self) -> Result<DatabaseStatistics, String> {
        self.fetch(
            "WITH own AS (
                SELECT oid FROM pg_namespace
                WHERE nspname <> 'information_schema' AND nspname NOT LIKE 'pg\\_%'
             )
             SELECT pg_database_size(current_database()) AS database_size,
                    (SELECT count(*) FROM pg_class WHERE relkind IN ('r', 'p')
                        AND relnamespace IN (SELECT oid FROM own)) AS table_count,
                    (SELECT count(*) FROM pg_class WHERE relkind = 'i'
                        AND relnamespace IN (SELECT oid FROM own)) AS index_count,
                    (SELECT count(*) FROM own) AS schema_count",
        )
        .await?
        .into_iter()
        .next()
        .ok_or_else(|| "El servidor no devolvió estadísticas.".to_string())
    }

    pub async fn create_index(&self, options: &CreateIndexOptions) -> Result<(), String> {
        const TYPES: &[&str] = &["btree", "hash", "gin", "gist", "spgist", "brin"];
        if options.name.trim().is_empty() || options.columns.is_empty() {
            return Err("El índice necesita un nombre y al menos una columna.".to_string());
        }
        if !TYPES.contains(&options.index_type.as_str()) {
            return Err(format!(
                "Tipo de índice desconocido: {}",
                options.index_type
            ));
        }
        let columns: Vec<_> = options
            .columns
            .iter()
            .map(|c| sql::quote_ident(c))
            .collect();
        let condition = options
            .where_clause
            .as_deref()
            .map(str::trim)
            .filter(|w| !w.is_empty())
            .map(|w| format!(" WHERE {w}"))
            .unwrap_or_default();
        let query = format!(
            "CREATE {}INDEX {} ON {} USING {} ({}){condition}",
            if options.is_unique { "UNIQUE " } else { "" },
            sql::quote_ident(options.name.trim()),
            options.table.quoted(),
            options.index_type,
            columns.join(", "),
        );
        self.run_text(&query).await.map(|_| ())
    }

    pub async fn drop_index(&self, schema: &str, name: &str) -> Result<(), String> {
        let query = format!("DROP INDEX {}", sql::qualified(schema, name));
        self.run_text(&query).await.map(|_| ())
    }

    /// Conexión independiente para exportar o importar. No frena la pantalla y lo
    /// que cambie en su sesión (`search_path`, por ejemplo) no afecta al editor.
    pub(crate) async fn separate_client(&self) -> Result<Client, String> {
        if self.in_transaction() {
            return Err("Hay una transacción abierta en el editor. Cerrala con COMMIT o ROLLBACK y volvé a intentar.".to_string());
        }
        let config = match &*self.connected.read().await {
            Some(c) => c.config.clone(),
            None => return Err(NOT_CONNECTED.to_string()),
        };
        open_client(&config).await
    }
}
