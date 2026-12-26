//! Columnas de pgvector: qué hay, cómo se distribuyen, qué se parece a qué y si los
//! índices aciertan.

mod catalog;
mod indexes;
mod map;
mod projection;
mod quality;
mod recall;
mod search;
#[cfg(test)]
mod testing;

pub(crate) use catalog::Resolved;

use crate::session::Session;
use crate::simple_db::{Filter, QueryResult, SimpleDatabase, TableRef, CANCELLED};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

/// Identifica una fila: su clave primaria o, si la tabla no tiene, `tableoid` y `ctid`.
pub type RowKey = Map<String, Value>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VectorType {
    Vector,
    Halfvec,
    Sparsevec,
    Bit,
}

impl VectorType {
    pub fn name(self) -> &'static str {
        match self {
            Self::Vector => "vector",
            Self::Halfvec => "halfvec",
            Self::Sparsevec => "sparsevec",
            Self::Bit => "bit",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Metric {
    Cosine,
    L2,
    /// `<#>` devuelve el producto con el signo cambiado, para que menos sea más parecido.
    InnerProduct,
    L1,
    Hamming,
    Jaccard,
}

impl Metric {
    pub const ALL: [Self; 6] = [
        Self::Cosine,
        Self::L2,
        Self::InnerProduct,
        Self::L1,
        Self::Hamming,
        Self::Jaccard,
    ];

    pub fn symbol(self) -> &'static str {
        match self {
            Self::Cosine => "<=>",
            Self::L2 => "<->",
            Self::InnerProduct => "<#>",
            Self::L1 => "<+>",
            Self::Hamming => "<~>",
            Self::Jaccard => "<%>",
        }
    }

    /// Clase de operadores del índice: `vector_cosine_ops`, `bit_hamming_ops`...
    pub fn operator_class(self, kind: VectorType) -> String {
        let suffix = match self {
            Self::Cosine => "cosine",
            Self::L2 => "l2",
            Self::InnerProduct => "ip",
            Self::L1 => "l1",
            Self::Hamming => "hamming",
            Self::Jaccard => "jaccard",
        };
        format!("{}_{suffix}_ops", kind.name())
    }
}

// ----- Qué hay -----

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Extension {
    pub version: String,
    pub schema: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RelationKind {
    Table,
    MaterializedView,
    View,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VectorColumn {
    pub table: TableRef,
    pub column: String,
    #[serde(rename = "type")]
    pub kind: VectorType,
    /// `None` si la columna se declaró sin dimensión: puede mezclar varias.
    pub dimensions: Option<i32>,
    pub relation: RelationKind,
    /// Estimación del servidor; `None` si la tabla nunca se analizó.
    pub row_count: Option<i64>,
    /// Tiene al menos un índice hnsw o ivfflat.
    pub indexed: bool,
}

#[derive(Debug, Serialize)]
pub struct VectorOverview {
    /// `None` si la base no tiene pgvector instalado.
    pub extension: Option<Extension>,
    pub columns: Vec<VectorColumn>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct VectorTarget {
    pub table: TableRef,
    pub column: String,
}

// ----- Mapa -----

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MapMethod {
    /// t-SNE: junta las filas parecidas. Las distancias largas del dibujo no dicen nada.
    Groups,
    /// PCA: los dos ejes en los que más varían los datos.
    Linear,
}

#[derive(Debug, Clone, Deserialize)]
pub struct MapRequest {
    pub target: VectorTarget,
    #[serde(default)]
    pub filters: Vec<Filter>,
    pub sample: usize,
    pub method: MapMethod,
    /// Columna con el texto de cada punto.
    #[serde(default)]
    pub label: Option<String>,
    /// Columna que da el color.
    #[serde(default)]
    pub color: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct MapPoint {
    pub x: f32,
    pub y: f32,
    /// `None` en vistas: no hay cómo volver a encontrar la fila.
    pub key: Option<RowKey>,
    /// Hasta 200 caracteres; si el texto sigue, termina en "…".
    pub label: Option<String>,
    pub color: Value,
}

#[derive(Debug, Serialize)]
pub struct VectorMap {
    pub points: Vec<MapPoint>,
    /// Filas que cumplen los filtros, tengan vector o no.
    pub total: i64,
    /// De esas, las que tienen el vector en NULL.
    pub nulls: i64,
    /// Filas de la muestra que no se dibujan porque su vector tiene otra dimensión.
    pub other_dimensions: usize,
    /// `None` si no hay ningún vector.
    pub dimensions: Option<i32>,
    /// Con PCA, la parte de la variación (de 0 a 1) que muestra cada eje.
    pub explained: Option<[f64; 2]>,
}

// ----- Búsqueda -----

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SearchSource {
    /// La fila de partida no aparece en los resultados.
    Row { key: RowKey },
    /// Escrito como lo muestra Postgres: `[1,2,3]` o `{1:0.5}/1000`.
    Vector { text: String },
}

#[derive(Debug, Clone, Deserialize)]
pub struct SearchRequest {
    pub target: VectorTarget,
    pub source: SearchSource,
    pub metric: Metric,
    #[serde(default)]
    pub filters: Vec<Filter>,
    pub limit: usize,
    /// Repite la búsqueda sin índice para saber qué se perdió.
    #[serde(default)]
    pub compare: bool,
}

#[derive(Debug, Serialize)]
pub struct VectorSearch {
    /// Las columnas de la tabla, sin las vectoriales. La distancia va aparte.
    pub result: QueryResult,
    /// Una por fila. `None` si no se puede calcular, como el coseno de un vector en cero.
    pub distances: Vec<Option<f64>>,
    /// Una por fila; vacío en vistas.
    pub keys: Vec<RowKey>,
    /// Índice vectorial que usó Postgres; `None` si comparó todas las filas.
    pub index: Option<String>,
    pub elapsed_ms: f64,
    /// La consulta que se ejecutó, para abrirla en el editor.
    pub sql: String,
    /// Filas que quedan afuera por tener otra dimensión no se cuentan acá.
    pub dimensions: Option<i32>,
    pub exact: Option<ExactSearch>,
}

#[derive(Debug, Serialize)]
pub struct ExactSearch {
    pub elapsed_ms: f64,
    /// Cuántas de las más cercanas de verdad encontró el índice.
    pub hits: usize,
    pub expected: usize,
    /// Las que se perdió, de más a menos cercana, con las mismas columnas que `result`.
    pub missing: QueryResult,
    pub missing_distances: Vec<Option<f64>>,
    pub missing_keys: Vec<RowKey>,
}

// ----- Calidad -----

#[derive(Debug, Serialize)]
pub struct VectorQuality {
    pub total: i64,
    /// Filas miradas. Menos que `total` si la tabla es grande: es una muestra al azar.
    pub analyzed: i64,
    pub sampled: bool,
    /// Los conteos que siguen son sobre las filas miradas.
    pub nulls: i64,
    pub zeros: i64,
    pub duplicates: Duplicates,
    pub dimensions: Vec<DimensionCount>,
    /// `None` si no hay ningún vector.
    pub norms: Option<Norms>,
}

#[derive(Debug, Default, Serialize)]
pub struct Duplicates {
    /// Filas que sobran: con tres copias iguales, sobran dos.
    pub extra_rows: i64,
    /// Los vectores más repetidos, hasta cinco.
    pub groups: Vec<DuplicateGroup>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DuplicateGroup {
    pub rows: i64,
    /// Una de las filas del grupo; `None` en vistas.
    pub key: Option<RowKey>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DimensionCount {
    pub dimensions: i32,
    pub rows: i64,
}

#[derive(Debug, Serialize)]
pub struct Norms {
    pub min: f64,
    pub max: f64,
    pub mean: f64,
    /// Todos los vectores que no están en cero miden 1.
    pub normalized: bool,
    pub histogram: Vec<NormBin>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct NormBin {
    pub from: f64,
    pub to: f64,
    pub rows: i64,
}

// ----- Índices -----

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum IndexMethod {
    Hnsw,
    Ivfflat,
}

impl IndexMethod {
    pub fn name(self) -> &'static str {
        match self {
            Self::Hnsw => "hnsw",
            Self::Ivfflat => "ivfflat",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VectorIndex {
    pub schema: String,
    pub name: String,
    pub method: IndexMethod,
    pub metric: Metric,
    /// Tipo con el que se guarda en el índice: una columna `vector` puede indexarse como
    /// `halfvec`.
    pub stored_as: VectorType,
    /// Lo que indexa: `embedding` o `(embedding::halfvec(3072))`.
    pub expression: String,
    /// Condición de un índice parcial.
    pub predicate: Option<String>,
    pub m: Option<i32>,
    pub ef_construction: Option<i32>,
    pub lists: Option<i32>,
    pub size_bytes: i64,
    /// Veces que se usó desde que el servidor lleva la cuenta.
    pub scans: i64,
    /// `false` si quedó a medio crear: ocupa lugar y no se usa.
    pub valid: bool,
    pub definition: String,
}

/// Una forma de indexar la columna que esta base admite.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct IndexOption {
    pub method: IndexMethod,
    pub stored_as: VectorType,
    pub metrics: Vec<Metric>,
}

#[derive(Debug, Serialize)]
pub struct VectorIndexes {
    pub indexes: Vec<VectorIndex>,
    /// De más a menos recomendada.
    pub options: Vec<IndexOption>,
    /// Por qué no se puede crear ninguno, o qué límite tiene la columna.
    pub note: Option<String>,
    /// De cuántas dimensiones son los vectores que cubriría un índice nuevo. `None` si no se
    /// puede saber.
    pub dimensions: Option<i32>,
    /// Cantidad de listas para ivfflat según las filas que hay.
    pub suggested_lists: i32,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateVectorIndex {
    pub target: VectorTarget,
    pub name: String,
    pub method: IndexMethod,
    pub stored_as: VectorType,
    pub metric: Metric,
    /// Las que informó `VectorIndexes`: se crea lo que se mostró, aunque hayan cambiado los
    /// datos.
    pub dimensions: i32,
    #[serde(default)]
    pub m: Option<i32>,
    #[serde(default)]
    pub ef_construction: Option<i32>,
    #[serde(default)]
    pub lists: Option<i32>,
    /// Tarda más, pero la tabla sigue aceptando escrituras.
    #[serde(default)]
    pub concurrently: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct IndexProgress {
    /// Cómo se llama mientras tanto; `None` si todavía no se ve desde otras conexiones.
    pub index: Option<String>,
    /// En español, para mostrar tal cual.
    pub phase: String,
    /// De 0 a 100; `None` si esta etapa no informa avance.
    pub percent: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RecallRequest {
    pub target: VectorTarget,
    pub index_schema: String,
    pub index_name: String,
    /// Cuántas filas cercanas pide cada búsqueda.
    pub k: usize,
    /// Cuántas filas al azar se usan como punto de partida.
    pub queries: usize,
    /// Valores a probar de `hnsw.ef_search` o `ivfflat.probes`.
    pub values: Vec<i32>,
}

#[derive(Debug, Serialize)]
pub struct RecallReport {
    /// `hnsw.ef_search` o `ivfflat.probes`.
    pub parameter: String,
    /// El valor con el que buscan hoy las conexiones nuevas.
    pub current_value: i32,
    /// Búsquedas que se hicieron de verdad: puede haber menos filas que las pedidas.
    pub queries: usize,
    pub exact_ms: f64,
    pub points: Vec<RecallPoint>,
}

#[derive(Debug, Serialize)]
pub struct RecallPoint {
    pub value: i32,
    /// De 0 a 1.
    pub recall: f64,
    pub average_ms: f64,
}

/// Cada cuánto se repite el corte, y cuántas veces antes de cerrar la conexión sin más.
const INTERRUPT_AGAIN: Duration = Duration::from_millis(250);
const INTERRUPTS: usize = 8;

impl SimpleDatabase {
    /// Hace algo largo en una conexión aparte: no frena la pantalla ni el editor, y se
    /// corta con `cancel_query(run_id)`. Lo que `work` deje a medias en la base lo tiene
    /// que limpiar quien llama.
    pub(crate) async fn separately<T, F, W>(
        &self,
        run_id: Option<&str>,
        work: F,
    ) -> Result<T, String>
    where
        F: FnOnce(Arc<Session>) -> W,
        W: Future<Output = Result<T, String>>,
    {
        let cancelled = || Err(format!("{CANCELLED}."));
        let control = self.runs.start(run_id)?;
        let session = tokio::select! {
            biased;
            () = control.cancelled() => return cancelled(),
            session = self.separate_client() => Arc::new(session?),
        };
        let work = work(session.clone());
        tokio::pin!(work);
        tokio::select! {
            biased;
            result = &mut work => return result,
            () = control.cancelled() => {}
        }
        for _ in 0..INTERRUPTS {
            // Si el corte no llega, alcanza con cerrar esta conexión.
            let sent = session.interrupt().await;
            let ended = tokio::time::timeout(INTERRUPT_AGAIN, &mut work).await;
            if let Ok(Ok(result)) = ended {
                // Terminó justo antes del corte: lo hecho, hecho está.
                return Ok(result);
            }
            if ended.is_ok() || sent.is_err() {
                break;
            }
        }
        cancelled()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_the_operator_class_of_each_type() {
        assert_eq!(
            Metric::Cosine.operator_class(VectorType::Vector),
            "vector_cosine_ops"
        );
        assert_eq!(
            Metric::InnerProduct.operator_class(VectorType::Halfvec),
            "halfvec_ip_ops"
        );
        assert_eq!(
            Metric::Hamming.operator_class(VectorType::Bit),
            "bit_hamming_ops"
        );
    }

    #[test]
    fn requests_arrive_as_the_interface_sends_them() {
        let request: SearchRequest = serde_json::from_value(serde_json::json!({
            "target": { "table": { "schema": "public", "name": "t" }, "column": "v" },
            "source": { "kind": "row", "key": { "id": 1 } },
            "metric": "inner_product",
            "limit": 10,
        }))
        .unwrap();
        assert_eq!(request.metric, Metric::InnerProduct);
        assert!(matches!(request.source, SearchSource::Row { .. }));
        assert!(!request.compare);
    }
}
