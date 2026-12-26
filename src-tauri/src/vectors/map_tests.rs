use super::super::indexes::integration::{migrated, Scratch};
use super::super::testing::{connected, target, Fixture};
use super::*;
use crate::simple_db::CANCELLED;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

fn request(table: &str, column: &str, method: MapMethod) -> MapRequest {
    MapRequest {
        target: target(table, column),
        filters: Vec::new(),
        sample: 500,
        method,
        label: None,
        color: None,
    }
}

fn filter(column: &str, operator: &str, value: &str) -> Filter {
    Filter {
        column: column.to_string(),
        operator: operator.to_string(),
        value: value.to_string(),
    }
}

async fn map(test: &Fixture, request: &MapRequest) -> VectorMap {
    test.app.db.vector_map(request, None).await.unwrap()
}

async fn rows(test: &Fixture, query: &str) -> Vec<Vec<Value>> {
    let result = test.app.db.execute_query(query, None).await;
    result.unwrap().rows
}

/// Qué parte de los puntos tiene como vecino más cercano a uno de su mismo color.
fn same_color(points: &[MapPoint]) -> f64 {
    let hits = points.iter().enumerate().filter(|(i, point)| {
        let distance = |other: &MapPoint| (point.x - other.x).hypot(point.y - other.y);
        let nearest = points
            .iter()
            .enumerate()
            .filter(|(j, _)| j != i)
            .min_by(|(_, a), (_, b)| distance(a).total_cmp(&distance(b)));
        nearest.unwrap().1.color == point.color
    });
    hits.count() as f64 / points.len() as f64
}

fn keys(map: &VectorMap) -> Vec<&RowKey> {
    map.points.iter().map(|p| p.key.as_ref().unwrap()).collect()
}

fn assert_framed(map: &VectorMap) {
    let largest = map.points.iter().flat_map(|p| [p.x.abs(), p.y.abs()]);
    assert_eq!(largest.fold(0.0, f32::max), 1.0);
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn known_groups_stay_apart_and_the_map_repeats() {
    let test = connected("vectores").await;
    for (method, expected) in [(MapMethod::Groups, 0.95), (MapMethod::Linear, 0.5)] {
        let request = MapRequest {
            label: Some("titulo".to_string()),
            color: Some("categoria".to_string()),
            ..request("documentos", "embedding", method)
        };
        let first = map(&test, &request).await;
        assert_eq!((first.total, first.nulls), (20_000, 312));
        assert_eq!((first.dimensions, first.other_dimensions), (Some(384), 0));
        assert_eq!(first.points.len(), 500);
        assert_framed(&first);
        let purity = same_color(&first.points);
        assert!(purity > expected, "{method:?}: {purity}");
        match first.explained {
            Some([x, y]) => assert!(method == MapMethod::Linear && x >= y && x + y < 1.0),
            None => assert_eq!(method, MapMethod::Groups),
        }

        let second = map(&test, &request).await;
        assert_eq!(first.explained, second.explained);
        for (a, b) in first.points.iter().zip(&second.points) {
            assert_eq!((a.x, a.y, &a.key), (b.x, b.y, &b.key));
            assert_eq!((&a.label, &a.color), (&b.label, &b.color));
        }
    }
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn each_point_carries_the_data_of_its_own_row() {
    let test = connected("vectores").await;
    let request = MapRequest {
        filters: vec![filter("id", "<=", "5000")],
        label: Some("titulo".to_string()),
        color: Some("puntaje".to_string()),
        ..request("documentos", "embedding", MapMethod::Linear)
    };
    let map = map(&test, &request).await;
    let query = "SELECT id, titulo, puntaje FROM documentos WHERE id <= 5000";
    let real: HashMap<String, Vec<Value>> = rows(&test, query)
        .await
        .into_iter()
        .map(|row| (row[0].to_string(), row))
        .collect();
    for point in &map.points {
        let row = &real[&point.key.as_ref().unwrap()["id"].to_string()];
        assert_eq!(json!(point.label), row[1]);
        assert_eq!(point.color, row[2]);
    }
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn the_sample_takes_rows_from_the_whole_table() {
    let test = connected("vectores").await;
    let map = map(
        &test,
        &request("documentos", "embedding", MapMethod::Linear),
    )
    .await;
    let ids: HashSet<i64> = keys(&map)
        .iter()
        .map(|k| k["id"].as_i64().unwrap())
        .collect();
    assert_eq!(ids.len(), 500);
    let average = ids.iter().sum::<i64>() as f64 / 500.0;
    // Promedio real: 10.156. El desvío del promedio de 500 filas es de unos 254.
    assert!((9_100.0..11_200.0).contains(&average), "{average}");
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn filters_apply_to_the_counts_and_to_the_sample() {
    let test = connected("vectores").await;
    let request = MapRequest {
        filters: vec![
            filter("id", "<=", "400"),
            filter("categoria", "=", "ventas"),
        ],
        color: Some("categoria".to_string()),
        ..request("documentos", "embedding", MapMethod::Groups)
    };
    let map = map(&test, &request).await;
    // Uno de cada ocho: 50 filas, 39 de ellas entre las 312 sin vector.
    assert_eq!((map.total, map.nulls, map.points.len()), (50, 39, 11));
    assert!(map.points.iter().all(|p| p.color == "ventas"));
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn rows_with_another_dimension_are_counted_apart() {
    let test = connected("vectores").await;
    let request = MapRequest {
        sample: 5_000,
        ..request("mezclada", "embedding", MapMethod::Linear)
    };
    let map = map(&test, &request).await;
    assert_eq!((map.total, map.nulls), (1_000, 0));
    assert_eq!((map.points.len(), map.other_dimensions), (900, 100));
    assert_eq!(map.dimensions, Some(16));
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn draws_every_kind_of_table() {
    let vectores = connected("vectores").await;
    let aparte = connected("aparte").await;
    for (test, table, column, points, total, dimensions, key) in [
        (&vectores, "medias", "embedding", 200, 1_000, 64, vec!["id"]),
        (
            &vectores,
            "ralas",
            "embedding",
            200,
            1_000,
            1_000,
            vec!["id"],
        ),
        (
            &vectores,
            "grandes",
            "embedding",
            200,
            400,
            3_072,
            vec!["id"],
        ),
        (
            &vectores,
            "sin_clave",
            "embedding",
            200,
            500,
            16,
            vec!["tableoid", "ctid"],
        ),
        (
            &vectores,
            "Raro \"nombre\"",
            "Mi Vector",
            50,
            50,
            4,
            vec!["Id X", "otra parte"],
        ),
        (&aparte, "notas", "embedding", 200, 1_000, 16, vec!["id"]),
    ] {
        for method in [MapMethod::Groups, MapMethod::Linear] {
            let request = MapRequest {
                sample: 200,
                ..request(table, column, method)
            };
            let map = map(test, &request).await;
            assert_eq!((map.points.len(), map.total), (points, total), "{table}");
            assert_eq!((map.nulls, map.other_dimensions), (0, 0), "{table}");
            assert_eq!(map.dimensions, Some(dimensions), "{table}");
            assert_framed(&map);
            for found in keys(&map) {
                assert_eq!(found.keys().collect::<Vec<_>>(), key, "{table}");
            }
        }
    }
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn a_view_has_no_key_and_an_empty_table_no_points() {
    let test = connected("vectores").await;
    let request_view = MapRequest {
        label: Some("nombre".to_string()),
        ..request("puntos_vista", "v", MapMethod::Linear)
    };
    let view = map(&test, &request_view).await;
    assert_eq!((view.total, view.nulls, view.points.len()), (7, 1, 6));
    assert!(view
        .points
        .iter()
        .all(|p| p.key.is_none() && p.color.is_null()));
    let place = |map: &VectorMap, name: &str| {
        let point = map.points.iter().find(|p| p.label.as_deref() == Some(name));
        point.map(|p| (p.x, p.y)).unwrap()
    };
    // Los extremos del eje más largo son `x doble` y uno de los que no tienen nada en x.
    assert_eq!(place(&view, "x doble").0, 1.0);
    // La tabla de la que sale tiene que dar el mismo dibujo.
    let request_table = MapRequest {
        target: target("puntos", "v"),
        ..request_view.clone()
    };
    let table = map(&test, &request_table).await;
    for name in ["x", "y", "z", "casi x", "x doble", "cero"] {
        let (a, b) = (place(&view, name), place(&table, name));
        assert!((a.0 - b.0).abs() < 1e-3 && (a.1.abs() - b.1.abs()).abs() < 1e-3);
    }
    let explained = (view.explained.unwrap(), table.explained.unwrap());
    assert!((explained.0[0] - explained.1[0]).abs() < 1e-6);

    for method in [MapMethod::Groups, MapMethod::Linear] {
        let empty = map(&test, &request("vacia", "embedding", method)).await;
        assert_eq!((empty.total, empty.nulls, empty.points.len()), (0, 0, 0));
        assert!(empty.dimensions.is_none() && empty.explained.is_none());
    }
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn the_same_column_can_be_key_label_and_color() {
    let test = connected("vectores").await;
    let request = MapRequest {
        label: Some("id".to_string()),
        color: Some("id".to_string()),
        ..request("puntos", "v", MapMethod::Groups)
    };
    let map = map(&test, &request).await;
    assert_eq!(map.points.len(), 6);
    for point in &map.points {
        assert_eq!(point.key.as_ref().unwrap()["id"], point.color);
        assert_eq!(point.label, Some(point.color.to_string()));
    }
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn explains_what_cannot_be_drawn() {
    let test = connected("vectores").await;
    let error = async |request: MapRequest| {
        let result = test.app.db.vector_map(&request, None).await;
        result.map(|_| ()).unwrap_err()
    };
    let base = || request("puntos", "v", MapMethod::Linear);
    for wrong in [
        MapRequest {
            label: Some("nada".to_string()),
            ..base()
        },
        MapRequest {
            color: Some("nada".to_string()),
            ..base()
        },
    ] {
        let message = error(wrong).await;
        assert!(message.contains("nada"), "{message}");
        assert!(message.contains("Actualizá la estructura"), "{message}");
    }
    let message = error(request("binarias", "huella", MapMethod::Linear)).await;
    assert!(message.contains("bit"), "{message}");
}

/// Tablas propias, en un esquema que se borra al terminar.
async fn with_tables(schema: &str, tables: &str) -> Fixture {
    let test = connected("vectores").await;
    let setup = format!(
        "SET client_min_messages = error; DROP SCHEMA IF EXISTS {schema} CASCADE;
         CREATE SCHEMA {schema}; SET search_path = {schema}, public; {tables}; RESET ALL"
    );
    test.app.db.execute_query(&setup, None).await.unwrap();
    test
}

async fn drop_schema(test: &Fixture, schema: &str) {
    let query = format!("DROP SCHEMA {schema} CASCADE");
    test.app.db.execute_query(&query, None).await.unwrap();
}

fn own(schema: &str, table: &str, column: &str, method: MapMethod) -> MapRequest {
    let mut request = request(table, column, method);
    request.target.table.schema = schema.to_string();
    request
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn a_large_table_is_sampled_without_leaving_out_the_end() {
    let schema = "mapa_grande";
    let test = with_tables(
        schema,
        "CREATE TABLE t (id int PRIMARY KEY, v vector(3));
         INSERT INTO t SELECT n, CASE WHEN n % 4 > 0 THEN ARRAY[n % 7, n % 5, n % 3]::vector END
         FROM generate_series(1, 160000) n",
    )
    .await;
    let request = own(schema, "t", "v", MapMethod::Linear);
    let (first, second) = (map(&test, &request).await, map(&test, &request).await);
    drop_schema(&test, schema).await;
    assert_eq!((first.total, first.nulls), (160_000, 40_000));
    assert_eq!(first.points.len(), 500);
    assert_eq!(keys(&first), keys(&second));
    let late = keys(&first)
        .iter()
        .filter(|k| k["id"].as_i64().unwrap() > 120_000)
        .count();
    // La última cuarta parte de la tabla: 125 filas, con un desvío de 10.
    assert!((75..175).contains(&late), "{late}");
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn a_view_whose_rows_tie_is_sampled_evenly() {
    let schema = "mapa_vista";
    let test = with_tables(
        schema,
        "CREATE VIEW v AS SELECT categoria, embedding, embedding::halfvec(384) AS otra
             FROM documentos WHERE id <= 4000;
         CREATE VIEW sola AS SELECT v FROM puntos",
    )
    .await;
    let request = MapRequest {
        color: Some("categoria".to_string()),
        ..own(schema, "v", "embedding", MapMethod::Linear)
    };
    let (first, second) = (map(&test, &request).await, map(&test, &request).await);
    let alone = map(&test, &own(schema, "sola", "v", MapMethod::Linear)).await;
    drop_schema(&test, schema).await;
    assert_eq!(
        (first.total, first.nulls, first.points.len()),
        (4_000, 312, 500)
    );
    let mut groups: HashMap<&str, usize> = HashMap::new();
    for point in &first.points {
        *groups.entry(point.color.as_str().unwrap()).or_default() += 1;
    }
    assert_eq!(groups.len(), 8);
    assert!(
        groups.values().all(|rows| (35..95).contains(rows)),
        "{groups:?}"
    );
    let places = |map: &VectorMap| map.points.iter().map(|p| (p.x, p.y)).collect::<Vec<_>>();
    assert_eq!(places(&first), places(&second));
    assert_eq!((alone.total, alone.points.len()), (7, 6));
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn values_arrive_as_the_grid_shows_them() {
    let schema = "mapa_valores";
    let test = with_tables(
        schema,
        "CREATE TABLE t (id bigint PRIMARY KEY, si bool, texto text, nada text, n numeric, v vector(2));
         INSERT INTO t VALUES (9007199254740993, true, repeat('ñ', 300), NULL, 1.50, '[1,2]'),
                              (2, false, '', 'x', NULL, '[2,1]'),
                              (3, NULL, repeat('ñ', 200), 'x', 0, '[2,2]')",
    )
    .await;
    let mut found = Vec::new();
    for color in ["si", "texto", "nada", "n"] {
        let request = MapRequest {
            label: Some("texto".to_string()),
            color: Some(color.to_string()),
            ..own(schema, "t", "v", MapMethod::Linear)
        };
        let points = map(&test, &request).await.points;
        let grid = rows(&test, &format!("SELECT id, {color} FROM {schema}.t")).await;
        found.push((points, grid));
    }
    drop_schema(&test, schema).await;
    for (points, grid) in found {
        assert_eq!(points.len(), 3);
        for point in points {
            let id = &point.key.as_ref().unwrap()["id"];
            let row = grid.iter().find(|row| row[0] == *id).unwrap();
            assert_eq!(point.color, row[1]);
            // Solo se marca como recortado el que tiene más de 200 letras.
            let label = match id.as_i64() {
                Some(2) => String::new(),
                Some(3) => "ñ".repeat(200),
                _ => "ñ".repeat(200) + "…",
            };
            assert_eq!(point.label, Some(label));
        }
    }
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn stops_halfway_through_the_calculation() {
    let test = connected("vectores").await;
    let request = MapRequest {
        sample: 5_000,
        ..request("documentos", "embedding", MapMethod::Groups)
    };
    let db = &test.app.db;
    let (result, waited) = tokio::join!(db.vector_map(&request, Some("mapa")), async {
        // Para entonces ya leyó las filas y está calculando, que lleva varios segundos.
        tokio::time::sleep(Duration::from_millis(1_200)).await;
        let start = Instant::now();
        db.cancel_query("mapa").await.unwrap();
        start.elapsed()
    });
    let error = result.map(|_| ()).unwrap_err();
    assert!(error.starts_with(CANCELLED), "{error}");
    assert!(waited < Duration::from_secs(1), "{waited:?}");
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn draws_the_most_common_dimension_of_the_rows_it_was_asked_for() {
    let scratch = Scratch::new("vectores").await;
    migrated(&scratch).await;
    let mut request = own(&scratch.schema, "migrada", "v", MapMethod::Linear);
    let all = map(&scratch.test, &request).await;
    request.filters = vec![filter("id", "<=", "2000")];
    let old = map(&scratch.test, &request).await;
    scratch.finish().await;
    assert_eq!(all.dimensions, Some(4));
    // Son una de cada seis.
    assert!((50..120).contains(&all.other_dimensions), "{all:?}");
    assert_eq!(all.points.len() + all.other_dimensions, 500);
    assert_eq!(old.dimensions, Some(3));
    assert!(old.points.len() > old.other_dimensions);
}

#[tokio::test]
#[ignore = "necesita TEST_VECTOR_URL"]
async fn identical_rows_of_a_view_do_not_go_together() {
    let schema = "mapa_copias";
    let test = with_tables(
        schema,
        "CREATE TABLE t (cat text, v vector(3));
         INSERT INTO t SELECT 'copia ' || n % 10, ARRAY[1, 2, n % 10]::vector FROM generate_series(1, 2000) n;
         INSERT INTO t SELECT 'c' || n, ARRAY[n, n % 7, n % 5]::vector FROM generate_series(1, 2000) n;
         CREATE VIEW repetida AS SELECT * FROM t",
    )
    .await;
    let request = MapRequest {
        label: Some("cat".to_string()),
        ..own(schema, "repetida", "v", MapMethod::Linear)
    };
    let (first, second) = (map(&test, &request).await, map(&test, &request).await);
    drop_schema(&test, schema).await;
    let copies = |map: &VectorMap| {
        let count = |n: i32| {
            let labels = map.points.iter().map(|p| p.label.as_deref().unwrap());
            labels
                .filter(|label| *label == format!("copia {n}"))
                .count()
        };
        (0..10).map(count).collect::<Vec<_>>()
    };
    assert_eq!(first.points.len(), 500);
    // De cada grupo de 200 copias entran unas 25, con un desvío de 5.
    let found = copies(&first);
    assert!(found.iter().all(|n| (5..50).contains(n)), "{found:?}");
    assert_eq!(found, copies(&second));
}
