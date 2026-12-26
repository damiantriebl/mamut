//! Índices hnsw e ivfflat: los que hay, los que se pueden crear y su avance.

use super::search::Comparison;
use super::{
    CreateVectorIndex, IndexMethod, IndexOption, IndexProgress, Metric, Resolved, VectorIndex,
    VectorIndexes, VectorTarget, VectorType,
};
use crate::session::{Purpose, Session};
use crate::simple_db::{
    describe_error, fetch, query_text, Relation, SimpleDatabase, TableRef, CANCELLED,
};
use crate::sql;
use serde::Deserialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio_postgres::error::SqlState;
use tokio_postgres::Client;

/// Más largo, Postgres lo recorta sin avisar.
const MAX_NAME_BYTES: usize = 63;

// Los que usa pgvector si no se indica otra cosa.
const DEFAULT_M: i32 = 16;
const DEFAULT_EF_CONSTRUCTION: i32 = 64;
pub(super) const DEFAULT_LISTS: i32 = 100;
const MAX_LISTS: i32 = 32_768;

/// Cuánto se espera para borrar un índice a medio crear que el servidor todavía usa.
const DISCARD_ATTEMPTS: usize = 20;
const DISCARD_AGAIN: Duration = Duration::from_millis(500);
/// Cuánto se espera para borrarlo si otra sesión usa la tabla, y a que se corte después.
const DROP_LIMIT: Duration = Duration::from_secs(10);
const DROP_STOPS: Duration = Duration::from_secs(3);

impl SimpleDatabase {
    pub async fn vector_indexes(
        &self,
        target: &VectorTarget,
        run_id: Option<&str>,
    ) -> Result<VectorIndexes, String> {
        self.read_cancellable(run_id, async |client| {
            let resolved = Resolved::load(client, target).await?;
            let found = load(client, &resolved).await?;
            let mut report = VectorIndexes {
                indexes: found.into_iter().map(|f| f.index).collect(),
                options: Vec::new(),
                note: None,
                dimensions: resolved.column.dimensions,
                suggested_lists: suggested_lists(0),
            };
            if !resolved.is_view() {
                // Los índices se pueden ver aunque no se puedan leer las filas.
                if !resolved.is_readable(client).await? {
                    report.note = Some("El usuario de esta conexión no tiene permiso para leer la columna, así que no se sabe qué índices se le pueden crear.".to_string());
                    return Ok(report);
                }
                report.dimensions = resolved.dimensions(client).await?;
                report.suggested_lists = suggested_lists(resolved.rows(client).await?);
            }
            let offer = Offer::load(client, &resolved, report.dimensions).await?;
            Ok(VectorIndexes {
                options: offer.options,
                note: offer.note,
                ..report
            })
        })
        .await
    }

    /// El SQL con el que se crea el índice, para mostrarlo antes. Sin frenar las escrituras,
    /// hasta que termina lleva un nombre provisorio.
    pub async fn vector_index_sql(
        &self,
        options: &CreateVectorIndex,
        run_id: Option<&str>,
    ) -> Result<String, String> {
        self.read_cancellable(run_id, async |client| {
            statement(client, options, options.name.trim()).await
        })
        .await
    }

    pub async fn create_vector_index(
        &self,
        options: &CreateVectorIndex,
        run_id: Option<&str>,
    ) -> Result<(), String> {
        let name = options.name.trim();
        if !options.concurrently {
            // Si no termina, Postgres deshace todo.
            return self
                .separately(run_id, |session| async move {
                    let query = statement(&session, options, name).await?;
                    change(&session, &query, name).await
                })
                .await;
        }
        // Con CONCURRENTLY, lo que no termina deja un índice inválido que hay que borrar.
        // Buscarlo por el nombre pedido podría borrar el de otra persona, que mientras tanto
        // haya usado el mismo: se crea con uno que no puede tener nadie más.
        let schema = &options.target.table.schema;
        let provisional = provisional_name(name);
        let config = self.config()?;
        let started = AtomicBool::new(false);
        let result = self
            .separately(run_id, |session| {
                let (provisional, started) = (&provisional, &started);
                async move {
                    let query = statement(&session, options, provisional).await?;
                    started.store(true, Ordering::Relaxed);
                    change(&session, &query, name).await?;
                    let rename = format!(
                        "ALTER INDEX {} RENAME TO {}",
                        sql::qualified(schema, provisional),
                        sql::quote_ident(name)
                    );
                    change(&session, &rename, name).await
                }
            })
            .await;
        let Err(error) = result else { return Ok(()) };
        if started.into_inner() {
            // La conexión para borrar se abre recién ahora: una que espera sin hacer nada la
            // puede cerrar el servidor.
            let discarded = match Session::open(&config).await {
                Ok(session) => discard(&session, schema, &provisional).await,
                Err(e) => Err(left_behind(schema, &provisional, &e)),
            };
            discarded.map_err(|problem| {
                // Si se canceló, eso ya lo sabe.
                match error.starts_with(CANCELLED) {
                    true => problem,
                    false => format!("{problem}\nLa creación había fallado: {error}"),
                }
            })?;
        }
        Err(error)
    }

    /// Avance del índice que se esté creando sobre la tabla; `None` si no hay ninguno.
    pub async fn vector_index_progress(
        &self,
        target: &VectorTarget,
    ) -> Result<Option<IndexProgress>, String> {
        let query = format!(
            "SELECT ic.relname AS index, p.phase, p.blocks_done, p.blocks_total, p.tuples_done,
                    p.tuples_total
             FROM pg_stat_progress_create_index p
             JOIN pg_stat_activity s ON s.pid = p.pid
             JOIN pg_class c ON c.oid = p.relid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             LEFT JOIN pg_class ic ON ic.oid = p.index_relid
             LEFT JOIN pg_am am ON am.oid = ic.relam
             WHERE p.datname = current_database() AND {}
               -- Sin CONCURRENTLY, el índice no se ve hasta que termina: queda la consulta.
               AND (am.amname IN ('hnsw', 'ivfflat') OR (am.oid IS NULL
                    AND s.query ~* 'using[[:space:]]+(hnsw|ivfflat)'))
             ORDER BY p.pid LIMIT 1",
            target.table.catalog_filter()
        );
        let stages: Vec<Stage> = self
            .operate(Purpose::Read, async |client| fetch(client, &query).await)
            .await?;
        Ok(stages.into_iter().next().map(|stage| IndexProgress {
            phase: stage.describe().to_string(),
            percent: stage.percent(),
            index: stage.index,
        }))
    }
}

// ----- Los que hay -----

#[derive(Deserialize)]
pub(super) struct Found {
    #[serde(flatten)]
    pub index: VectorIndex,
    dimensions: Option<i32>,
    /// Indexa la columna entera, tal cual o convertida. No lo hacen, por ejemplo, los que
    /// guardan una parte del vector: buscar con ellos compararía otra cosa.
    whole: bool,
}

impl Found {
    /// Sirve para buscar vectores enteros de esa dimensión por esa distancia.
    pub fn searches(&self, metric: Metric, dimensions: i32) -> bool {
        self.index.valid && self.index.metric == metric && self.covers(dimensions)
    }

    fn covers(&self, dimensions: i32) -> bool {
        self.whole && self.dimensions == Some(dimensions)
    }

    /// Dimensión de los vectores que indexa enteros.
    pub fn whole_dimensions(&self) -> Option<i32> {
        self.dimensions.filter(|_| self.whole)
    }
}

const KINDS: [VectorType; 4] = [
    VectorType::Vector,
    VectorType::Halfvec,
    VectorType::Sparsevec,
    VectorType::Bit,
];

/// Tabla `k(class, stored_as, metric)` con lo que significa cada clase de operadores.
fn operator_classes() -> String {
    let rows: Vec<String> = KINDS
        .iter()
        .flat_map(|kind| Metric::ALL.map(|metric| (*kind, metric)))
        .map(|(kind, metric)| {
            let name = serde_json::to_value(metric).unwrap_or_default();
            format!(
                "('{}', '{}', {})",
                metric.operator_class(kind),
                kind.name(),
                sql::json_literal(&name)
            )
        })
        .collect();
    format!(
        "(VALUES {}) AS k(class, stored_as, metric)",
        rows.join(", ")
    )
}

/// Los índices vectoriales de la columna. Lo que dice de sus expresiones depende del
/// `search_path`, así que vale para la conexión en la que se leyó.
pub(super) async fn load(client: &Client, resolved: &Resolved) -> Result<Vec<Found>, String> {
    let option = |name: &str| {
        format!(
            "(SELECT option_value::int FROM pg_options_to_table(ic.reloptions)
              WHERE option_name = '{name}') AS {name}"
        )
    };
    let query = format!(
        "SELECT n.nspname AS schema, ic.relname AS name, am.amname AS method,
                k.metric, k.stored_as,
                pg_get_indexdef(i.indexrelid, 1, true) AS expression,
                pg_get_expr(i.indpred, i.indrelid, true) AS predicate,
                {}, {}, {},
                -- Un índice particionado no ocupa nada: cuentan los de sus partes.
                coalesce((SELECT sum(pg_relation_size(t.relid))
                          FROM pg_partition_tree(i.indexrelid) t),
                         pg_relation_size(i.indexrelid))::bigint AS size_bytes,
                coalesce((SELECT sum(s.idx_scan) FROM pg_stat_all_indexes s
                          WHERE s.indexrelid = i.indexrelid OR s.indexrelid IN
                                (SELECT t.relid FROM pg_partition_tree(i.indexrelid) t)),
                         0)::bigint AS scans,
                i.indisvalid AS valid,
                pg_get_indexdef(i.indexrelid) AS definition,
                CASE WHEN ia.atttypmod > 0 THEN ia.atttypmod END AS dimensions,
                (i.indkey[0] = a.attnum OR pg_get_indexdef(i.indexrelid, 1, true)
                    = '(' || quote_ident(a.attname) || '::'
                          || format_type(ia.atttypid, ia.atttypmod) || ')') AS whole
         FROM pg_index i
         JOIN pg_class ic ON ic.oid = i.indexrelid
         JOIN pg_am am ON am.oid = ic.relam
         JOIN pg_class c ON c.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid
         JOIN pg_attribute ia ON ia.attrelid = i.indexrelid AND ia.attnum = 1
         JOIN pg_opclass o ON o.oid = i.indclass[0]
         JOIN {} ON k.class = o.opcname
         WHERE {} AND a.attname = {} AND am.amname IN ('hnsw', 'ivfflat')
           AND i.indkey[0] IN (0, a.attnum)
           AND EXISTS (SELECT 1 FROM pg_depend d
                       WHERE d.classid = 'pg_class'::regclass AND d.objid = i.indexrelid
                         AND d.refobjid = c.oid AND d.refobjsubid = a.attnum)
         ORDER BY ic.relname",
        option("m"),
        option("ef_construction"),
        option("lists"),
        operator_classes(),
        resolved.column.table.catalog_filter(),
        sql::quote_literal(&resolved.column.column),
    );
    fetch(client, &query).await
}

// ----- Los que se pueden crear -----

#[derive(Debug, Clone, PartialEq, Deserialize)]
struct OperatorClass {
    method: IndexMethod,
    stored_as: VectorType,
    metric: Metric,
}

/// Lo que esta base admite para la columna.
struct Offer {
    options: Vec<IndexOption>,
    note: Option<String>,
}

impl Offer {
    /// `dimensions` es la de los vectores que se van a indexar: `None` si la columna no la
    /// declara y todavía no tiene ninguno.
    async fn load(
        client: &Client,
        resolved: &Resolved,
        dimensions: Option<i32>,
    ) -> Result<Self, String> {
        if resolved.is_view() {
            return Ok(Self {
                options: Vec::new(),
                note: Some("Una vista no se puede indexar. Creá el índice en la tabla de donde salen los datos.".to_string()),
            });
        }
        let classes: Vec<OperatorClass> = fetch(
            client,
            &format!(
                "SELECT am.amname AS method, k.stored_as, k.metric
                 FROM pg_opclass o
                 JOIN pg_am am ON am.oid = o.opcmethod
                 JOIN pg_namespace n ON n.oid = o.opcnamespace
                 JOIN {} ON k.class = o.opcname
                 WHERE am.amname IN ('hnsw', 'ivfflat') AND n.nspname = {}",
                operator_classes(),
                sql::quote_literal(&resolved.extension.schema)
            ),
        )
        .await?;
        let any = format!(
            "SELECT 1 FROM {} WHERE {} IS NOT NULL LIMIT 1",
            resolved.table(),
            resolved.ident()
        );
        let shape = Shape {
            kind: resolved.column.kind,
            dimensions,
            declared: resolved.column.dimensions.is_some(),
            empty: query_text(client, &any).await?.rows.is_empty(),
        };
        let options = shape.options(&classes);
        Ok(Self {
            note: shape.note(&options, &classes),
            options,
        })
    }
}

/// Lo que decide cómo se puede indexar una columna.
struct Shape {
    kind: VectorType,
    dimensions: Option<i32>,
    declared: bool,
    empty: bool,
}

/// Tope de dimensiones de un índice; `None` si no tiene.
fn max_dimensions(stored_as: VectorType) -> Option<i32> {
    match stored_as {
        VectorType::Vector => Some(2000),
        VectorType::Halfvec => Some(4000),
        VectorType::Bit => Some(64_000),
        VectorType::Sparsevec => None,
    }
}

impl Shape {
    fn storages(&self) -> &'static [VectorType] {
        match self.kind {
            VectorType::Vector => &[VectorType::Vector, VectorType::Halfvec],
            VectorType::Halfvec => &[VectorType::Halfvec],
            VectorType::Sparsevec => &[VectorType::Sparsevec],
            VectorType::Bit => &[VectorType::Bit],
        }
    }

    fn options(&self, classes: &[OperatorClass]) -> Vec<IndexOption> {
        let Some(dimensions) = self.dimensions else {
            return Vec::new();
        };
        let mut options = Vec::new();
        for method in [IndexMethod::Hnsw, IndexMethod::Ivfflat] {
            // ivfflat arma sus listas con los datos que encuentra al crearse.
            if method == IndexMethod::Ivfflat && self.empty {
                continue;
            }
            for stored_as in self.storages().iter().copied() {
                if max_dimensions(stored_as).is_some_and(|max| dimensions > max) {
                    continue;
                }
                let metrics: Vec<Metric> = Metric::ALL
                    .into_iter()
                    .filter(|metric| {
                        classes.contains(&OperatorClass {
                            method,
                            stored_as,
                            metric: *metric,
                        })
                    })
                    .collect();
                if !metrics.is_empty() {
                    options.push(IndexOption {
                        method,
                        stored_as,
                        metrics,
                    });
                }
            }
        }
        options
    }

    fn note(&self, options: &[IndexOption], classes: &[OperatorClass]) -> Option<String> {
        let Some(dimensions) = self.dimensions else {
            return Some("La columna no declara su dimensión y todavía no tiene vectores, así que no se sabe de cuántas armar el índice. Cargá los datos y volvé a intentar.".to_string());
        };
        if options.is_empty() {
            let offered = |kind: VectorType| classes.iter().any(|c| c.stored_as == kind);
            let limit = self
                .storages()
                .iter()
                .filter(|kind| offered(**kind))
                .filter_map(|kind| max_dimensions(*kind))
                .max();
            return Some(match limit {
                None => "Esta versión de pgvector no puede indexar este tipo de columna. Actualizá la extensión a la 0.7 o posterior.".to_string(),
                Some(2000) if dimensions <= 4000 => format!(
                    "La columna tiene {dimensions} dimensiones y esta versión de pgvector indexa hasta 2000. Con la 0.7 o posterior se puede hasta 4000."
                ),
                Some(limit) => format!(
                    "La columna tiene {dimensions} dimensiones y pgvector indexa hasta {limit}. Para usar un índice hacen falta vectores más cortos: muchos modelos permiten elegir el tamaño."
                ),
            });
        }
        let mut notes = Vec::new();
        if !self.declared {
            notes.push(format!(
                "La columna no declara su dimensión, así que el índice cubre solo los vectores de {dimensions}, los más comunes."
            ));
        }
        if self.kind == VectorType::Vector && max_dimensions(self.kind) < Some(dimensions) {
            notes.push(format!(
                "Con más de 2000 dimensiones ({dimensions} en esta columna), el índice guarda los números con la mitad de precisión (halfvec). Los resultados casi no cambian."
            ));
        }
        if self.kind == VectorType::Sparsevec {
            notes.push("hnsw admite hasta 1000 valores distintos de cero por vector: si alguno tiene más, el índice no se puede crear.".to_string());
        }
        let has_ivfflat = classes
            .iter()
            .any(|c| c.method == IndexMethod::Ivfflat && self.storages().contains(&c.stored_as));
        if self.empty && has_ivfflat {
            notes.push("Todavía no hay vectores. ivfflat se arma con los datos que ya están cargados, así que por ahora solo se ofrece hnsw.".to_string());
        }
        (!notes.is_empty()).then(|| notes.join(" "))
    }
}

/// Lo que recomienda pgvector: una lista cada mil filas y, desde el millón, la raíz
/// cuadrada de las filas.
fn suggested_lists(rows: i64) -> i32 {
    let lists = if rows <= 1_000_000 {
        rows / 1000
    } else {
        (rows as f64).sqrt() as i64
    };
    lists.clamp(1, i64::from(MAX_LISTS)) as i32
}

// ----- Crear -----

/// Revisa lo pedido contra la base y arma el SQL, con `name` como nombre del índice.
async fn statement(
    client: &Client,
    options: &CreateVectorIndex,
    name: &str,
) -> Result<String, String> {
    let wanted = check_name(&options.name)?;
    let parameters = parameters(options)?;
    let resolved = Resolved::load(client, &options.target).await?;
    let dimensions = options.dimensions;
    if let Some(declared) = resolved.column.dimensions.filter(|d| *d != dimensions) {
        return Err(format!(
            "La columna ahora tiene {declared} dimensiones, y el índice era para {dimensions}. Actualizá y volvé a intentar."
        ));
    }
    let offer = Offer::load(client, &resolved, Some(dimensions)).await?;
    let offered = offer.options.iter().any(|o| {
        o.method == options.method
            && o.stored_as == options.stored_as
            && o.metrics.contains(&options.metric)
    });
    if !offered {
        let mut message = format!(
            "Esta columna no admite un índice {} con esa distancia guardado como {}.",
            options.method.name(),
            options.stored_as.name()
        );
        if let Some(note) = offer.note {
            message = format!("{message} {note}");
        }
        return Err(message);
    }
    let table = &options.target.table;
    if options.concurrently && Relation::load(client, table).await?.kind == "p" {
        return Err("En una tabla particionada no se puede crear el índice sin frenar las escrituras. Desactivá esa opción.".to_string());
    }

    let operand = Comparison {
        resolved: &resolved,
        metric: options.metric,
        kind: options.stored_as,
        dimensions,
    }
    .operand();
    let key = if operand == resolved.ident() {
        operand
    } else {
        format!("({operand})")
    };
    let class = resolved.own(&options.metric.operator_class(options.stored_as));
    let mut query = format!(
        "CREATE INDEX {}{} ON {}\nUSING {} ({key} {class})",
        if options.concurrently {
            "CONCURRENTLY "
        } else {
            ""
        },
        sql::quote_ident(name),
        resolved.table(),
        options.method.name(),
    );
    if !parameters.is_empty() {
        query.push_str(&format!("\nWITH ({})", parameters.join(", ")));
    }
    if let Some(condition) = resolved.dimension_filter(dimensions) {
        query.push_str(&format!("\nWHERE {condition}"));
    }

    // Lo último antes de crear: así casi no queda lugar para que otro use el nombre.
    let taken = format!(
        "SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE {}",
        TableRef {
            schema: table.schema.clone(),
            name: wanted.to_string(),
        }
        .catalog_filter()
    );
    if !query_text(client, &taken).await?.rows.is_empty() {
        return Err(name_taken(wanted));
    }
    Ok(query)
}

fn name_taken(name: &str) -> String {
    format!(
        "Ya hay una tabla o un índice que se llama {} en ese esquema. Elegí otro nombre.",
        sql::quote_ident(name)
    )
}

/// Crea el índice o le cambia el nombre. `name` es el que va a tener al final.
async fn change(client: &Client, query: &str, name: &str) -> Result<(), String> {
    client.batch_execute(query).await.map_err(|e| {
        if e.code() == Some(&SqlState::DUPLICATE_TABLE) {
            name_taken(name)
        } else {
            describe_error(&e)
        }
    })
}

/// Cómo se llama el índice mientras se crea.
fn provisional_name(name: &str) -> String {
    let id = uuid::Uuid::new_v4().simple().to_string();
    let suffix = format!("_creando_{}", &id[..12]);
    let mut end = name.len().min(MAX_NAME_BYTES - suffix.len());
    while !name.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{suffix}", &name[..end])
}

fn check_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Ponele un nombre al índice.".to_string());
    }
    if name.len() > MAX_NAME_BYTES {
        return Err(format!(
            "El nombre del índice es demasiado largo: Postgres admite hasta {MAX_NAME_BYTES} letras, y las acentuadas cuentan doble."
        ));
    }
    if name.contains('\0') {
        return Err("El nombre del índice tiene un carácter que Postgres no admite.".to_string());
    }
    Ok(name)
}

/// Parámetros del `WITH`, solo los indicados: los demás los pone pgvector.
fn parameters(options: &CreateVectorIndex) -> Result<Vec<String>, String> {
    let given: &[(&str, Option<i32>, i32, i32)] = match options.method {
        IndexMethod::Hnsw => &[
            ("m", options.m, 2, 100),
            ("ef_construction", options.ef_construction, 4, 1000),
        ],
        IndexMethod::Ivfflat => &[("lists", options.lists, 1, MAX_LISTS)],
    };
    let mut parameters = Vec::new();
    for (name, value, min, max) in given {
        let Some(value) = value else { continue };
        if !(min..=max).contains(&value) {
            return Err(format!("{name} tiene que estar entre {min} y {max}."));
        }
        parameters.push(format!("{name} = {value}"));
    }
    let m = options.m.unwrap_or(DEFAULT_M);
    let ef_construction = options.ef_construction.unwrap_or(DEFAULT_EF_CONSTRUCTION);
    if options.method == IndexMethod::Hnsw && ef_construction < 2 * m {
        return Err(format!(
            "ef_construction tiene que ser al menos el doble de m: con m = {m}, poné {} o más.",
            2 * m
        ));
    }
    Ok(parameters)
}

/// Borra lo que dejó una creación que no terminó, si llegó a dejar algo.
async fn discard(session: &Session, schema: &str, name: &str) -> Result<(), String> {
    #[derive(Deserialize)]
    struct Unfinished {
        in_use: bool,
    }
    let problem = |detail: &str| left_behind(schema, name, detail);
    let index = TableRef {
        schema: schema.to_string(),
        name: name.to_string(),
    };
    let find = format!(
        "SELECT EXISTS (SELECT 1 FROM pg_stat_progress_create_index p
                        WHERE p.datname = current_database() AND p.index_relid = c.oid) AS in_use
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE {}",
        index.catalog_filter()
    );
    for _ in 0..DISCARD_ATTEMPTS {
        let found: Vec<Unfinished> = fetch(session, &find).await.map_err(|e| problem(&e))?;
        match found.first() {
            None => return Ok(()),
            // El servidor todavía no terminó de cortar.
            Some(Unfinished { in_use: true }) => tokio::time::sleep(DISCARD_AGAIN).await,
            Some(_) => {
                // Sin frenar las escrituras, igual que al crearlo.
                let drop = format!("DROP INDEX CONCURRENTLY IF EXISTS {}", index.quoted());
                let drop = session.batch_execute(&drop);
                tokio::pin!(drop);
                // Una transacción larga lo haría esperar para siempre. El límite va acá y no en
                // `lock_timeout`: con CONCURRENTLY no sirve `SET LOCAL`, y un `SET` le quedaría
                // a quien use después la misma conexión de un pooler.
                let mut done = tokio::time::timeout(DROP_LIMIT, &mut drop).await;
                if done.is_err() {
                    session.interrupt().await.map_err(|e| problem(&e))?;
                    done = tokio::time::timeout(DROP_STOPS, &mut drop).await;
                }
                return match done {
                    Ok(Ok(())) => Ok(()),
                    Ok(Err(e)) if e.code() != Some(&SqlState::QUERY_CANCELED) => {
                        Err(problem(&describe_error(&e)))
                    }
                    _ => Err(problem("Otra sesión está usando la tabla.")),
                };
            }
        }
    }
    Err(problem("El servidor todavía lo está usando."))
}

fn left_behind(schema: &str, name: &str, detail: &str) -> String {
    format!(
        "El índice quedó a medio crear con el nombre {} y no se pudo borrar: ocupa lugar y no se usa. Borralo desde la lista de índices o con DROP INDEX {}.\n{detail}",
        sql::quote_ident(name),
        sql::qualified(schema, name)
    )
}

// ----- Avance -----

#[derive(Deserialize)]
struct Stage {
    index: Option<String>,
    phase: String,
    blocks_done: i64,
    blocks_total: i64,
    tuples_done: i64,
    tuples_total: i64,
}

impl Stage {
    fn describe(&self) -> &'static str {
        match self.phase.as_str() {
            "initializing" | "building index: initializing" => "Preparando",
            // De pgvector.
            "building index: loading tuples" => "Agregando los vectores al índice",
            "building index: performing k-means" => "Buscando los centros de las listas",
            "building index: assigning tuples" => "Repartiendo los vectores en listas",
            // De Postgres, con CONCURRENTLY.
            "waiting for writers before build" | "waiting for writers before validation" => {
                "Esperando a que terminen las escrituras en curso"
            }
            "index validation: scanning index"
            | "index validation: sorting tuples"
            | "index validation: scanning table" => "Revisando lo que cambió mientras se creaba",
            "waiting for old snapshots"
            | "waiting for readers before marking dead"
            | "waiting for readers before dropping" => {
                "Esperando a que terminen las consultas en curso"
            }
            _ => "Creando el índice",
        }
    }

    /// En las demás etapas los números son de la anterior.
    fn percent(&self) -> Option<f64> {
        let measured = [
            "building index: loading tuples",
            "building index: assigning tuples",
            "index validation: scanning index",
            "index validation: scanning table",
        ];
        if !measured.contains(&self.phase.as_str()) {
            return None;
        }
        // ivfflat cuenta vectores y hnsw, bloques de la tabla.
        let (done, total) = if self.tuples_total > 0 {
            (self.tuples_done, self.tuples_total)
        } else {
            (self.blocks_done, self.blocks_total)
        };
        (total > 0).then(|| (100.0 * done as f64 / total as f64).clamp(0.0, 100.0))
    }
}

#[cfg(test)]
#[path = "indexes_tests.rs"]
pub(super) mod integration;

#[cfg(test)]
mod tests {
    use super::*;
    use IndexMethod::{Hnsw, Ivfflat};

    /// Las de pgvector 1.0.
    fn classes() -> Vec<OperatorClass> {
        use Metric::*;
        let four = &[Cosine, L2, InnerProduct, L1][..];
        let sets: [(IndexMethod, VectorType, &[Metric]); 7] = [
            (Hnsw, VectorType::Vector, four),
            (Hnsw, VectorType::Halfvec, four),
            (Hnsw, VectorType::Sparsevec, four),
            (Hnsw, VectorType::Bit, &[Hamming, Jaccard]),
            (Ivfflat, VectorType::Vector, &four[..3]),
            (Ivfflat, VectorType::Halfvec, &four[..3]),
            (Ivfflat, VectorType::Bit, &[Hamming]),
        ];
        sets.into_iter()
            .flat_map(|(method, stored_as, metrics)| {
                metrics.iter().map(move |metric| OperatorClass {
                    method,
                    stored_as,
                    metric: *metric,
                })
            })
            .collect()
    }

    fn shape(kind: VectorType, dimensions: i32) -> Shape {
        Shape {
            kind,
            dimensions: Some(dimensions),
            declared: true,
            empty: false,
        }
    }

    fn forms(shape: &Shape, classes: &[OperatorClass]) -> Vec<(IndexMethod, VectorType)> {
        let options = shape.options(classes);
        options.iter().map(|o| (o.method, o.stored_as)).collect()
    }

    #[test]
    fn offers_what_fits_starting_with_the_best() {
        let vector = shape(VectorType::Vector, 384);
        assert_eq!(
            forms(&vector, &classes()),
            [
                (Hnsw, VectorType::Vector),
                (Hnsw, VectorType::Halfvec),
                (Ivfflat, VectorType::Vector),
                (Ivfflat, VectorType::Halfvec),
            ]
        );
        assert_eq!(vector.options(&classes())[0].metrics[0], Metric::Cosine);
        assert_eq!(vector.note(&vector.options(&classes()), &classes()), None);

        let sparse = shape(VectorType::Sparsevec, 1_000_000);
        assert_eq!(forms(&sparse, &classes()), [(Hnsw, VectorType::Sparsevec)]);
        let note = sparse.note(&sparse.options(&classes()), &classes());
        assert!(note.unwrap().contains("1000 valores"));
    }

    #[test]
    fn long_vectors_are_stored_with_half_precision() {
        let long = shape(VectorType::Vector, 3072);
        assert_eq!(
            forms(&long, &classes()),
            [(Hnsw, VectorType::Halfvec), (Ivfflat, VectorType::Halfvec)]
        );
        let note = long.note(&long.options(&classes()), &classes()).unwrap();
        assert!(note.contains("mitad de precisión"), "{note}");

        let too_long = shape(VectorType::Vector, 4096);
        assert!(forms(&too_long, &classes()).is_empty());
        let note = too_long.note(&[], &classes()).unwrap();
        assert!(note.contains("hasta 4000"), "{note}");
    }

    #[test]
    fn an_old_version_offers_less_and_says_so() {
        let old: Vec<_> = classes()
            .into_iter()
            .filter(|c| c.stored_as == VectorType::Vector && c.metric != Metric::L1)
            .collect();
        let short = shape(VectorType::Vector, 384);
        assert_eq!(
            forms(&short, &old),
            [(Hnsw, VectorType::Vector), (Ivfflat, VectorType::Vector)]
        );
        let long = shape(VectorType::Vector, 3072);
        let note = long.note(&long.options(&old), &old).unwrap();
        assert!(note.contains("0.7"), "{note}");
    }

    #[test]
    fn an_empty_table_only_gets_hnsw() {
        let empty = Shape {
            empty: true,
            ..shape(VectorType::Vector, 16)
        };
        assert!(forms(&empty, &classes()).iter().all(|(m, _)| *m == Hnsw));
        let note = empty.note(&empty.options(&classes()), &classes()).unwrap();
        assert!(note.contains("ivfflat"), "{note}");

        let unknown = Shape {
            dimensions: None,
            declared: false,
            ..empty
        };
        assert!(unknown.options(&classes()).is_empty());
        assert!(unknown.note(&[], &classes()).unwrap().contains("Cargá"));
    }

    #[test]
    fn suggests_the_lists_the_documentation_recommends() {
        assert_eq!(suggested_lists(0), 1);
        assert_eq!(suggested_lists(20_000), 20);
        assert_eq!(suggested_lists(1_000_000), 1000);
        assert_eq!(suggested_lists(4_000_000), 2000);
        assert_eq!(suggested_lists(i64::MAX), MAX_LISTS);
    }

    fn request(method: IndexMethod, values: [Option<i32>; 3]) -> CreateVectorIndex {
        let [m, ef_construction, lists] = values;
        CreateVectorIndex {
            target: super::super::testing::target("t", "v"),
            name: "i".to_string(),
            method,
            stored_as: VectorType::Vector,
            metric: Metric::Cosine,
            dimensions: 384,
            m,
            ef_construction,
            lists,
            concurrently: false,
        }
    }

    #[test]
    fn the_provisional_name_fits_and_never_repeats() {
        let long = "ñ".repeat(31);
        for name in ["corto", &long] {
            let [a, b] = [provisional_name(name), provisional_name(name)];
            assert_ne!(a, b);
            assert!(
                a.starts_with(&name[..4]) && a.len() <= MAX_NAME_BYTES,
                "{a}"
            );
        }
    }

    #[test]
    fn checks_the_parameters() {
        let given = |method, values| parameters(&request(method, values));
        assert_eq!(given(Hnsw, [None, None, None]), Ok(vec![]));
        assert_eq!(
            given(Hnsw, [Some(24), Some(100), None]).unwrap(),
            ["m = 24", "ef_construction = 100"]
        );
        assert_eq!(
            given(Ivfflat, [None, None, Some(20)]).unwrap(),
            ["lists = 20"]
        );
        for (method, values, expected) in [
            (Hnsw, [Some(1), None, None], "m tiene que estar entre"),
            (Hnsw, [None, Some(1001), None], "ef_construction tiene que"),
            (Hnsw, [Some(20), Some(39), None], "poné 40 o más"),
            // Con el valor por defecto de ef_construction tampoco alcanza.
            (Hnsw, [Some(40), None, None], "poné 80 o más"),
            (Ivfflat, [None, None, Some(0)], "lists tiene que estar"),
        ] {
            let error = given(method, values).unwrap_err();
            assert!(error.contains(expected), "{error}");
        }
    }

    #[test]
    fn checks_the_name() {
        assert_eq!(check_name("  mi índice "), Ok("mi índice"));
        assert!(check_name("  ").is_err());
        assert!(check_name(&"a".repeat(63)).is_ok());
        assert!(check_name(&"a".repeat(64)).is_err());
        assert!(check_name(&"á".repeat(32)).is_err(), "son 64 bytes");
    }

    #[test]
    fn shows_progress_only_where_it_means_something() {
        let stage = |phase: &str, blocks: (i64, i64), tuples: (i64, i64)| Stage {
            index: None,
            phase: phase.to_string(),
            blocks_done: blocks.0,
            blocks_total: blocks.1,
            tuples_done: tuples.0,
            tuples_total: tuples.1,
        };
        let hnsw = stage("building index: loading tuples", (50, 200), (900, 0));
        assert_eq!(hnsw.percent(), Some(25.0));
        let ivfflat = stage("building index: loading tuples", (200, 200), (10, 100));
        assert_eq!(ivfflat.percent(), Some(10.0));
        let waiting = stage("waiting for old snapshots", (200, 200), (10, 100));
        assert_eq!(waiting.percent(), None);
        assert_eq!(
            waiting.describe(),
            "Esperando a que terminen las consultas en curso"
        );
        let kmeans = stage("building index: performing k-means", (0, 0), (0, 0));
        assert_eq!(kmeans.percent(), None);
        assert_eq!(
            stage("otra", (0, 0), (0, 0)).describe(),
            "Creando el índice"
        );
    }
}
