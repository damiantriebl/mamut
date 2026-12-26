//! Mapa en dos dimensiones de una muestra de filas.

use super::catalog::{shuffle, SEED};
use super::projection::{project, Projection, Vectors};
use super::{MapMethod, MapPoint, MapRequest, Resolved, RowKey, VectorMap, VectorType};
use crate::session::Session;
use crate::simple_db::{
    describe_error, fetch, to_json, where_clause, Filter, SimpleDatabase, TableRef,
};
use crate::sql::{quote_ident, quote_literal};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio_postgres::error::SqlState;
use tokio_postgres::types::Type;
use tokio_postgres::Client;

const MAX_SAMPLE: usize = 5_000;
/// Letras del texto de un punto. Si tiene más, termina en `…`.
const MAX_LABEL: usize = 200;
/// Desde esta cantidad de filas conviene sortear en vez de ordenar toda la tabla.
const LARGE_TABLE: i64 = 100_000;

impl SimpleDatabase {
    pub async fn vector_map(
        &self,
        request: &MapRequest,
        run_id: Option<&str>,
    ) -> Result<VectorMap, String> {
        self.separately(run_id, |session| async move {
            let sample = Sample::read(&session, request).await?;
            let projection = tokio::select! {
                projection = calculate(sample.vectors, request.method) => projection?,
                error = interrupted(&session) => return Err(error),
            };
            let mut points = sample.points;
            for (point, [x, y]) in points.iter_mut().zip(projection.points) {
                (point.x, point.y) = (x, y);
            }
            Ok(VectorMap {
                points,
                total: sample.total,
                nulls: sample.nulls,
                other_dimensions: sample.other_dimensions,
                dimensions: sample.dimensions,
                explained: projection.explained,
            })
        })
        .await
    }
}

/// Hace la cuenta en un hilo aparte. Si se deja de esperar el resultado, la cuenta para.
async fn calculate(vectors: Vectors, method: MapMethod) -> Result<Projection, String> {
    struct StopOnDrop(Arc<AtomicBool>);
    impl Drop for StopOnDrop {
        fn drop(&mut self) {
            self.0.store(true, Ordering::Relaxed);
        }
    }
    let stop = StopOnDrop(Arc::default());
    let flag = stop.0.clone();
    tokio::task::spawn_blocking(move || project(vectors, method, &flag))
        .await
        .map_err(|_| {
            "No se pudo calcular el mapa por un error interno. Probá con otra cantidad de filas o con la otra forma de dibujarlo.".to_string()
        })
}

/// Vuelve cuando se pide cancelar. El corte llega por el servidor, que durante la cuenta
/// no tiene nada que hacer: sin una consulta que cortar, `separately` tarda dos segundos
/// en rendirse. De a un segundo, para no dejarla colgada en el servidor al terminar.
async fn interrupted(session: &Session) -> String {
    // Un límite de tiempo del servidor parecería una cancelación. `SET LOCAL` no le cambia
    // nada a quien use después la misma conexión de un pooler.
    const WAIT: &str = "BEGIN; SET LOCAL statement_timeout = 0; SELECT pg_sleep(1); COMMIT";
    // Primero cierra la transacción de la muestra, que ya no hace falta.
    let mut query = "COMMIT";
    loop {
        match session.simple_query(query).await {
            Ok(_) => query = WAIT,
            Err(e) if e.code() == Some(&SqlState::QUERY_CANCELED) => return describe_error(&e),
            // Si se cayó la conexión no importa: las filas ya están acá.
            Err(_) => std::future::pending().await,
        }
    }
}

/// Las filas elegidas, con lo que se sabe de todas.
struct Sample {
    vectors: Vectors,
    /// Una por vector y en el mismo orden, todavía sin posición.
    points: Vec<MapPoint>,
    total: i64,
    nulls: i64,
    other_dimensions: usize,
    dimensions: Option<i32>,
}

impl Sample {
    async fn read(client: &Client, request: &MapRequest) -> Result<Self, String> {
        // Los conteos y la muestra tienen que ver los mismos datos. Y mirar un mapa no
        // puede escribir nada, aunque la vista llame a una función que escribe.
        client
            .batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
            .await
            .map_err(|e| describe_error(&e))?;
        let column = Resolved::load(client, &request.target).await?;
        let kind = column.column.kind;
        if kind == VectorType::Bit {
            return Err("Las columnas de tipo bit no se pueden dibujar en un mapa.".to_string());
        }
        let source = Source::load(client, &column, request).await?;
        let (total, with_vector) = (source.total, source.with_vector);
        let mut sample = Self {
            vectors: Vectors::sparse(),
            points: Vec::new(),
            total,
            nulls: total - with_vector,
            other_dimensions: 0,
            dimensions: None,
        };
        if with_vector == 0 {
            return Ok(sample);
        }
        let shown = Shown::load(client, &column, request).await?;
        let size = request.sample.clamp(1, MAX_SAMPLE);
        let query = source.sample_query(&column, &shown, size);
        let rows = client
            .query(&query, &[])
            .await
            .map_err(|e| describe_error(&e))?;
        let sizes = rows.iter().map(|row| dimensions_of(kind, row.get(0)));
        let Some(dimensions) = column.column.dimensions.or_else(|| most_common(sizes)) else {
            return Ok(sample);
        };
        sample.dimensions = Some(dimensions);
        if kind != VectorType::Sparsevec {
            sample.vectors = Vectors::dense(dimensions as usize);
        }
        for row in rows {
            let bytes: &[u8] = row.get(0);
            if dimensions_of(kind, bytes) != dimensions {
                sample.other_dimensions += 1;
                continue;
            }
            read_vector(kind, bytes, &mut sample.vectors);
            sample.points.push(shown.point(&row));
        }
        Ok(sample)
    }
}

/// De dónde sale la muestra.
struct Source {
    /// ` WHERE ...` con los filtros pedidos, sin las filas que no tienen vector.
    conditions: String,
    /// Expresión que ordena las filas al azar, pero siempre igual.
    shuffle: String,
    /// Se puede sortear filas mientras se recorre la tabla.
    sampleable: bool,
    total: i64,
    with_vector: i64,
}

impl Source {
    async fn load(
        client: &Client,
        column: &Resolved,
        request: &MapRequest,
    ) -> Result<Self, String> {
        let vector = format!("t.{}", column.ident());
        let fields = |names: &[String]| {
            let quoted = names.iter().map(|name| format!("t.{}", quote_ident(name)));
            quoted.collect::<Vec<_>>()
        };
        let mut identity = if column.is_view() {
            fields(&other_columns(client, &request.target.table).await?)
        } else {
            fields(&column.key_columns())
        };
        // En una vista no hay clave: se cuenta si las demás columnas distinguen las filas.
        let distinct = if column.is_view() {
            format!(
                "count(DISTINCT {}) FILTER (WHERE {vector} IS NOT NULL)",
                shuffle(&identity)
            )
        } else {
            format!("count({vector})")
        };
        let query = format!(
            "SELECT count(*), count({vector}), {distinct} FROM {} t{}",
            column.table(),
            where_clause(&request.filters)?
        );
        let counts = client
            .query_one(&query, &[])
            .await
            .map_err(|e| describe_error(&e))?;
        let [total, with_vector, distinct] = [0, 1, 2].map(|i| counts.get::<_, i64>(i));
        if with_vector != distinct {
            // Las filas que empatan caerían todas juntas adentro o afuera de la muestra.
            // Con el vector no empatan, pero hay que leerlos todos.
            identity.push(format!("md5({}({vector}))", sender(column)));
            // Y las que son iguales en todo se cuentan: cada copia tiene su propio número.
            identity.push(format!(
                "row_number() OVER (PARTITION BY {})",
                shuffle(&identity)
            ));
        }

        let mut filters = request.filters.clone();
        filters.push(Filter {
            column: request.target.column.clone(),
            operator: "IS NOT NULL".to_string(),
            value: String::new(),
        });
        Ok(Self {
            conditions: where_clause(&filters)?,
            shuffle: shuffle(&identity),
            sampleable: request.filters.is_empty() && !column.is_view(),
            total,
            with_vector,
        })
    }

    /// Primero elige las filas y recién después lee los vectores, que Postgres guarda
    /// aparte de la fila cuando son grandes.
    fn sample_query(&self, column: &Resolved, shown: &Shown, size: usize) -> String {
        // La cantidad de filas es exacta, así que con este margen nunca faltan. Las que
        // sobran se descartan al azar: cortar sin ordenar dejaría afuera el final.
        let sampling = if self.sampleable && self.with_vector >= LARGE_TABLE {
            let percent = 100.0 * (size as f64 * 1.2 + 50.0) / self.with_vector as f64;
            format!(" TABLESAMPLE BERNOULLI ({percent}) REPEATABLE ({SEED})")
        } else {
            String::new()
        };
        let chosen: String = (0..)
            .zip(&shown.columns)
            .map(|(i, (name, _))| format!(", t.{} AS c{i}", quote_ident(name)))
            .collect();
        let texts: String = (0..shown.columns.len())
            .map(|i| {
                // `concat` escribe cada valor como lo muestra Postgres. `::text` no siempre:
                // un booleano daría `true` en vez de `t`.
                let text = if shown.label == Some(i) {
                    // Una letra de más, para saber si sigue.
                    format!("left(concat(c{i}), {})", MAX_LABEL + 1)
                } else {
                    format!("concat(c{i})")
                };
                format!(", {text}, c{i} IS NOT DISTINCT FROM NULL")
            })
            .collect();
        format!(
            "SELECT {}(v){texts} FROM (
                 SELECT t.{} AS v{chosen} FROM {} t{sampling}{}
                 ORDER BY {}, t.{} LIMIT {size}
             ) s",
            sender(column),
            column.ident(),
            column.table(),
            self.conditions,
            self.shuffle,
            column.ident(),
        )
    }
}

/// Lo que se muestra de cada punto además de su posición.
struct Shown {
    /// Primero la clave, después el texto y el color, con el tipo de cada una. Una columna
    /// puede estar más de una vez.
    columns: Vec<(String, Type)>,
    key: usize,
    label: Option<usize>,
    color: Option<usize>,
}

impl Shown {
    async fn load(
        client: &Client,
        column: &Resolved,
        request: &MapRequest,
    ) -> Result<Self, String> {
        let mut names = column.key_columns();
        let key = names.len();
        let mut add = |name: &Option<String>| {
            name.as_ref().map(|name| {
                names.push(name.clone());
                names.len() - 1
            })
        };
        let (label, color) = (add(&request.label), add(&request.color));
        let quoted: Vec<String> = names.iter().map(|name| quote_ident(name)).collect();
        let statement = client
            .prepare(&format!("SELECT {} FROM {}", quoted.join(", "), column.table()))
            .await
            .map_err(|e| {
                let error = describe_error(&e);
                if e.code() == Some(&SqlState::UNDEFINED_COLUMN) {
                    format!("{error}\nActualizá la estructura y volvé a elegir el texto y el color de los puntos.")
                } else {
                    error
                }
            })?;
        let types = statement.columns().iter().map(|c| c.type_().clone());
        Ok(Self {
            columns: names.into_iter().zip(types).collect(),
            key,
            label,
            color,
        })
    }

    /// Lee una fila de `Source::sample_query`: el vector y, por cada columna, su texto y si
    /// es NULL.
    fn point(&self, row: &tokio_postgres::Row) -> MapPoint {
        let text = |i: usize| -> Option<String> {
            let null: bool = row.get(2 + 2 * i);
            (!null).then(|| row.get(1 + 2 * i))
        };
        let value = |i: usize| to_json(text(i), Some(&self.columns[i].1));
        let key: RowKey = (0..self.key)
            .map(|i| (self.columns[i].0.clone(), value(i)))
            .collect();
        MapPoint {
            x: 0.0,
            y: 0.0,
            key: (!key.is_empty()).then_some(key),
            label: self.label.and_then(text).map(shorten),
            color: self.color.map(value).unwrap_or_default(),
        }
    }
}

fn shorten(text: String) -> String {
    match text.char_indices().nth(MAX_LABEL) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text,
    }
}

/// Función que manda el vector en binario: como texto ocuparía varias veces más.
fn sender(column: &Resolved) -> String {
    column.own(&format!("{}_send", column.column.kind.name()))
}

/// Las columnas que no son vectores.
async fn other_columns(client: &Client, table: &TableRef) -> Result<Vec<String>, String> {
    #[derive(Deserialize)]
    struct Column {
        name: String,
    }
    let kinds = [
        VectorType::Vector,
        VectorType::Halfvec,
        VectorType::Sparsevec,
    ]
    .map(|kind| quote_literal(kind.name()));
    let columns: Vec<Column> = fetch(
        client,
        &format!(
            "SELECT a.attname AS name
             FROM pg_attribute a
             JOIN pg_class c ON c.oid = a.attrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_type t ON t.oid = a.atttypid
             WHERE {} AND a.attnum > 0 AND NOT a.attisdropped AND t.typname NOT IN ({})
             ORDER BY a.attnum",
            table.catalog_filter(),
            kinds.join(", ")
        ),
    )
    .await?;
    Ok(columns.into_iter().map(|c| c.name).collect())
}

/// El número que más se repite y, si empatan, el mayor.
fn most_common(numbers: impl Iterator<Item = i32>) -> Option<i32> {
    let mut counts: HashMap<i32, usize> = HashMap::new();
    for number in numbers {
        *counts.entry(number).or_default() += 1;
    }
    let most = counts
        .into_iter()
        .max_by_key(|(number, count)| (*count, *number));
    most.map(|(number, _)| number)
}

// ----- Formato binario de pgvector -----

fn dimensions_of(kind: VectorType, bytes: &[u8]) -> i32 {
    match kind {
        VectorType::Sparsevec => i32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]),
        _ => i32::from(u16::from_be_bytes([bytes[0], bytes[1]])),
    }
}

/// `vector` y `halfvec`: dimensión y un campo sin uso, de 2 bytes cada uno, y los valores.
/// `sparsevec`: dimensión, cantidad de valores y un campo sin uso, de 4 bytes cada uno; las
/// posiciones, desde cero, y los valores.
fn read_vector(kind: VectorType, bytes: &[u8], vectors: &mut Vectors) {
    let word = |chunk: &[u8]| u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
    match kind {
        VectorType::Halfvec => {
            let values = bytes[4..].chunks_exact(2);
            vectors.push((0..).zip(values.map(|c| half(u16::from_be_bytes([c[0], c[1]])))));
        }
        VectorType::Sparsevec => {
            let (positions, values) = bytes[12..].split_at((bytes.len() - 12) / 2);
            let values = values.chunks_exact(4).map(|c| f32::from_bits(word(c)));
            vectors.push(positions.chunks_exact(4).map(word).zip(values));
        }
        _ => {
            let values = bytes[4..].chunks_exact(4);
            vectors.push((0..).zip(values.map(|c| f32::from_bits(word(c)))));
        }
    }
}

/// Número de 16 bits (IEEE 754): signo, 5 bits de exponente y 10 de fracción.
fn half(bits: u16) -> f32 {
    let exponent = i32::from(bits >> 10 & 0x1f);
    let fraction = f32::from(bits & 0x3ff);
    let size = match exponent {
        0 => fraction * 2.0_f32.powi(-24),
        31 if fraction == 0.0 => f32::INFINITY,
        31 => f32::NAN,
        _ => (1024.0 + fraction) * 2.0_f32.powi(exponent - 25),
    };
    if bits >> 15 == 1 {
        -size
    } else {
        size
    }
}

#[cfg(test)]
#[path = "map_tests.rs"]
mod integration;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_numbers_of_16_bits() {
        for (bits, expected) in [
            (0x0000, 0.0),
            (0x3c00, 1.0),
            (0xc000, -2.0),
            (0x3555, 0.333_251_95),
            (0x7bff, 65504.0),
            (0x0400, 6.103_515_6e-5),
            (0x0001, 5.960_464_5e-8),
            (0x7c00, f32::INFINITY),
        ] {
            assert_eq!(half(bits), expected, "{bits:#x}");
        }
        assert!(half(0x7e00).is_nan());
    }

    #[tokio::test]
    async fn a_panic_in_the_calculation_is_reported_as_an_error() {
        // Vectores de cero dimensiones no existen: la división por cero hace de falla.
        let result = calculate(Vectors::dense(0), MapMethod::Linear).await;
        assert!(result
            .err()
            .unwrap()
            .contains("No se pudo calcular el mapa"));
    }
}
