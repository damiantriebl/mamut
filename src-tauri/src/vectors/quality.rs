//! Problemas de los datos: vectores vacíos, repetidos, sin normalizar o de otra dimensión.

use super::{
    DimensionCount, DuplicateGroup, Duplicates, NormBin, Norms, Resolved, RowKey, VectorQuality,
    VectorTarget, VectorType,
};
use crate::simple_db::{describe_error, query_text, run, SimpleDatabase};
use crate::sql;
use serde::Deserialize;
use serde_json::Value;
use tokio_postgres::Client;

/// Con más filas se mira una muestra al azar de este tamaño.
const SAMPLE: i64 = 50_000;
const BINS: usize = 20;
const GROUPS: usize = 5;
/// Cuánto puede apartarse de 1 un vector normalizado, por el redondeo de su tipo o de
/// quien lo guardó. `halfvec` tiene unas tres cifras. Es el mismo margen que usa la
/// grilla (`NORM_TOLERANCE` en `src/utils/vector.ts`): las dos dicen si está normalizado.
const NORM_TOLERANCE: f64 = 1e-3;

impl SimpleDatabase {
    pub async fn vector_quality(
        &self,
        target: &VectorTarget,
        run_id: Option<&str>,
    ) -> Result<VectorQuality, String> {
        self.separately(run_id, |session| async move {
            // Una sola foto de la base: si no, los conteos podrían no coincidir.
            session
                .batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
                .await
                .map_err(|e| describe_error(&e))?;
            let resolved = Resolved::load(&session, target).await?;
            measure(&session, &resolved, SAMPLE).await
        })
        .await
    }
}

#[derive(Deserialize)]
struct Summary {
    analyzed: i64,
    nulls: i64,
    zeros: i64,
    extra_rows: i64,
    dimensions: Vec<DimensionCount>,
    /// De los vectores que no están en cero; `None` si no hay o son bits.
    min: Option<f64>,
    max: Option<f64>,
    mean: Option<f64>,
    bins: Vec<Bin>,
}

#[derive(Deserialize)]
struct Bin {
    /// Desde 1.
    number: usize,
    rows: i64,
}

async fn measure(
    client: &Client,
    resolved: &Resolved,
    sample: i64,
) -> Result<VectorQuality, String> {
    let count = format!("SELECT count(*) FROM {}", resolved.table());
    let total: i64 = query_text(client, &count)
        .await?
        .rows
        .first()
        .and_then(|row| row.first()?.as_deref()?.parse().ok())
        .ok_or("No se pudo contar las filas.")?;
    let sampled = total > sample;

    let keys = resolved.key_columns();
    let query = summary_query(resolved, &keys, sampled.then_some((sample, total)));
    let rows = run(client, &query).await?.rows;
    let summary = rows
        .first()
        .and_then(|row| row.first()?.as_str())
        .ok_or("El servidor no devolvió datos.")?;
    let summary: Summary = serde_json::from_str(summary)
        .map_err(|e| format!("Respuesta inesperada del servidor: {e}"))?;
    let groups = rows
        .iter()
        .filter_map(|row| {
            Some(DuplicateGroup {
                rows: row.get(1)?.as_i64()?,
                key: group_key(&keys, row.get(2..)?),
            })
        })
        .collect();

    let vectors = summary.analyzed - summary.nulls;
    let norms = (resolved.column.kind != VectorType::Bit && vectors > 0).then(|| norms(&summary));
    Ok(VectorQuality {
        total,
        analyzed: summary.analyzed,
        sampled,
        nulls: summary.nulls,
        zeros: summary.zeros,
        duplicates: Duplicates {
            extra_rows: summary.extra_rows,
            groups,
        },
        dimensions: summary.dimensions,
        norms,
    })
}

fn group_key(columns: &[String], values: &[Value]) -> Option<RowKey> {
    (!columns.is_empty()).then(|| {
        columns
            .iter()
            .cloned()
            .zip(values.iter().cloned())
            .collect()
    })
}

/// Todo sale de una sola recorrida. De cada vector queda lo mínimo (medida y huella): con
/// miles de dimensiones, guardarlos enteros ocuparía cientos de megas. Devuelve una fila
/// por grupo de repetidos, y al menos una, con el resumen adelante.
fn summary_query(resolved: &Resolved, keys: &[String], sample: Option<(i64, i64)>) -> String {
    let column = resolved.ident();
    let kind = resolved.column.kind;
    let function = |name: &str| format!("{}({column})", resolved.own(name));
    let (norm, zero, content) = match kind {
        VectorType::Bit => (
            "NULL::float8".to_string(),
            format!("position(B'1' IN {column}) = 0"),
            column.clone(),
        ),
        _ => {
            let norm = function(match kind {
                VectorType::Vector => "vector_norm",
                _ => "l2_norm",
            });
            let send = function(&format!("{}_send", kind.name()));
            (
                norm.clone(),
                format!("{norm} = 0"),
                format!("sha256({send})"),
            )
        }
    };
    let dimensions = match resolved.column.dimensions {
        Some(declared) => format!("CASE WHEN {column} IS NOT NULL THEN {declared} END"),
        None => resolved.size(),
    };
    // Los nombres de la clave son del usuario: acá se llaman k1, k2...
    let aliases: Vec<String> = (1..=keys.len()).map(|i| format!("k{i}")).collect();
    let listed = |prefix: &str| -> String {
        aliases
            .iter()
            .map(|alias| format!(", {prefix}{alias}"))
            .collect()
    };
    let selected: String = keys
        .iter()
        .zip(&aliases)
        .map(|(key, alias)| format!(", {} AS {alias}", sql::quote_ident(key)))
        .collect();
    let (chance, cut) = match sample {
        // Se pide un poco de más y se recorta al azar, así ninguna parte de la tabla
        // queda favorecida.
        Some((size, total)) => (
            format!(
                " WHERE random() < {}",
                (size as f64 + 6.0 * (size as f64).sqrt()) / total as f64
            ),
            format!(" ORDER BY random() LIMIT {size}"),
        ),
        None => Default::default(),
    };
    let order = if keys.is_empty() {
        String::new()
    } else {
        format!(" ORDER BY {}", aliases.join(", "))
    };
    format!(
        "WITH muestra AS (
            SELECT * FROM (
                SELECT {dimensions} AS dimensiones, {norm} AS norma, {zero} AS cero,
                       {content} AS contenido{selected}
                FROM {table}{chance}) filas{cut}
         ), copias AS (
            SELECT count(*) OVER (PARTITION BY contenido) AS cantidad,
                   row_number() OVER (PARTITION BY contenido{order}) AS numero{keys}
            FROM muestra WHERE contenido IS NOT NULL
         ), rango AS (
            SELECT min(norma) AS menor, max(norma) AS mayor, avg(norma) AS media
            FROM muestra WHERE NOT cero
         ), barras AS (
            SELECT least(width_bucket(norma, menor, mayor, {BINS}), {BINS}) AS number,
                   count(*) AS rows
            FROM muestra, rango WHERE NOT cero AND menor < mayor GROUP BY 1
         ), resumen AS (
            SELECT json_build_object(
                'analyzed', (SELECT count(*) FROM muestra),
                'nulls', (SELECT count(*) FROM muestra WHERE contenido IS NULL),
                'zeros', (SELECT count(*) FROM muestra WHERE cero),
                'extra_rows', (SELECT count(*) FROM copias WHERE numero > 1),
                'dimensions', (SELECT coalesce(json_agg(d), '[]') FROM (
                    SELECT dimensiones AS dimensions, count(*) AS rows FROM muestra
                    WHERE dimensiones IS NOT NULL GROUP BY 1 ORDER BY 2 DESC, 1 DESC) d),
                'min', menor, 'max', mayor, 'mean', media,
                'bins', (SELECT coalesce(json_agg(b), '[]') FROM barras b)
            )::text AS resumen FROM rango
         ), grupos AS (
            SELECT cantidad{keys} FROM copias WHERE numero = 1 AND cantidad > 1
            ORDER BY cantidad DESC{keys} LIMIT {GROUPS}
         )
         SELECT r.resumen, g.cantidad{group_keys}
         FROM resumen r LEFT JOIN grupos g ON true
         ORDER BY g.cantidad DESC{group_keys}",
        table = resolved.table(),
        keys = listed(""),
        group_keys = listed("g."),
    )
}

fn norms(summary: &Summary) -> Norms {
    let (Some(min), Some(max), Some(mean)) = (summary.min, summary.max, summary.mean) else {
        // Todos en cero.
        return Norms {
            min: 0.0,
            max: 0.0,
            mean: 0.0,
            normalized: false,
            histogram: Vec::new(),
        };
    };
    let normalized = [min, max].iter().all(|n| (n - 1.0).abs() < NORM_TOLERANCE);
    let rows = summary.analyzed - summary.nulls - summary.zeros;
    // Si solo las separa el redondeo, son iguales.
    let histogram = if normalized || max - min <= NORM_TOLERANCE * max {
        vec![NormBin {
            from: min,
            to: max,
            rows,
        }]
    } else {
        let edge = |i: usize| min + (max - min) * i as f64 / BINS as f64;
        (1..=BINS)
            .map(|number| NormBin {
                from: edge(number - 1),
                to: edge(number),
                rows: summary
                    .bins
                    .iter()
                    .find(|b| b.number == number)
                    .map_or(0, |b| b.rows),
            })
            .collect()
    };
    Norms {
        min,
        max,
        mean,
        normalized,
        histogram,
    }
}

#[cfg(test)]
#[path = "quality_tests.rs"]
mod integration;

#[cfg(test)]
mod tests {
    use super::*;

    fn summary(min: f64, max: f64, bins: &[(usize, i64)]) -> Summary {
        Summary {
            analyzed: 120,
            nulls: 15,
            zeros: 5,
            extra_rows: 0,
            dimensions: Vec::new(),
            min: Some(min),
            max: Some(max),
            mean: Some((min + max) / 2.0),
            bins: bins
                .iter()
                .map(|(number, rows)| Bin {
                    number: *number,
                    rows: *rows,
                })
                .collect(),
        }
    }

    #[test]
    fn equal_norms_make_a_single_bar() {
        let flat = norms(&summary(0.999_999_9, 1.000_000_2, &[(1, 60), (20, 40)]));
        assert!(flat.normalized);
        assert_eq!(flat.histogram.len(), 1);
        assert_eq!(flat.histogram[0].rows, 100);

        let same = norms(&summary(7.0, 7.0, &[]));
        assert!(!same.normalized);
        assert_eq!(same.histogram.len(), 1);
    }

    #[test]
    fn the_bars_cover_the_whole_range_even_where_there_is_nothing() {
        let wide = norms(&summary(2.0, 12.0, &[(1, 30), (20, 70)]));
        assert!(!wide.normalized);
        assert_eq!(wide.histogram.len(), BINS);
        assert_eq!(wide.histogram[0].from, 2.0);
        assert_eq!(wide.histogram[0].to, 2.5);
        assert_eq!(wide.histogram[BINS - 1].to, 12.0);
        assert_eq!(wide.histogram.iter().map(|b| b.rows).sum::<i64>(), 100);
        assert_eq!(wide.histogram[5].rows, 0);
    }

    #[test]
    fn rounding_does_not_make_a_vector_stop_being_normalized() {
        assert!(norms(&summary(0.9995, 1.0005, &[])).normalized);
        assert!(!norms(&summary(0.998, 1.0, &[])).normalized);
        assert!(!norms(&summary(1.0, 1.002, &[])).normalized);
    }

    #[test]
    fn a_column_full_of_zeros_has_no_bars() {
        let empty = Summary {
            min: None,
            max: None,
            mean: None,
            ..summary(0.0, 0.0, &[])
        };
        let norms = norms(&empty);
        assert!(!norms.normalized && norms.histogram.is_empty());
    }
}
