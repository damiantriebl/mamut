//! Filas más parecidas a una fila o a un vector.

use super::catalog::columns_query;
use super::indexes;
use super::{
    ExactSearch, Metric, Resolved, RowKey, SearchRequest, SearchSource, VectorColumn, VectorSearch,
    VectorType,
};
use crate::simple_db::{
    fetch, key_condition, query_text, run, where_clause, Filter, QueryResult, SimpleDatabase,
};
use crate::sql;
use serde::Deserialize;
use serde_json::Value;
use std::time::Instant;
use tokio_postgres::Client;

const MAX_LIMIT: usize = 200;

impl SimpleDatabase {
    /// Con `run_id` se puede cancelar: sin índice, y al comparar, recorre toda la tabla.
    pub async fn search_vectors(
        &self,
        request: &SearchRequest,
        run_id: Option<&str>,
    ) -> Result<VectorSearch, String> {
        if !(1..=MAX_LIMIT).contains(&request.limit) {
            return Err(format!("Pedí entre 1 y {MAX_LIMIT} resultados."));
        }
        self.read_cancellable(run_id, async |client| search(client, request).await)
            .await
    }
}

async fn search(client: &Client, request: &SearchRequest) -> Result<VectorSearch, String> {
    let resolved = Resolved::load(client, &request.target).await?;
    check_metric(&resolved, request.metric)?;
    let start = Start::load(client, &resolved, &request.source).await?;
    let layout = Layout::load(client, &resolved).await?;
    let (query, index) = choose(client, &resolved, &layout, &start, request).await?;

    let text = query.sql(false);
    let found = Page::load(client, &layout, &text).await?;
    let exact = match (request.compare, &index) {
        (false, _) => None,
        // Ya se compararon todas las filas: repetirlo daría lo mismo.
        (true, None) => Some(ExactSearch {
            elapsed_ms: found.elapsed_ms,
            hits: found.distances.iter().flatten().count(),
            expected: found.distances.iter().flatten().count(),
            missing: found.pick(&[]).result,
            missing_distances: Vec::new(),
            missing_keys: Vec::new(),
        }),
        (true, Some(_)) => {
            let exact = Page::load(client, &layout, &query.sql(true)).await?;
            let (hits, expected) = score(&found.distances, &exact.distances);
            let missing = exact.pick(&lost(&found, &exact, expected - hits));
            Some(ExactSearch {
                elapsed_ms: exact.elapsed_ms,
                hits,
                expected,
                missing: missing.result,
                missing_distances: missing.distances,
                missing_keys: missing.keys,
            })
        }
    };
    Ok(VectorSearch {
        result: found.result,
        distances: found.distances,
        keys: found.keys,
        index,
        elapsed_ms: found.elapsed_ms,
        sql: text,
        dimensions: Some(start.dimensions),
        exact,
    })
}

/// La consulta que usa un índice o, si ninguno sirve, la que compara la columna tal cual.
async fn choose(
    client: &Client,
    resolved: &Resolved,
    layout: &Layout,
    start: &Start<'_>,
    request: &SearchRequest,
) -> Result<(Query, Option<String>), String> {
    let comparison = |kind| Comparison {
        resolved,
        metric: request.metric,
        kind,
        dimensions: start.dimensions,
    };
    // Un índice sobre una conversión solo se usa si la consulta repite esa conversión. La
    // columna tal cual va primero: es la más precisa.
    let mut kinds = vec![resolved.column.kind];
    for found in indexes::load(client, resolved).await? {
        let kind = found.index.stored_as;
        if found.searches(request.metric, start.dimensions)
            && !kinds.contains(&kind)
            && start.fits(kind)
        {
            kinds.push(kind);
        }
    }
    for kind in kinds {
        let query = Query::new(&comparison(kind), layout, start, request)?;
        let mut scans = vector_scans(client, &query.sql(false)).await?;
        if !scans.is_empty() {
            return Ok((query, Some(scans.swap_remove(0))));
        }
    }
    let query = Query::new(&comparison(resolved.column.kind), layout, start, request)?;
    Ok((query, None))
}

/// Los bits se comparan con Hamming o Jaccard, y los demás tipos con las otras cuatro.
fn check_metric(resolved: &Resolved, metric: Metric) -> Result<(), String> {
    let binary = matches!(metric, Metric::Hamming | Metric::Jaccard);
    if binary != (resolved.column.kind == VectorType::Bit) {
        return Err(if binary {
            "Hamming y Jaccard solo comparan bits. Elegí coseno, euclidiana, producto interno o Manhattan.".to_string()
        } else {
            "Los bits se comparan con Hamming o Jaccard. Elegí una de esas dos.".to_string()
        });
    }
    if (binary || metric == Metric::L1) && !resolved.is_at_least(0, 7) {
        return Err(format!(
            "Esa distancia necesita pgvector 0.7 o posterior, y esta base tiene {}.",
            resolved.extension.version
        ));
    }
    Ok(())
}

/// Qué se compara con qué: la columna, o su conversión al tipo que guarda un índice.
pub(super) struct Comparison<'a> {
    pub resolved: &'a Resolved,
    pub metric: Metric,
    pub kind: VectorType,
    pub dimensions: i32,
}

impl Comparison<'_> {
    /// Lo que se compara de cada fila. Un índice de expresión tiene que indexar esto mismo.
    pub fn operand(&self) -> String {
        let column = &self.resolved.column;
        if self.kind == column.kind && column.dimensions.is_some() {
            return self.resolved.ident();
        }
        format!("{}::{}", self.resolved.ident(), self.type_name())
    }

    pub fn type_name(&self) -> String {
        self.resolved.type_name(self.kind, self.dimensions)
    }

    /// La misma comparación sobre la columna tal cual, sin lo que redondea el índice.
    pub fn real(&self) -> Self {
        Self {
            kind: self.resolved.column.kind,
            ..*self
        }
    }

    pub fn distance_to(&self, start: &str) -> String {
        format!(
            "{} {} {start}",
            self.operand(),
            self.resolved.operator(self.metric)
        )
    }

    /// El vector de una fila, leído en la misma consulta.
    pub fn vector_of(&self, key: &RowKey) -> String {
        format!(
            "(SELECT {} FROM {} WHERE {})",
            self.operand(),
            self.resolved.table(),
            key_condition(key)
        )
    }

    /// Condición que deja afuera las filas que no se pueden comparar.
    pub fn comparable(&self) -> String {
        self.resolved
            .dimension_filter(self.dimensions)
            .unwrap_or_else(|| format!("{} IS NOT NULL", self.resolved.ident()))
    }
}

/// Desde dónde se busca, ya revisado.
struct Start<'a> {
    source: &'a SearchSource,
    dimensions: i32,
}

impl<'a> Start<'a> {
    async fn load(
        client: &Client,
        resolved: &Resolved,
        source: &'a SearchSource,
    ) -> Result<Self, String> {
        let dimensions = match source {
            SearchSource::Row { key } => row_dimensions(client, resolved, key).await?,
            SearchSource::Vector { text } => {
                let found = count_dimensions(text, resolved.column.kind)?;
                match resolved.dimensions(client).await? {
                    Some(usual)
                        if found != usual && !has_vectors_of(client, resolved, found).await? =>
                    {
                        return Err(format!(
                            "El vector tiene {found} dimensiones y los de esta columna tienen {usual}. Usá uno del mismo modelo con el que se cargó la tabla."
                        ));
                    }
                    _ => {}
                }
                let literal = literal(resolved, resolved.column.kind, found, text);
                query_text(client, &format!("SELECT {literal} IS NULL"))
                    .await
                    // El error va primero: por su comienzo se reconoce una cancelación.
                    .map_err(|e| {
                        format!("{e}\nPostgres no aceptó el vector pegado. Revisá sus valores.")
                    })?;
                found
            }
        };
        Ok(Self { source, dimensions })
    }

    /// Si el vector de partida se puede convertir a ese tipo. Los de la tabla se pueden: si
    /// no, el índice no se habría creado.
    fn fits(&self, kind: VectorType) -> bool {
        const MAX_HALF: f32 = 65504.0;
        match self.source {
            SearchSource::Vector { text } if kind == VectorType::Halfvec => text
                .trim()
                .trim_matches(['[', ']'])
                .split(',')
                .all(|n| n.trim().parse::<f32>().is_ok_and(|n| n.abs() <= MAX_HALF)),
            _ => true,
        }
    }

    fn vector(&self, comparison: &Comparison) -> String {
        match self.source {
            SearchSource::Row { key } => comparison.vector_of(key),
            SearchSource::Vector { text } => literal(
                comparison.resolved,
                comparison.kind,
                comparison.dimensions,
                text,
            ),
        }
    }
}

fn literal(resolved: &Resolved, kind: VectorType, dimensions: i32, text: &str) -> String {
    format!(
        "{}::{}",
        sql::quote_literal(text.trim()),
        resolved.type_name(kind, dimensions)
    )
}

/// Comprueba que la fila de partida exista y tenga vector, y dice cuánto mide.
async fn row_dimensions(client: &Client, resolved: &Resolved, key: &RowKey) -> Result<i32, String> {
    let columns = resolved.key_columns();
    if columns.is_empty() {
        return Err(
            "En una vista no se puede ubicar una fila. Pegá el vector para buscar parecidos."
                .to_string(),
        );
    }
    if key.len() != columns.len() || !columns.iter().all(|c| key.contains_key(c)) {
        return Err("Los datos en pantalla no coinciden con la clave de la tabla. Actualizá y volvé a elegir la fila.".to_string());
    }
    let dimensions = match resolved.column.dimensions {
        Some(declared) => declared.to_string(),
        None => resolved.size(),
    };
    let query = format!(
        "SELECT CASE WHEN {} IS NOT NULL THEN {dimensions} END FROM {} WHERE {} LIMIT 2",
        resolved.ident(),
        resolved.table(),
        key_condition(key)
    );
    let mut rows = query_text(client, &query).await?.rows;
    match rows.len() {
        0 => Err(
            "La fila de partida ya no existe o cambió de lugar. Actualizá y elegí otra."
                .to_string(),
        ),
        1 => rows
            .swap_remove(0)
            .swap_remove(0)
            .and_then(|n| n.parse().ok())
            .ok_or_else(|| {
                "Esa fila no tiene vector (está en NULL), así que no hay con qué comparar. Elegí otra."
                    .to_string()
            }),
        _ => Err("Hay más de una fila con esa clave, por ejemplo en una tabla heredada. Pegá el vector para buscar parecidos.".to_string()),
    }
}

async fn has_vectors_of(
    client: &Client,
    resolved: &Resolved,
    dimensions: i32,
) -> Result<bool, String> {
    let Some(condition) = resolved.dimension_filter(dimensions) else {
        return Ok(false);
    };
    let query = format!(
        "SELECT 1 FROM {} WHERE {condition} LIMIT 1",
        resolved.table()
    );
    Ok(!query_text(client, &query).await?.rows.is_empty())
}

/// Cuántas dimensiones tiene un vector escrito como lo muestra Postgres.
fn count_dimensions(text: &str, kind: VectorType) -> Result<i32, String> {
    let text = text.trim();
    let count = match kind {
        VectorType::Vector | VectorType::Halfvec => {
            let inside = text
                .strip_prefix('[')
                .and_then(|t| t.strip_suffix(']'))
                .ok_or(
                    "Un vector se escribe entre corchetes, por ejemplo [0.12, -0.5, 0.33]. Revisá que esté completo.",
                )?;
            if inside.trim().is_empty() {
                return Err("El vector está vacío.".to_string());
            }
            for (i, part) in inside.split(',').enumerate() {
                if !part.trim().parse::<f32>().is_ok_and(f32::is_finite) {
                    let shown: String = part.trim().chars().take(20).collect();
                    return Err(format!(
                        "El valor {} del vector no es un número válido: \"{shown}\".",
                        i + 1
                    ));
                }
            }
            inside.split(',').count()
        }
        VectorType::Sparsevec => text
            .rsplit_once('/')
            .filter(|(body, _)| body.trim_end().ends_with('}') && body.starts_with('{'))
            .and_then(|(_, size)| size.trim().parse().ok())
            .ok_or("Un vector ralo se escribe {posición:valor,...}/dimensiones, por ejemplo {1:0.5,7:1.2}/1000.")?,
        VectorType::Bit => {
            if text.is_empty() || !text.bytes().all(|b| b == b'0' || b == b'1') {
                return Err("Un vector de bits se escribe solo con ceros y unos, por ejemplo 01100101.".to_string());
            }
            text.len()
        }
    };
    i32::try_from(count).map_err(|_| "El vector es demasiado largo.".to_string())
}

/// Qué columnas trae la búsqueda y en qué posición está cada cosa. Se separan por
/// posición: los nombres de la tabla son del usuario y pueden repetir los nuestros.
struct Layout {
    shown: Vec<String>,
    /// Partes de la clave que no están entre las columnas mostradas.
    extra: Vec<String>,
    key: Vec<String>,
    /// Nombre de la distancia, que no usa ninguna columna.
    distance: String,
}

impl Layout {
    async fn load(client: &Client, resolved: &Resolved) -> Result<Self, String> {
        #[derive(Deserialize)]
        struct Column {
            name: String,
        }
        let table = resolved.column.table.catalog_filter();
        let all: Vec<Column> = fetch(
            client,
            &format!(
                "SELECT a.attname AS name
                 FROM pg_attribute a
                 JOIN pg_class c ON c.oid = a.attrelid
                 JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE {table} AND a.attnum > 0 AND NOT a.attisdropped
                 ORDER BY a.attnum"
            ),
        )
        .await?;
        let vectors: Vec<VectorColumn> = fetch(client, &columns_query(&table)).await?;

        let distance = free_name("distancia", |name| all.iter().any(|c| c.name == name));
        let shown: Vec<String> = all
            .into_iter()
            .map(|c| c.name)
            .filter(|name| !vectors.iter().any(|v| v.column == *name))
            .collect();
        let key = resolved.key_columns();
        Ok(Self {
            extra: key.iter().filter(|k| !shown.contains(k)).cloned().collect(),
            shown,
            key,
            distance,
        })
    }

    /// Posición de cada columna de la clave: las mostradas, la distancia y el resto.
    fn position(&self, column: &str) -> Option<usize> {
        let find = |names: &[String]| names.iter().position(|n| n == column);
        find(&self.shown).or_else(|| find(&self.extra).map(|i| self.shown.len() + 1 + i))
    }
}

fn free_name(base: &str, taken: impl Fn(&str) -> bool) -> String {
    std::iter::once(base.to_string())
        .chain((2..).map(|n| format!("{base}_{n}")))
        .find(|name| !taken(name))
        .unwrap_or_default()
}

struct Query {
    columns: Vec<String>,
    distance: String,
    /// Cómo ordena un índice que guarda otro tipo: redondea, así que su distancia sirve para
    /// elegir las filas pero no es la que se muestra.
    rounded: Option<String>,
    extra: Vec<String>,
    alias: String,
    table: String,
    conditions: Vec<String>,
    limit: usize,
}

impl Query {
    fn new(
        comparison: &Comparison,
        layout: &Layout,
        start: &Start,
        request: &SearchRequest,
    ) -> Result<Self, String> {
        let quote = |names: &[String]| names.iter().map(|n| sql::quote_ident(n)).collect();
        let mut conditions = filter_conditions(&request.filters)?;
        conditions.push(comparison.comparable());
        if let SearchSource::Row { key } = start.source {
            conditions.push(format!("NOT ({})", key_condition(key)));
        }
        let distance = |c: &Comparison| c.distance_to(&start.vector(c));
        let real = comparison.real();
        Ok(Self {
            columns: quote(&layout.shown),
            distance: distance(&real),
            rounded: (real.kind != comparison.kind).then(|| distance(comparison)),
            extra: quote(&layout.extra),
            alias: sql::quote_ident(&layout.distance),
            table: comparison.resolved.table(),
            conditions,
            limit: request.limit,
        })
    }

    /// Ordena por el nombre de la distancia para no escribir dos veces el vector, salvo que
    /// el índice guarde otro tipo. Con `exact`, sumarle cero impide usar el índice.
    fn sql(&self, exact: bool) -> String {
        let distance = if exact {
            format!("({}) + 0", self.distance)
        } else {
            self.distance.clone()
        };
        let mut select = Vec::new();
        if !self.columns.is_empty() {
            select.push(self.columns.join(", "));
        }
        select.push(format!("{distance} AS {}", self.alias));
        if !self.extra.is_empty() {
            select.push(self.extra.join(", "));
        }
        let rounded = self.rounded.as_ref().filter(|_| !exact);
        let query = format!(
            "SELECT {}\nFROM {}\nWHERE {}\nORDER BY {}\nLIMIT {}",
            select.join(",\n       "),
            self.table,
            self.conditions.join("\n  AND "),
            rounded.unwrap_or(&self.alias),
            self.limit
        );
        match rounded {
            Some(_) => format!(
                "SELECT * FROM (\n{query}\n) AS cercanas\nORDER BY {}",
                self.alias
            ),
            None => query,
        }
    }
}

fn filter_conditions(filters: &[Filter]) -> Result<Vec<String>, String> {
    let clause = where_clause(filters)?;
    Ok(clause
        .strip_prefix(" WHERE ")
        .map(str::to_string)
        .into_iter()
        .collect())
}

/// Resultado de una búsqueda con las distancias y las claves ya separadas.
struct Page {
    result: QueryResult,
    distances: Vec<Option<f64>>,
    keys: Vec<RowKey>,
    elapsed_ms: f64,
}

impl Page {
    async fn load(client: &Client, layout: &Layout, query: &str) -> Result<Self, String> {
        let start = Instant::now();
        let mut result = run(client, query).await?;
        let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;

        let shown = layout.shown.len();
        let keys = if layout.key.is_empty() {
            Vec::new()
        } else {
            let key_of = |row: &Vec<Value>| {
                layout
                    .key
                    .iter()
                    .filter_map(|name| {
                        let value = row.get(layout.position(name)?)?;
                        Some((name.clone(), value.clone()))
                    })
                    .collect()
            };
            result.rows.iter().map(key_of).collect()
        };
        // NaN e infinito llegan como texto: no hay distancia que mostrar.
        let distances = result
            .rows
            .iter()
            .map(|row| row.get(shown).and_then(Value::as_f64))
            .collect();
        result.columns.truncate(shown);
        result.column_types.truncate(shown);
        for row in &mut result.rows {
            row.truncate(shown);
        }
        result.query_type = "SELECT".to_string();
        Ok(Self {
            result,
            distances,
            keys,
            elapsed_ms,
        })
    }

    /// Solo esas filas, en ese orden.
    fn pick(&self, positions: &[usize]) -> Self {
        Self {
            result: QueryResult {
                rows: positions
                    .iter()
                    .map(|i| self.result.rows[*i].clone())
                    .collect(),
                row_count: positions.len(),
                truncated: false,
                ..self.result.clone()
            },
            distances: positions.iter().map(|i| self.distances[*i]).collect(),
            keys: positions
                .iter()
                .filter_map(|i| self.keys.get(*i).cloned())
                .collect(),
            elapsed_ms: self.elapsed_ms,
        }
    }

    /// Con qué se reconoce una fila: su clave o, en vistas, todo su contenido.
    fn identity(&self, i: usize) -> Value {
        match self.keys.get(i) {
            Some(key) => Value::Object(key.clone()),
            None => Value::Array(self.result.rows[i].clone()),
        }
    }
}

/// Cuántas de las más cercanas encontró el índice, y cuántas había. Con empates en la
/// última posición cualquiera de las empatadas vale, pero solo hasta completar las que
/// entraban. Las filas sin distancia no son cercanas a nada y no cuentan.
pub(super) fn score(found: &[Option<f64>], exact: &[Option<f64>]) -> (usize, usize) {
    let expected = exact.iter().flatten().count();
    let worst = exact.iter().flatten().copied().fold(f64::MIN, f64::max);
    let closer = found.iter().flatten().filter(|d| **d < worst).count();
    let tied = |distances: &[Option<f64>]| {
        let tied = distances.iter().flatten().filter(|d| **d == worst);
        tied.count()
    };
    let hits = closer + tied(found).min(tied(exact));
    (hits.min(expected), expected)
}

/// Posiciones en `exact` de las filas que el índice se perdió, de más a menos cercana.
fn lost(found: &Page, exact: &Page, count: usize) -> Vec<usize> {
    let mut seen: Vec<Value> = (0..found.result.rows.len())
        .map(|i| found.identity(i))
        .collect();
    (0..exact.result.rows.len())
        .filter(|i| {
            let identity = exact.identity(*i);
            match seen.iter().position(|s| *s == identity) {
                Some(position) => {
                    seen.swap_remove(position);
                    false
                }
                None => exact.distances[*i].is_some(),
            }
        })
        .take(count)
        .collect()
}

/// Índices hnsw e ivfflat con los que Postgres va a ordenar esa consulta. Son varios si
/// la tabla está particionada, y ninguno si compara todas las filas.
pub(super) async fn vector_scans(client: &Client, query: &str) -> Result<Vec<String>, String> {
    let text = query_text(client, &format!("EXPLAIN (FORMAT JSON) {query}")).await?;
    let plan: String = text
        .rows
        .into_iter()
        .flat_map(|row| row.into_iter().flatten())
        .collect();
    let plan: Value =
        serde_json::from_str(&plan).map_err(|e| format!("No se pudo leer el plan: {e}"))?;
    let mut names = Vec::new();
    ordered_scans(&plan, &mut names);
    if names.is_empty() {
        return Ok(names);
    }

    #[derive(Deserialize)]
    struct Index {
        name: String,
    }
    let literals: Vec<_> = names.iter().map(|n| sql::quote_literal(n)).collect();
    let known: Vec<Index> = fetch(
        client,
        &format!(
            "SELECT DISTINCT c.relname AS name
             FROM pg_class c JOIN pg_am am ON am.oid = c.relam
             WHERE am.amname IN ('hnsw', 'ivfflat') AND c.relname IN ({})",
            literals.join(", ")
        ),
    )
    .await?;
    names.retain(|name| known.iter().any(|k| k.name == *name));
    Ok(names)
}

/// Nombres de los índices que devuelven las filas ya ordenadas por distancia.
fn ordered_scans(node: &Value, names: &mut Vec<String>) {
    match node {
        Value::Array(nodes) => nodes.iter().for_each(|n| ordered_scans(n, names)),
        Value::Object(fields) => {
            if let (Some(name), true) = (
                fields.get("Index Name").and_then(Value::as_str),
                fields.contains_key("Order By"),
            ) {
                names.push(name.to_string());
            }
            for child in ["Plan", "Plans"] {
                if let Some(child) = fields.get(child) {
                    ordered_scans(child, names);
                }
            }
        }
        _ => {}
    }
}

#[cfg(test)]
#[path = "search_tests.rs"]
mod integration;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn counts_the_dimensions_of_a_pasted_vector() {
        let count = count_dimensions;
        assert_eq!(count(" [1, -2.5e-3,\n .5 ] ", VectorType::Vector), Ok(3));
        assert_eq!(count("[7]", VectorType::Halfvec), Ok(1));
        assert_eq!(count("{1:0.5,9:2}/1000", VectorType::Sparsevec), Ok(1000));
        assert_eq!(count("{}/8", VectorType::Sparsevec), Ok(8));
        assert_eq!(count("010011", VectorType::Bit), Ok(6));
    }

    #[test]
    fn explains_what_is_wrong_with_a_pasted_vector() {
        let error = |text, kind| count_dimensions(text, kind).unwrap_err();
        assert!(error("1, 2, 3", VectorType::Vector).contains("corchetes"));
        assert!(error("[1, 2", VectorType::Vector).contains("completo"));
        assert!(error("[ ]", VectorType::Vector).contains("vacío"));
        assert!(error("[1, dos, 3]", VectorType::Vector).contains("valor 2"));
        assert!(error("[1,,3]", VectorType::Vector).contains("valor 2"));
        assert!(error("[1, NaN]", VectorType::Vector).contains("valor 2"));
        assert!(error("[1,2]", VectorType::Sparsevec).contains("ralo"));
        assert!(error("0102", VectorType::Bit).contains("ceros y unos"));
    }

    #[test]
    fn ties_in_the_last_place_are_not_misses() {
        let some = |values: &[f64]| values.iter().copied().map(Some).collect::<Vec<_>>();
        assert_eq!(score(&some(&[0.0, 1.0]), &some(&[0.0, 1.0])), (2, 2));
        assert_eq!(score(&some(&[0.0, 1.5]), &some(&[0.0, 1.0])), (1, 2));
        // El índice devolvió menos filas.
        assert_eq!(score(&some(&[0.0]), &some(&[0.0, 1.0, 2.0])), (1, 3));
        // Empatan más de las que entran: las que sobran no tapan a la que se perdió.
        assert_eq!(
            score(&some(&[0.0, 1.0, 1.0, 1.0]), &some(&[0.0, 0.5, 1.0, 1.0])),
            (3, 4)
        );
        // Las que no tienen distancia no se esperan ni se cuentan.
        assert_eq!(score(&[Some(0.0)], &[Some(0.0), None]), (1, 1));
        assert_eq!(score(&[None], &[None]), (0, 0));
    }

    fn page(rows: &[(i64, f64)]) -> Page {
        Page {
            result: QueryResult {
                rows: rows.iter().map(|(id, _)| vec![json!(id)]).collect(),
                ..Default::default()
            },
            distances: rows.iter().map(|(_, d)| Some(*d)).collect(),
            keys: Vec::new(),
            elapsed_ms: 0.0,
        }
    }

    #[test]
    fn lists_only_the_rows_that_were_really_lost() {
        let exact = page(&[(1, 0.0), (2, 1.0), (3, 2.0), (4, 2.0)]);
        let found = page(&[(1, 0.0), (5, 2.0), (6, 2.0), (7, 9.0)]);
        let (hits, expected) = score(&found.distances, &exact.distances);
        assert_eq!((hits, expected), (3, 4));
        assert_eq!(lost(&found, &exact, expected - hits), [1]);
    }

    #[test]
    fn two_equal_rows_of_a_view_count_as_two() {
        let exact = page(&[(1, 0.0), (1, 0.0)]);
        let found = page(&[(1, 0.0)]);
        assert_eq!(lost(&found, &exact, 1), [1]);
    }

    #[test]
    fn the_distance_never_takes_the_name_of_a_column() {
        let taken = ["distancia", "distancia_2"];
        assert_eq!(
            free_name("distancia", |n| taken.contains(&n)),
            "distancia_3"
        );
        assert_eq!(free_name("distancia", |_| false), "distancia");
    }

    #[test]
    fn finds_ordered_scans_at_any_depth() {
        let plan = json!([{ "Plan": { "Node Type": "Limit", "Plans": [
            { "Node Type": "Index Scan", "Index Name": "clave", "Index Cond": "(id = 1)" },
            { "Node Type": "Merge Append", "Plans": [
                { "Index Name": "parte_1", "Order By": "(v <=> $0)" },
                { "Index Name": "parte_2", "Order By": "(v <=> $0)" },
            ] },
        ] } }]);
        let mut names = Vec::new();
        ordered_scans(&plan, &mut names);
        assert_eq!(names, ["parte_1", "parte_2"]);
    }
}
