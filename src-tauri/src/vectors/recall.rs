//! Cuánto acierta un índice comparado con la búsqueda exacta.

use super::indexes::{self, Found, DEFAULT_LISTS};
use super::search::{score, vector_scans, Comparison};
use super::{IndexMethod, RecallPoint, RecallReport, RecallRequest, Resolved, RowKey, VectorIndex};
use crate::simple_db::{describe_error, fetch, key_condition, query_text, run, SimpleDatabase};
use crate::sql;
use serde::Deserialize;
use tokio_postgres::{Client, SimpleQueryMessage};

const MAX_K: usize = 200;
const MAX_QUERIES: usize = 50;
const MAX_VALUES: usize = 20;

impl SimpleDatabase {
    pub async fn vector_recall(
        &self,
        request: &RecallRequest,
        run_id: Option<&str>,
    ) -> Result<RecallReport, String> {
        check(request)?;
        self.separately(run_id, |session| async move {
            run_all(&session, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY").await?;
            let report = measure(&session, request).await;
            let closed = run_all(&session, "ROLLBACK").await;
            report.and_then(|report| closed.map(|()| report))
        })
        .await
    }
}

fn check(request: &RecallRequest) -> Result<(), String> {
    if !(1..=MAX_K).contains(&request.k) {
        return Err(format!("Pedí entre 1 y {MAX_K} filas por búsqueda."));
    }
    if !(1..=MAX_QUERIES).contains(&request.queries) {
        return Err(format!(
            "Se puede medir con entre 1 y {MAX_QUERIES} búsquedas."
        ));
    }
    if !(1..=MAX_VALUES).contains(&request.values.len()) {
        return Err(format!("Elegí entre 1 y {MAX_VALUES} valores para probar."));
    }
    Ok(())
}

async fn measure(client: &Client, request: &RecallRequest) -> Result<RecallReport, String> {
    let resolved = Resolved::load(client, &request.target).await?;
    let found = find_index(client, &resolved, request).await?;
    let index = &found.index;
    let Some(dimensions) = found.whole_dimensions() else {
        return Err(format!(
            "El índice {} guarda {}, que no es el vector entero, así que no se puede comparar con la búsqueda exacta.",
            sql::quote_ident(&index.name),
            index.expression
        ));
    };
    let setting = Setting::load(client, &resolved, index).await?;
    for value in &request.values {
        setting.check(*value)?;
    }

    let comparison = Comparison {
        resolved: &resolved,
        metric: index.metric,
        kind: index.stored_as,
        dimensions,
    };
    // Un índice parcial solo tiene algunas filas, y solo se usa si se piden esas.
    let mut conditions = vec![comparison.comparable()];
    conditions.extend(index.predicate.iter().map(|p| format!("({p})")));
    let condition = conditions.join(" AND ");
    let starts = random_rows(client, &comparison, &condition, request.queries).await?;
    if starts.is_empty() {
        return Err("No hay vectores con los que probar el índice.".to_string());
    }
    let real = comparison.real();
    let searches = |exact: bool| -> Vec<String> {
        let search = |key: &RowKey| {
            let mut distance = real.distance_to(&real.vector_of(key));
            let mut order = "distancia".to_string();
            if exact {
                // Sumarle cero impide usar el índice.
                distance = format!("({distance}) + 0");
            } else if real.kind != comparison.kind {
                // El índice elige con números redondeados, y se mide con los de verdad.
                order = comparison.distance_to(&comparison.vector_of(key));
            }
            format!(
                "SELECT {distance} AS distancia FROM {} WHERE {condition} AND NOT ({}) ORDER BY {order} LIMIT {}",
                resolved.table(),
                key_condition(key),
                request.k
            )
        };
        starts.iter().map(search).collect()
    };

    let exact = timed(client, &searches(true)).await?;
    if exact
        .results
        .iter()
        .all(|r| r.iter().flatten().count() == 0)
    {
        return Err("No hay suficientes vectores para medir aciertos.".to_string());
    }

    // Sin estas otras formas de resolverla, a la consulta le queda el índice.
    run_all(
        client,
        "SET LOCAL enable_seqscan = off; SET LOCAL enable_bitmapscan = off; SET LOCAL enable_sort = off",
    )
    .await?;
    let accepted = own_names(client, index).await?;
    let queries = searches(false);
    // La primera vuelta carga el índice en memoria: medirla castigaría al primer valor.
    if let Some(largest) = request.values.iter().max() {
        setting.set(client, *largest).await?;
        timed(client, &queries).await?;
    }
    let mut points = Vec::new();
    for value in &request.values {
        setting.set(client, *value).await?;
        let used = vector_scans(client, &queries[0]).await?;
        if used.is_empty() || !used.iter().all(|name| accepted.contains(name)) {
            return Err(not_used(&index.name, used.first()));
        }
        let approximate = timed(client, &queries).await?;
        let (hits, expected) = approximate
            .results
            .iter()
            .zip(&exact.results)
            .map(|(found, exact)| score(found, exact))
            .fold((0, 0), |sum, one| (sum.0 + one.0, sum.1 + one.1));
        points.push(RecallPoint {
            value: *value,
            recall: hits as f64 / expected as f64,
            average_ms: approximate.average_ms,
        });
    }
    Ok(RecallReport {
        parameter: setting.name.to_string(),
        current_value: setting.current,
        queries: starts.len(),
        exact_ms: exact.average_ms,
        points,
    })
}

async fn find_index(
    client: &Client,
    resolved: &Resolved,
    request: &RecallRequest,
) -> Result<Found, String> {
    let name = sql::quote_ident(&request.index_name);
    let found = indexes::load(client, resolved)
        .await?
        .into_iter()
        .find(|f| f.index.schema == request.index_schema && f.index.name == request.index_name)
        .ok_or_else(|| format!("El índice {name} ya no existe. Actualizá la lista de índices."))?;
    if !found.index.valid {
        return Err(format!(
            "El índice {name} quedó a medio crear y Postgres no lo usa. Borralo y volvé a crearlo."
        ));
    }
    Ok(found)
}

fn not_used(name: &str, other: Option<&String>) -> String {
    let name = sql::quote_ident(name);
    match other {
        Some(other) => format!(
            "No se puede medir {name}: Postgres elige {}, que indexa lo mismo. Mientras estén los dos, solo se puede medir ese.",
            sql::quote_ident(other)
        ),
        None => format!(
            "No se puede medir {name}: Postgres no lo usa para estas búsquedas, ni siquiera descartando las demás formas de hacerlas."
        ),
    }
}

/// El índice y, si está particionado, los de sus partes, que son los que figuran en el plan.
async fn own_names(client: &Client, index: &VectorIndex) -> Result<Vec<String>, String> {
    #[derive(Deserialize)]
    struct Name {
        name: String,
    }
    let qualified = sql::quote_literal(&sql::qualified(&index.schema, &index.name));
    let parts: Vec<Name> = fetch(
        client,
        &format!(
            "SELECT c.relname AS name FROM pg_partition_tree({qualified}::regclass) t
             JOIN pg_class c ON c.oid = t.relid"
        ),
    )
    .await?;
    Ok(std::iter::once(index.name.clone())
        .chain(parts.into_iter().map(|p| p.name))
        .collect())
}

/// Filas al azar con las que se puede medir una distancia.
async fn random_rows(
    client: &Client,
    comparison: &Comparison<'_>,
    condition: &str,
    count: usize,
) -> Result<Vec<RowKey>, String> {
    // La clave no sirve: en una tabla heredada se puede repetir. La posición no cambia
    // mientras dura la transacción.
    let columns = ["tableoid", "ctid"].map(str::to_string);
    // La distancia de un vector en cero a sí mismo es NaN con coseno: desde ahí ninguna
    // fila está cerca y no hay nada que acertar. El CASE asegura que solo se calcule con los
    // que se pueden comparar: Postgres evalúa las condiciones en el orden que quiere.
    let query = format!(
        "SELECT {} FROM {} WHERE {condition} AND CASE WHEN {} THEN ({}) <> 'NaN' END
         ORDER BY random() LIMIT {count}",
        columns.join(", "),
        comparison.resolved.table(),
        comparison.comparable(),
        comparison.distance_to(&comparison.operand()),
    );
    Ok(run(client, &query)
        .await?
        .rows
        .into_iter()
        .map(|row| columns.iter().cloned().zip(row).collect())
        .collect())
}

/// El ajuste que decide cuánto busca el índice.
struct Setting {
    name: &'static str,
    min: i32,
    max: i32,
    current: i32,
}

impl Setting {
    async fn load(
        client: &Client,
        resolved: &Resolved,
        index: &VectorIndex,
    ) -> Result<Self, String> {
        #[derive(Deserialize)]
        struct Row {
            current: i32,
            min: i32,
            max: i32,
        }
        let name = match index.method {
            IndexMethod::Hnsw => "hnsw.ef_search",
            IndexMethod::Ivfflat => "ivfflat.probes",
        };
        // Hasta que la conexión no usa un vector, pgvector no está cargado y su ajuste no
        // figura.
        query_text(client, &format!("SELECT '[1]'::{}", resolved.own("vector"))).await?;
        let query = format!(
            "SELECT setting::int AS current, min_val::int AS min, max_val::int AS max
             FROM pg_settings WHERE name = '{name}'"
        );
        let row: Row = fetch(client, &query)
            .await?
            .into_iter()
            .next()
            .ok_or_else(|| format!("Esta versión de pgvector no tiene el ajuste {name}."))?;
        let lists = index.lists.unwrap_or(DEFAULT_LISTS);
        Ok(Self {
            name,
            // En ivfflat, -1 significa la raíz cuadrada de las listas y 0 no se admite.
            min: row.min.max(1),
            max: row.max,
            current: match row.current {
                -1 => f64::from(lists).sqrt().round() as i32,
                current => current,
            },
        })
    }

    fn check(&self, value: i32) -> Result<(), String> {
        let Self { name, min, max, .. } = self;
        if (*min..=*max).contains(&value) {
            return Ok(());
        }
        Err(format!(
            "{name} tiene que estar entre {min} y {max}: {value} no se puede probar."
        ))
    }

    async fn set(&self, client: &Client, value: i32) -> Result<(), String> {
        run_all(client, &format!("SET LOCAL {} = {value}", self.name)).await
    }
}

async fn run_all(client: &Client, statements: &str) -> Result<(), String> {
    client
        .batch_execute(statements)
        .await
        .map_err(|e| describe_error(&e))
}

struct Timed {
    /// Las distancias que devolvió cada búsqueda.
    results: Vec<Vec<Option<f64>>>,
    average_ms: f64,
}

/// Hace todas las búsquedas en un solo envío y las mide con el reloj del servidor: con una
/// base lejana, el viaje de ida y vuelta taparía la diferencia entre un valor y otro.
async fn timed(client: &Client, queries: &[String]) -> Result<Timed, String> {
    const CLOCK: &str = "SELECT extract(epoch FROM clock_timestamp()) * 1000";
    let batch = format!("{CLOCK};\n{};\n{CLOCK}", queries.join(";\n"));
    let messages = client
        .simple_query(&batch)
        .await
        .map_err(|e| describe_error(&e))?;
    let mut results: Vec<Vec<Option<f64>>> = Vec::new();
    for message in messages {
        match message {
            SimpleQueryMessage::RowDescription(_) => results.push(Vec::new()),
            SimpleQueryMessage::Row(row) => {
                let number = row.get(0).and_then(|text| text.parse::<f64>().ok());
                if let Some(result) = results.last_mut() {
                    result.push(number.filter(|n| n.is_finite()));
                }
            }
            _ => {}
        }
    }
    let clock = |result: Option<Vec<Option<f64>>>| {
        result
            .and_then(|r| r.first().copied().flatten())
            .ok_or("El servidor no devolvió la hora.")
    };
    let end = clock(results.pop())?;
    let start = clock((!results.is_empty()).then(|| results.remove(0)))?;
    Ok(Timed {
        results,
        average_ms: (end - start) / queries.len() as f64,
    })
}

#[cfg(test)]
#[path = "recall_tests.rs"]
pub(super) mod integration;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_what_was_asked() {
        let request = |k, queries, values: &[i32]| RecallRequest {
            target: super::super::testing::target("t", "v"),
            index_schema: "public".to_string(),
            index_name: "i".to_string(),
            k,
            queries,
            values: values.to_vec(),
        };
        assert!(check(&request(10, 20, &[40, 100])).is_ok());
        assert!(check(&request(0, 20, &[40])).is_err());
        assert!(check(&request(10, 51, &[40])).is_err());
        assert!(check(&request(10, 20, &[])).is_err());
    }

    #[test]
    fn checks_the_range_of_the_values() {
        let setting = Setting {
            name: "hnsw.ef_search",
            min: 1,
            max: 1000,
            current: 40,
        };
        assert!(setting.check(1000).is_ok());
        let error = setting.check(1001).unwrap_err();
        assert!(error.contains("entre 1 y 1000"), "{error}");
    }
}
