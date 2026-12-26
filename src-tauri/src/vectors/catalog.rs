//! Qué columnas vectoriales hay y cómo nombrar lo que instala la extensión, que puede
//! estar en cualquier esquema.

use super::{
    Extension, Metric, RelationKind, VectorColumn, VectorOverview, VectorTarget, VectorType,
};
use crate::session::Purpose;
use crate::simple_db::{fetch, query_text, Relation, SimpleDatabase};
use crate::sql;
use tokio_postgres::Client;

const EXTENSION: &str = "SELECT e.extversion AS version, n.nspname AS schema
     FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
     WHERE e.extname = 'vector'";

/// Un `bit(1)` es una bandera, no un vector. Desde acá se consideran huellas binarias.
const MIN_BITS: i32 = 32;

/// Filas que se miran para saber la dimensión de una columna que no la declara.
const DIMENSION_SAMPLE: usize = 1000;

fn columns_query(condition: &str) -> String {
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

    /// Dimensión con la que se trabaja: la declarada o, si no hay, la más común entre las
    /// primeras filas. `None` si no hay vectores.
    pub async fn dimensions(&self, client: &Client) -> Result<Option<i32>, String> {
        if self.column.dimensions.is_some() {
            return Ok(self.column.dimensions);
        }
        let query = format!(
            "SELECT {}(v) FROM (SELECT {} AS v FROM {} WHERE {} IS NOT NULL LIMIT {DIMENSION_SAMPLE}) s
             GROUP BY 1 ORDER BY count(*) DESC, 1 DESC LIMIT 1",
            self.own("vector_dims"),
            self.ident(),
            self.table(),
            self.ident(),
        );
        let rows = query_text(client, &query).await?.rows;
        Ok(rows
            .into_iter()
            .next()
            .and_then(|row| row.into_iter().next().flatten())
            .and_then(|n| n.parse().ok()))
    }

    /// Condición que deja solo los vectores de esa dimensión. Si la columna la declara no
    /// hace falta, y si no, un índice parcial solo se usa con esta misma condición.
    pub fn dimension_filter(&self, dimensions: i32) -> Option<String> {
        self.column.dimensions.is_none().then(|| {
            format!(
                "{}({}) = {dimensions}",
                self.own("vector_dims"),
                self.ident()
            )
        })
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
