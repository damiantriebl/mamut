//! Qué columnas vectoriales hay y cómo nombrar lo que instala la extensión, que puede
//! estar en cualquier esquema.

use super::{
    Extension, Metric, RelationKind, VectorColumn, VectorOverview, VectorTarget, VectorType,
};
use crate::session::Purpose;
use crate::simple_db::{fetch, query_text, Relation, SimpleDatabase};
use crate::sql;
use serde::Deserialize;
use tokio_postgres::Client;

const EXTENSION: &str = "SELECT e.extversion AS version, n.nspname AS schema
     FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
     WHERE e.extname = 'vector'";

/// Un `bit(1)` es una bandera, no un vector. Desde acá se consideran huellas binarias.
const MIN_BITS: i32 = 32;

/// Vectores que se miran para saber la dimensión de una columna que no la declara.
const DIMENSION_SAMPLE: usize = 2000;

/// Bloques que se leen de una tabla grande para estimar algo de toda.
const SAMPLE_BLOCKS: i64 = 500;

/// Con la misma semilla, los mismos datos dan siempre las mismas filas.
pub(super) const SEED: i32 = 42;

/// Expresión que ordena las filas al azar, pero siempre igual.
pub(super) fn shuffle(fields: &[String]) -> String {
    format!("hashtextextended(ROW({})::text, {SEED})", fields.join(", "))
}

pub(super) fn columns_query(condition: &str) -> String {
    format!(
        "SELECT json_build_object('schema', n.nspname, 'name', c.relname) AS table,
                a.attname AS column,
                t.typname AS type,
                CASE WHEN a.atttypmod > 0 THEN a.atttypmod END AS dimensions,
                CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized_view'
                               ELSE 'table' END AS relation,
                CASE WHEN c.relkind = 'v' OR c.reltuples < 0 THEN NULL
                     ELSE c.reltuples::bigint END AS row_count,
                EXISTS (SELECT 1 FROM pg_index i
                        JOIN pg_class ic ON ic.oid = i.indexrelid
                        JOIN pg_am am ON am.oid = ic.relam
                        JOIN pg_depend d ON d.classid = 'pg_class'::regclass
                             AND d.objid = i.indexrelid AND d.refobjid = c.oid
                             AND d.refobjsubid = a.attnum
                        WHERE i.indrelid = c.oid AND am.amname IN ('hnsw', 'ivfflat')) AS indexed
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_type t ON t.oid = a.atttypid
         WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r', 'p', 'm', 'v')
           AND (EXISTS (SELECT 1 FROM pg_depend d JOIN pg_extension e ON e.oid = d.refobjid
                        WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid
                          AND d.refclassid = 'pg_extension'::regclass AND d.deptype = 'e'
                          AND e.extname = 'vector' AND t.typname IN ('vector', 'halfvec', 'sparsevec'))
                OR (t.oid = 'pg_catalog.bit'::regtype AND a.atttypmod >= {MIN_BITS}))
           AND {condition}
         ORDER BY n.nspname, c.relname, a.attnum"
    )
}

impl SimpleDatabase {
    pub async fn vector_columns(&self) -> Result<VectorOverview, String> {
        self.operate(Purpose::Read, async |client| {
            let extension: Option<Extension> = fetch(client, EXTENSION).await?.into_iter().next();
            let own = "NOT c.relispartition AND n.nspname <> 'information_schema'
                       AND n.nspname NOT LIKE 'pg\\_%'";
            let columns = match &extension {
                Some(_) => fetch(client, &columns_query(own)).await?,
                None => Vec::new(),
            };
            Ok(VectorOverview { extension, columns })
        })
        .await
    }
}

/// Lo que ocupa una tabla, con sus particiones.
#[derive(Deserialize)]
struct Extent {
    blocks: i64,
    /// Filas que habría si los bloques de hoy están tan llenos como cuando se juntaron las
    /// estadísticas. `None` si nunca se juntaron, o si la tabla estaba vacía.
    rows: Option<f64>,
}

impl Extent {
    /// Qué parte de la tabla conviene leer, y cómo pedirla. Los bloques salen de toda la
    /// tabla: los primeros suelen ser los más viejos y no parecerse al resto.
    fn sampling(&self) -> (f64, String) {
        if self.blocks <= SAMPLE_BLOCKS {
            return (1.0, String::new());
        }
        let share = SAMPLE_BLOCKS as f64 / self.blocks as f64;
        let clause = format!(
            " TABLESAMPLE SYSTEM ({}) REPEATABLE ({SEED})",
            share * 100.0
        );
        (share, clause)
    }
}

/// Una columna vectorial con lo necesario para armar consultas sobre ella.
pub(crate) struct Resolved {
    pub column: VectorColumn,
    pub extension: Extension,
    relation: Relation,
}

impl Resolved {
    pub async fn load(client: &Client, target: &VectorTarget) -> Result<Self, String> {
        let extension = fetch(client, EXTENSION)
            .await?
            .into_iter()
            .next()
            .ok_or("Esta base no tiene instalada la extensión pgvector.")?;
        let condition = format!(
            "{} AND a.attname = {}",
            target.table.catalog_filter(),
            sql::quote_literal(&target.column)
        );
        let column = fetch(client, &columns_query(&condition))
            .await?
            .into_iter()
            .next()
            .ok_or_else(|| {
                format!(
                    "{} no tiene una columna vectorial {}. Actualizá la estructura.",
                    target.table.quoted(),
                    sql::quote_ident(&target.column)
                )
            })?;
        let relation = Relation::load(client, &target.table).await?;
        Ok(Self {
            column,
            extension,
            relation,
        })
    }

    /// `"esquema"."tabla"`
    pub fn table(&self) -> String {
        self.column.table.quoted()
    }

    /// `"columna"`
    pub fn ident(&self) -> String {
        sql::quote_ident(&self.column.column)
    }

    /// Función o tipo de la extensión, con su esquema.
    pub fn own(&self, name: &str) -> String {
        sql::qualified(&self.extension.schema, name)
    }

    /// Tipo con dimensión: `"public"."halfvec"(3072)`. `bit` es de Postgres.
    pub fn type_name(&self, kind: VectorType, dimensions: i32) -> String {
        match kind {
            VectorType::Bit => format!("pg_catalog.bit({dimensions})"),
            _ => format!("{}({dimensions})", self.own(kind.name())),
        }
    }

    /// `OPERATOR("public".<=>)`: sirve aunque el esquema no esté en `search_path`.
    pub fn operator(&self, metric: Metric) -> String {
        format!(
            "OPERATOR({}.{})",
            sql::quote_ident(&self.extension.schema),
            metric.symbol()
        )
    }

    pub fn is_at_least(&self, major: u32, minor: u32) -> bool {
        version(&self.extension.version) >= (major, minor)
    }

    pub fn is_view(&self) -> bool {
        self.column.relation == RelationKind::View
    }

    /// Columnas que ubican una fila. Sin clave primaria, su posición física, que vale
    /// hasta que la fila se modifique. En vistas no hay ninguna.
    pub fn key_columns(&self) -> Vec<String> {
        match &self.relation.key {
            Some(key) => key.clone(),
            None if self.is_view() => Vec::new(),
            None => vec!["tableoid".to_string(), "ctid".to_string()],
        }
    }

    /// Cuántas dimensiones tiene el vector de cada fila.
    pub fn size(&self) -> String {
        if self.column.kind == VectorType::Sparsevec && !self.is_at_least(1, 0) {
            // Hasta la 1.0, `vector_dims` no acepta sparsevec: solo lo dice su texto.
            return format!("split_part({}::text, '/', 2)::int", self.ident());
        }
        format!("{}({})", self.own("vector_dims"), self.ident())
    }

    /// La dimensión declarada o, si no hay, la más común en una muestra de toda la tabla.
    /// `None` si no hay vectores.
    pub async fn dimensions(&self, client: &Client) -> Result<Option<i32>, String> {
        if self.column.dimensions.is_some() {
            return Ok(self.column.dimensions);
        }
        let (table, column) = (self.table(), self.ident());
        let mut samples = Vec::new();
        if !self.is_view() {
            let (_, sampling) = self.extent(client).await?.sampling();
            let key: Vec<_> = self
                .key_columns()
                .iter()
                .map(|c| sql::quote_ident(c))
                .collect();
            // Primero elige las filas y después lee los vectores, que Postgres guarda aparte
            // cuando son grandes.
            samples.push(format!(
                "SELECT {column} FROM {table}{sampling} WHERE {column} IS NOT NULL ORDER BY {}",
                shuffle(&key)
            ));
        }
        // En la muestra puede no haber ninguno si casi todas las filas están en NULL.
        samples.push(format!(
            "SELECT {column} FROM {table} WHERE {column} IS NOT NULL"
        ));
        for sample in samples {
            let query = format!(
                "SELECT {} FROM ({sample} LIMIT {DIMENSION_SAMPLE}) s
                 GROUP BY 1 ORDER BY count(*) DESC, 1 DESC LIMIT 1",
                self.size()
            );
            let rows = query_text(client, &query).await?.rows;
            let found = rows.into_iter().flatten().flatten().next();
            if let Some(dimensions) = found.and_then(|n| n.parse().ok()) {
                return Ok(Some(dimensions));
            }
        }
        Ok(None)
    }

    /// Cuántas filas tiene la tabla ahora, más o menos.
    pub async fn rows(&self, client: &Client) -> Result<i64, String> {
        let extent = self.extent(client).await?;
        if let Some(rows) = extent.rows {
            return Ok(rows as i64);
        }
        #[derive(Deserialize)]
        struct Count {
            rows: i64,
        }
        let (share, sampling) = extent.sampling();
        let query = format!("SELECT count(*) AS rows FROM {}{sampling}", self.table());
        let counts: Vec<Count> = fetch(client, &query).await?;
        let rows = counts.first().map_or(0, |c| c.rows);
        Ok((rows as f64 / share) as i64)
    }

    async fn extent(&self, client: &Client) -> Result<Extent, String> {
        let query = format!(
            "WITH own AS (SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                          WHERE {})
             SELECT coalesce(sum(p.blocks), 0)::bigint AS blocks,
                    CASE WHEN bool_and(p.blocks = 0 OR (p.reltuples > 0 AND p.relpages > 0))
                         THEN coalesce(sum(p.reltuples / nullif(p.relpages, 0) * p.blocks), 0)
                    END AS rows
             FROM (SELECT c.reltuples, c.relpages,
                          coalesce(pg_relation_size(c.oid), 0)
                              / current_setting('block_size')::int AS blocks
                   FROM pg_class c
                   WHERE c.oid IN (SELECT oid FROM own
                                   UNION SELECT t.relid FROM own, pg_partition_tree(own.oid) t
                                   WHERE t.isleaf)) p",
            self.column.table.catalog_filter()
        );
        fetch(client, &query)
            .await?
            .into_iter()
            .next()
            .ok_or_else(|| "El servidor no devolvió datos.".to_string())
    }

    /// Si el usuario de la conexión puede leer la columna.
    pub async fn is_readable(&self, client: &Client) -> Result<bool, String> {
        let query = format!(
            "SELECT 1 FROM pg_attribute a
             JOIN pg_class c ON c.oid = a.attrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE {} AND a.attname = {} AND has_schema_privilege(n.oid, 'USAGE')
               AND has_column_privilege(c.oid, a.attnum, 'SELECT')",
            self.column.table.catalog_filter(),
            sql::quote_literal(&self.column.column)
        );
        Ok(!query_text(client, &query).await?.rows.is_empty())
    }

    /// Condición que deja solo los vectores de esa dimensión. Si la columna la declara no
    /// hace falta, y si no, un índice parcial solo se usa con esta misma condición.
    pub fn dimension_filter(&self, dimensions: i32) -> Option<String> {
        self.column
            .dimensions
            .is_none()
            .then(|| format!("{} = {dimensions}", self.size()))
    }
}

/// "0.8.0" -> (0, 8)
fn version(text: &str) -> (u32, u32) {
    let mut parts = text.split('.').map(|p| p.parse().unwrap_or(0));
    (parts.next().unwrap_or(0), parts.next().unwrap_or(0))
}

#[cfg(test)]
#[path = "catalog_tests.rs"]
mod integration;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_versions_as_numbers() {
        assert!(version("0.10.1") > version("0.8.0"));
        assert!(version("1.0.0") > version("0.8.0"));
        assert_eq!(version("0.5"), (0, 5));
    }
}
