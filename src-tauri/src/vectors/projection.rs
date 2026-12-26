//! De muchas dimensiones a dos. No toca la base: recibe los vectores de la muestra y
//! devuelve dónde se dibuja cada uno. Los mismos vectores dan siempre el mismo mapa.

use super::MapMethod;
use bhtsne::{tSNE, Neighbor};
use rayon::prelude::*;
use std::sync::atomic::{AtomicBool, Ordering};

/// Un valor distinto de cero de un vector ralo.
pub struct Entry {
    column: u32,
    row: u32,
    value: f32,
}

/// Los vectores de la muestra.
pub enum Vectors {
    /// Uno detrás del otro.
    Dense { dimensions: usize, values: Vec<f32> },
    /// 5.000 vectores de un millón de dimensiones ocuparían 20 GB con los ceros incluidos.
    Sparse { rows: usize, entries: Vec<Entry> },
}

pub struct Projection {
    pub points: Vec<[f32; 2]>,
    /// Parte de la variación que muestra cada eje. Solo con PCA, y si hay alguna variación.
    pub explained: Option<[f64; 2]>,
}

/// Con PCA, cuánto puede cambiar la variación encontrada entre dos vueltas para darla por
/// buena. Para agrupar alcanza con mucho menos: t-SNE usa todos esos ejes juntos.
const LINEAR_TOLERANCE: f64 = 1e-6;
const GROUPS_TOLERANCE: f64 = 1e-3;
const MAX_ROUNDS: usize = 60;
/// Ejes de más con los que se busca: los que se piden aparecen en muchas menos vueltas.
const EXTRA_AXES: usize = 8;
/// Dimensiones que recibe t-SNE. Más no separan mejor los grupos y cuestan tiempo.
const REDUCED: usize = 50;
/// Con menos filas, t-SNE no tiene vecinos que comparar y se dibujan los ejes del PCA.
const MIN_FOR_GROUPS: usize = 10;
/// Cuántas filas cercanas pesan en la posición de cada una.
const PERPLEXITY: usize = 30;
/// Primero t-SNE exagera la atracción y se arman los grupos.
const GATHER: Stage = Stage {
    epochs: 250,
    exaggeration: 12.0,
    momentum: 0.5,
};
/// Después cada grupo se abre y se ve qué hay adentro. Con más vueltas salen igual de
/// separados.
const SPREAD: Stage = Stage {
    epochs: 500,
    exaggeration: 1.0,
    momentum: 0.8,
};
/// Cuánto se mueve cada punto antes de la segunda etapa, en partes del ancho del dibujo.
const NUDGE: f32 = 1e-3;

/// Arma el mapa. Si `stop` pasa a verdadero, corta la cuenta desenrollando la pila: hay
/// que llamarla en un hilo propio y no esperar su resultado.
pub fn project(mut vectors: Vectors, method: MapMethod, stop: &AtomicBool) -> Projection {
    let (mut points, explained) = match method {
        MapMethod::Groups => (groups(vectors, stop), None),
        MapMethod::Linear => {
            let axes = principal_axes(&mut vectors, 2, LINEAR_TOLERANCE, stop);
            let explained = [0, 1].map(|axis| axes.explained.get(axis).copied().unwrap_or(0.0));
            (axes.plane(), (axes.width > 0).then_some(explained))
        }
    };
    frame(&mut points);
    Projection { points, explained }
}

fn checkpoint(stop: &AtomicBool) {
    if stop.load(Ordering::Relaxed) {
        // A diferencia de `panic!`, no escribe nada en la consola.
        std::panic::resume_unwind(Box::new("mapa cancelado"));
    }
}

/// Centra el dibujo y lo escala para que el eje más largo vaya de -1 a 1.
fn frame(points: &mut [[f32; 2]]) {
    assert!(
        points.iter().flatten().all(|v| v.is_finite()),
        "el mapa tiene posiciones que no son números"
    );
    let range = |axis: usize| {
        let values = points.iter().map(|p| f64::from(p[axis]));
        let low = values.clone().fold(f64::INFINITY, f64::min);
        let high = values.fold(f64::NEG_INFINITY, f64::max);
        ((low + high) / 2.0, (high - low) / 2.0)
    };
    let (x, y) = (range(0), range(1));
    let longest = x.1.max(y.1);
    for point in points {
        *point = if longest > 0.0 {
            [(point[0], x.0), (point[1], y.0)]
                .map(|(value, middle)| ((f64::from(value) - middle) / longest) as f32)
        } else {
            [0.0, 0.0]
        };
    }
}

// ----- Vectores -----

impl Vectors {
    pub fn dense(dimensions: usize) -> Self {
        Self::Dense {
            dimensions,
            values: Vec::new(),
        }
    }

    pub fn sparse() -> Self {
        Self::Sparse {
            rows: 0,
            entries: Vec::new(),
        }
    }

    /// Agrega un vector: cada valor con su posición. Los densos los traen todos y en orden.
    pub fn push(&mut self, vector: impl Iterator<Item = (u32, f32)>) {
        // pgvector no guarda infinitos ni NaN, pero uno solo arruinaría el mapa entero.
        let finite = |value: f32| if value.is_finite() { value } else { 0.0 };
        match self {
            Self::Dense { values, .. } => values.extend(vector.map(|(_, value)| finite(value))),
            Self::Sparse { rows, entries } => {
                let row = *rows as u32;
                entries.extend(vector.map(|(column, value)| Entry {
                    column,
                    row,
                    value: finite(value),
                }));
                *rows += 1;
            }
        }
    }

    fn rows(&self) -> usize {
        match self {
            Self::Dense { dimensions, values } => values.len() / dimensions,
            Self::Sparse { rows, .. } => *rows,
        }
    }

    /// Lleva cada vector a largo 1. Los que están en cero quedan como están.
    fn normalize(&mut self) {
        // En f64, porque el cuadrado de un valor grande no entra en f32.
        let square = |value: f32| f64::from(value) * f64::from(value);
        let shrink = |value: &mut f32, squares: f64| {
            if squares > 0.0 {
                *value = (f64::from(*value) / squares.sqrt()) as f32;
            }
        };
        match self {
            Self::Dense { dimensions, values } => {
                values.par_chunks_exact_mut(*dimensions).for_each(|row| {
                    let squares = row.iter().map(|v| square(*v)).sum();
                    row.iter_mut().for_each(|v| shrink(v, squares));
                });
            }
            Self::Sparse { rows, entries } => {
                let mut squares = vec![0.0; *rows];
                for entry in entries.iter() {
                    squares[entry.row as usize] += square(entry.value);
                }
                for entry in entries {
                    shrink(&mut entry.value, squares[entry.row as usize]);
                }
            }
        }
    }

    /// Divide todo por el valor más grande, así los cuadrados no desbordan ni se pierden.
    /// El mapa es el mismo.
    fn rescale(&mut self) {
        fn largest(values: impl Iterator<Item = f32>) -> f32 {
            values.fold(0.0, |max, value| max.max(value.abs()))
        }
        match self {
            Self::Dense { values, .. } => {
                let largest = largest(values.iter().copied());
                if largest > 0.0 {
                    values.iter_mut().for_each(|v| *v /= largest);
                }
            }
            Self::Sparse { entries, .. } => {
                let largest = largest(entries.iter().map(|e| e.value));
                if largest > 0.0 {
                    entries.iter_mut().for_each(|e| e.value /= largest);
                }
            }
        }
    }

    /// Le resta a cada columna su promedio y devuelve la variación total, que es cero si
    /// todos los vectores son iguales. A los ralos no se lo resta, porque dejarían de
    /// serlo: lo compensa `Table::multiply`.
    fn center(&mut self) -> f64 {
        let rows = self.rows() as f64;
        let (mut energy, mut variation) = (0.0, 0.0);
        match self {
            Self::Dense { dimensions, values } => {
                let mut means = vec![0.0; *dimensions];
                for row in values.chunks_exact(*dimensions) {
                    for (mean, value) in means.iter_mut().zip(row) {
                        *mean += f64::from(*value);
                        energy += f64::from(*value) * f64::from(*value);
                    }
                }
                means.iter_mut().for_each(|mean| *mean /= rows);
                for row in values.chunks_exact_mut(*dimensions) {
                    for (value, mean) in row.iter_mut().zip(&means) {
                        let centered = f64::from(*value) - mean;
                        variation += centered * centered;
                        *value = centered as f32;
                    }
                }
            }
            Self::Sparse { entries, .. } => {
                entries.sort_unstable_by_key(|e| (e.column, e.row));
                for column in entries.chunk_by(|a, b| a.column == b.column) {
                    let (sum, squares) = column.iter().fold((0.0, 0.0), |(sum, squares), e| {
                        let value = f64::from(e.value);
                        (sum + value, squares + value * value)
                    });
                    energy += squares;
                    variation += squares - sum * sum / rows;
                }
            }
        }
        // Lo que está por debajo es redondeo, y agrandarlo dibujaría grupos que no existen.
        if variation > 1e-12 * energy {
            variation
        } else {
            0.0
        }
    }

    /// Para usar después de `center`, que deja ordenados los valores de los ralos.
    fn table(&self) -> Table<'_> {
        Table {
            rows: self.rows(),
            columns: match self {
                Self::Dense { dimensions, values } => Columns::Dense {
                    count: *dimensions,
                    values,
                },
                Self::Sparse { entries, .. } => {
                    Columns::Sparse(entries.chunk_by(|a, b| a.column == b.column).collect())
                }
            },
        }
    }
}

// ----- PCA -----

/// Los ejes en los que más varían los vectores.
struct Axes {
    rows: usize,
    width: usize,
    /// Posición de cada vector en cada eje, por filas.
    scores: Vec<f32>,
    explained: Vec<f64>,
}

impl Axes {
    /// Los dos primeros. Si hay menos, el que falta queda en cero.
    fn plane(&self) -> Vec<[f32; 2]> {
        if self.width == 0 {
            return vec![[0.0, 0.0]; self.rows];
        }
        self.scores
            .chunks_exact(self.width)
            .map(|row| [row[0], row.get(1).copied().unwrap_or(0.0)])
            .collect()
    }
}

/// PCA por iteración de subespacio, sin armar la matriz de covarianza: con 3072
/// dimensiones serían 9 millones de valores, y con vectores ralos no entraría.
///
/// Busca los ejes del lado de las filas, que son 5.000 como mucho: multiplicar una y otra
/// vez por `X·Xᵀ` lleva cualquier punto de partida hacia los de mayor variación.
fn principal_axes(vectors: &mut Vectors, axes: usize, tolerance: f64, stop: &AtomicBool) -> Axes {
    let rows = vectors.rows();
    vectors.rescale();
    let variation = vectors.center();
    if variation == 0.0 {
        return Axes {
            rows,
            width: 0,
            scores: Vec::new(),
            explained: Vec::new(),
        };
    }
    let table = vectors.table();
    let width = (axes + EXTRA_AXES).min(rows).min(table.columns.count());
    let mut start = noise(rows * width);
    remove_mean(&mut start, width);
    let mut basis = Basis::of(&start, width);
    let mut captured = 0.0;
    for _ in 0..MAX_ROUNDS {
        checkpoint(stop);
        basis = Basis::of(&table.multiply(&basis), basis.width);
        let now: f64 = basis.strengths.iter().take(axes).sum();
        let settled = (now - captured).abs() <= tolerance * now;
        captured = now;
        if settled {
            break;
        }
    }
    let width = axes.min(basis.width);
    let factors: Vec<f32> = (0..width)
        .map(|axis| {
            // Un eje vale igual para un lado que para el otro. Se elige que el componente
            // que más pesa sea positivo, para que el mapa no aparezca espejado.
            let sign = table.heaviest(&basis, axis).signum();
            sign * basis.strengths[axis].sqrt() as f32
        })
        .collect();
    Axes {
        rows,
        width,
        scores: basis
            .values
            .chunks_exact(basis.width)
            .flat_map(|row| {
                row.iter()
                    .zip(&factors)
                    .map(|(value, factor)| value * factor)
            })
            .collect(),
        explained: basis.strengths[..width]
            .iter()
            .map(|strength| (strength / variation).min(1.0))
            .collect(),
    }
}

/// Los vectores ya centrados, para recorrerlos por columnas.
struct Table<'a> {
    rows: usize,
    columns: Columns<'a>,
}

enum Columns<'a> {
    Dense {
        count: usize,
        values: &'a [f32],
    },
    /// Solo las columnas que usa algún vector de la muestra.
    Sparse(Vec<&'a [Entry]>),
}

impl Columns<'_> {
    fn count(&self) -> usize {
        match self {
            Self::Dense { count, .. } => *count,
            Self::Sparse(columns) => columns.len(),
        }
    }
}

/// En cuántas partes se reparte la cuenta. Es fijo, y no la cantidad de núcleos, porque
/// sumar en otro orden cambia el redondeo.
const PARTS: usize = 32;
/// Columnas que se procesan juntas, para que entren en la caché del procesador.
const BLOCK: usize = 64;

impl Table<'_> {
    /// `X·Xᵀ·basis`.
    fn multiply(&self, basis: &Basis) -> Vec<f32> {
        let count = self.columns.count();
        let split = PARTS.min(count);
        let parts: Vec<Vec<f32>> = (0..split)
            .into_par_iter()
            .map(|part| self.multiply_part(basis, part * count / split..(part + 1) * count / split))
            .collect();
        let mut product = vec![0.0; basis.values.len()];
        product
            .par_chunks_mut(basis.width * BLOCK)
            .enumerate()
            .for_each(|(chunk, target)| {
                let from = chunk * basis.width * BLOCK;
                for part in &parts {
                    add_scaled(target, &part[from..from + target.len()], 1.0);
                }
            });
        remove_mean(&mut product, basis.width);
        product
    }

    fn multiply_part(&self, basis: &Basis, columns: std::ops::Range<usize>) -> Vec<f32> {
        let width = basis.width;
        let mut product = vec![0.0; self.rows * width];
        match &self.columns {
            Columns::Dense { count, values } => {
                for from in columns.clone().step_by(BLOCK) {
                    let block = from..columns.end.min(from + BLOCK);
                    let mut weights = vec![0.0; block.len() * width];
                    let rows = || values.chunks_exact(*count).map(|row| &row[block.clone()]);
                    for (row, source) in rows().zip(basis.values.chunks_exact(width)) {
                        for (value, target) in row.iter().zip(weights.chunks_exact_mut(width)) {
                            add_scaled(target, source, *value);
                        }
                    }
                    for (row, target) in rows().zip(product.chunks_exact_mut(width)) {
                        for (value, source) in row.iter().zip(weights.chunks_exact(width)) {
                            add_scaled(target, source, *value);
                        }
                    }
                }
            }
            Columns::Sparse(all) => {
                let place = |entry: &Entry| {
                    let from = entry.row as usize * width;
                    from..from + width
                };
                let mut weights = vec![0.0; width];
                for column in &all[columns] {
                    weights.fill(0.0);
                    for entry in *column {
                        add_scaled(&mut weights, &basis.values[place(entry)], entry.value);
                    }
                    for entry in *column {
                        add_scaled(&mut product[place(entry)], &weights, entry.value);
                    }
                }
            }
        }
        product
    }

    /// De lo que aporta cada columna a ese eje, lo que más pesa, con su signo.
    fn heaviest(&self, basis: &Basis, axis: usize) -> f32 {
        let position = |row: usize| basis.values[row * basis.width + axis];
        let heavier = |a: f32, b: f32| if b.abs() > a.abs() { b } else { a };
        match &self.columns {
            Columns::Dense { count, values } => {
                let mut weights = vec![0.0; *count];
                for (row, vector) in values.chunks_exact(*count).enumerate() {
                    add_scaled(&mut weights, vector, position(row));
                }
                weights.into_iter().fold(0.0, heavier)
            }
            Columns::Sparse(columns) => columns
                .iter()
                .map(|column| {
                    column
                        .iter()
                        .map(|e| e.value * position(e.row as usize))
                        .sum()
                })
                .fold(0.0, heavier),
        }
    }
}

fn add_scaled(target: &mut [f32], source: &[f32], factor: f32) {
    for (value, other) in target.iter_mut().zip(source) {
        *value += factor * other;
    }
}

/// Le resta a cada columna su promedio.
fn remove_mean(values: &mut [f32], width: usize) {
    let mut means = vec![0.0_f64; width];
    for row in values.chunks_exact(width) {
        for (mean, value) in means.iter_mut().zip(row) {
            *mean += f64::from(*value);
        }
    }
    let rows = (values.len() / width) as f64;
    for row in values.chunks_exact_mut(width) {
        for (value, mean) in row.iter_mut().zip(&means) {
            *value = (f64::from(*value) - mean / rows) as f32;
        }
    }
}

/// Números entre -0,5 y 0,5 que son siempre los mismos.
fn noise(count: usize) -> Vec<f32> {
    let mut state = 0x9E37_79B9_7F4A_7C15_u64;
    (0..count)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 40) as f32 / (1_u32 << 24) as f32 - 0.5
        })
        .collect()
}

/// Columnas perpendiculares de largo 1, de la más a la menos fuerte.
struct Basis {
    width: usize,
    values: Vec<f32>,
    /// Cuánto medía cada columna. Tras multiplicar por `X·Xᵀ`, es la variación del eje.
    strengths: Vec<f64>,
}

impl Basis {
    /// Las direcciones principales de unas columnas cualesquiera. Descarta las que son
    /// combinación de otras, así que puede devolver menos.
    fn of(columns: &[f32], width: usize) -> Self {
        // Los productos entre columnas, sumados por tandas fijas y siempre en orden.
        let partial: Vec<Vec<f64>> = columns
            .par_chunks(width * 256)
            .map(|rows| {
                let mut products = vec![0.0; width * width];
                for row in rows.chunks_exact(width) {
                    for (i, value) in row.iter().enumerate() {
                        let target = &mut products[i * width..=i * width + i];
                        for (product, other) in target.iter_mut().zip(row) {
                            *product += f64::from(*value) * f64::from(*other);
                        }
                    }
                }
                products
            })
            .collect();
        let mut products = vec![0.0; width * width];
        for part in partial {
            products.iter_mut().zip(part).for_each(|(a, b)| *a += b);
        }
        for i in 0..width {
            for j in 0..i {
                products[j * width + i] = products[i * width + j];
            }
        }

        let mut found = eigen(products, width);
        let strongest = found.first().map_or(0.0, |(value, _)| *value);
        // Más chicas que eso son el redondeo de f32.
        found.retain(|(value, _)| *value > strongest * 1e-12);
        let directions: Vec<Vec<f32>> = found
            .iter()
            .map(|(value, direction)| {
                let length = value.sqrt();
                direction.iter().map(|v| (v / length) as f32).collect()
            })
            .collect();
        Self {
            width: found.len(),
            values: columns
                .par_chunks_exact(width)
                .flat_map_iter(|row| {
                    directions
                        .iter()
                        .map(|direction| row.iter().zip(direction).map(|(a, b)| a * b).sum::<f32>())
                })
                .collect(),
            strengths: found.iter().map(|(value, _)| value.sqrt()).collect(),
        }
    }
}

/// Autovalores y autovectores de una matriz simétrica, de mayor a menor, por rotaciones de
/// Jacobi.
fn eigen(mut matrix: Vec<f64>, size: usize) -> Vec<(f64, Vec<f64>)> {
    fn rotate(a: &mut f64, b: &mut f64, cos: f64, sin: f64) {
        (*a, *b) = (cos * *a - sin * *b, sin * *a + cos * *b);
    }
    let mut vectors: Vec<Vec<f64>> = (0..size)
        .map(|i| (0..size).map(|j| f64::from(i == j)).collect())
        .collect();
    let total: f64 = matrix.iter().map(|v| v * v).sum();
    for _ in 0..30 {
        let outside: f64 = (0..size)
            .flat_map(|i| (0..i).map(move |j| (i, j)))
            .map(|(i, j)| matrix[i * size + j].powi(2))
            .sum();
        if outside <= total * 1e-28 {
            break;
        }
        for p in 0..size {
            for q in p + 1..size {
                let shared = matrix[p * size + q];
                if shared == 0.0 {
                    continue;
                }
                let theta = (matrix[q * size + q] - matrix[p * size + p]) / (2.0 * shared);
                let tangent = theta.signum() / (theta.abs() + (theta * theta + 1.0).sqrt());
                let cos = (tangent * tangent + 1.0).sqrt().recip();
                let sin = tangent * cos;
                for row in matrix.chunks_exact_mut(size) {
                    let (left, right) = row.split_at_mut(q);
                    rotate(&mut left[p], &mut right[0], cos, sin);
                }
                let (above, below) = matrix.split_at_mut(q * size);
                for (a, b) in above[p * size..][..size].iter_mut().zip(below) {
                    rotate(a, b, cos, sin);
                }
                let (above, below) = vectors.split_at_mut(q);
                for (a, b) in above[p].iter_mut().zip(&mut below[0]) {
                    rotate(a, b, cos, sin);
                }
            }
        }
    }
    let mut found: Vec<(f64, Vec<f64>)> = vectors
        .into_iter()
        .enumerate()
        .map(|(i, vector)| (matrix[i * size + i], vector))
        .collect();
    found.sort_by(|a, b| b.0.total_cmp(&a.0));
    found
}

// ----- t-SNE -----

fn groups(mut vectors: Vectors, stop: &AtomicBool) -> Vec<[f32; 2]> {
    // Los embeddings se comparan por coseno, que mira la dirección y no el largo. Con todos
    // de largo 1, la distancia que usa t-SNE los ordena igual que el coseno. Sin esto, dos
    // textos del mismo tema quedarían lejos solo porque uno es más largo.
    vectors.normalize();
    let axes = principal_axes(&mut vectors, REDUCED, GROUPS_TOLERANCE, stop);
    drop(vectors);
    let plane = axes.plane();
    if axes.rows < MIN_FOR_GROUPS || axes.width == 0 {
        return plane;
    }
    // bhtsne entra en pánico si se le piden más vecinos que filas hay.
    let perplexity = PERPLEXITY.min((axes.rows - 1) / 3);
    let neighbors = nearest(&axes, 3 * perplexity, stop);

    // Parte de los ejes del PCA y no del azar, así las corridas dan lo mismo. Muy juntos,
    // como recomienda el método, para que las filas puedan acomodarse.
    let squares: f32 = plane.iter().map(|p| p[0] * p[0]).sum();
    let spread = (squares / axes.rows as f32).sqrt();
    let start: Vec<f32> = plane.iter().flatten().map(|v| v / spread * 1e-4).collect();
    let positions = rayon::ThreadPoolBuilder::new()
        .num_threads(1)
        .build()
        .expect("no se pudo crear el hilo de t-SNE")
        // Con varios hilos las sumas cambian de orden, y el mapa, de una vez a otra.
        .install(|| {
            let mut positions = arrange(start, GATHER, perplexity, &neighbors, stop);
            nudge(&mut positions);
            arrange(positions, SPREAD, perplexity, &neighbors, stop)
        });
    positions.chunks_exact(2).map(|p| [p[0], p[1]]).collect()
}

struct Stage {
    epochs: usize,
    exaggeration: f32,
    /// Cuánto arrastra cada vuelta de la anterior.
    momentum: f32,
}

fn arrange(
    start: Vec<f32>,
    stage: Stage,
    perplexity: usize,
    neighbors: &[Vec<Neighbor<f32>>],
    stop: &AtomicBool,
) -> Vec<f32> {
    // Con los vecinos ya calculados, no mira los datos: solo cuenta cuántos hay.
    let samples = vec![(); neighbors.len()];
    let mut tsne = tSNE::<f32, ()>::new(&samples);
    tsne.perplexity(perplexity as f32)
        .learning_rate((samples.len() as f32 / 48.0).max(50.0))
        .epochs(stage.epochs)
        .early_exaggeration(stage.exaggeration)
        .stop_lying_epoch(stage.epochs)
        .momentum(stage.momentum)
        .momentum_switch_epoch(stage.epochs)
        .initial_embedding(start)
        .epoch_callback(|_, _| checkpoint(stop))
        .barnes_hut_with_neighbors(0.5, neighbors);
    tsne.embedding()
}

/// Despega los puntos que quedaron en el mismo lugar. Al exagerar la atracción, un grupo
/// bien separado se cierra hasta que sus filas tienen la misma posición exacta, y como ahí
/// ya no se repelen, se dibujaría como un solo punto.
fn nudge(positions: &mut [f32]) {
    let widest = positions.iter().fold(0.0_f32, |max, v| max.max(v.abs()));
    let noise = noise(positions.len());
    for (position, noise) in positions.iter_mut().zip(noise) {
        *position += noise * widest * NUDGE;
    }
}

/// Las filas más cercanas a cada una, comparando todas. A igual distancia va primero la de
/// menor posición: un orden cualquiera cambiaría el mapa de una vez a otra.
fn nearest(axes: &Axes, count: usize, stop: &AtomicBool) -> Vec<Vec<Neighbor<f32>>> {
    let row = |i: usize| &axes.scores[i * axes.width..][..axes.width];
    let order = |a: &(f32, usize), b: &(f32, usize)| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1));
    (0..axes.rows)
        .into_par_iter()
        .map(|i| {
            checkpoint(stop);
            let mut all: Vec<(f32, usize)> = (0..axes.rows)
                .filter(|&j| j != i)
                .map(|j| {
                    let squares = row(i).iter().zip(row(j)).map(|(a, b)| (a - b) * (a - b));
                    (squares.sum(), j)
                })
                .collect();
            all.select_nth_unstable_by(count - 1, order);
            all.truncate(count);
            all.sort_unstable_by(order);
            all.into_iter()
                .map(|(squares, index)| Neighbor {
                    index,
                    distance: squares.sqrt(),
                })
                .collect()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::panic::{catch_unwind, AssertUnwindSafe};

    fn dense(rows: &[&[f32]]) -> Vectors {
        let mut vectors = Vectors::dense(rows[0].len());
        for row in rows {
            vectors.push((0..).zip(row.iter().copied()));
        }
        vectors
    }

    fn sparse(rows: &[&[f32]]) -> Vectors {
        let mut vectors = Vectors::sparse();
        for row in rows {
            vectors.push((0..).zip(row.iter().copied()).filter(|(_, v)| *v != 0.0));
        }
        vectors
    }

    fn run(vectors: Vectors, method: MapMethod) -> Projection {
        project(vectors, method, &AtomicBool::new(false))
    }

    fn assert_close(found: &[[f32; 2]], expected: &[[f32; 2]]) {
        assert_eq!(found.len(), expected.len());
        for (a, b) in found.iter().zip(expected) {
            let close = (a[0] - b[0]).abs() < 1e-4 && (a[1] - b[1]).abs() < 1e-4;
            assert!(close, "{found:?} no es {expected:?}");
        }
    }

    /// Filas alrededor de ocho centros; la fila `i` es del grupo `i % 8`.
    fn clusters(rows: usize, dimensions: usize) -> Vec<Vec<f32>> {
        let noise = noise((rows + 8) * dimensions);
        let (centers, around) = noise.split_at(8 * dimensions);
        (0..rows)
            .map(|i| {
                let center = &centers[i % 8 * dimensions..][..dimensions];
                let around = &around[i * dimensions..][..dimensions];
                center
                    .iter()
                    .zip(around)
                    .map(|(c, a)| c + a * 0.5)
                    .collect()
            })
            .collect()
    }

    fn as_rows(rows: &[Vec<f32>]) -> Vec<&[f32]> {
        rows.iter().map(Vec::as_slice).collect()
    }

    #[test]
    fn pca_matches_a_case_worked_out_by_hand() {
        // Una cruz de 6 por 2 corrida del origen: la variación es 18 en x y 2 en y.
        let cross: &[&[f32]] = &[&[13.0, 5.0], &[7.0, 5.0], &[10.0, 6.0], &[10.0, 4.0]];
        let expected = [[1.0, 0.0], [-1.0, 0.0], [0.0, 1.0 / 3.0], [0.0, -1.0 / 3.0]];
        for vectors in [dense(cross), sparse(cross)] {
            let map = run(vectors, MapMethod::Linear);
            assert_close(&map.points, &expected);
            let [x, y] = map.explained.unwrap();
            assert!((x - 0.9).abs() < 1e-5 && (y - 0.1).abs() < 1e-5, "{x} {y}");
        }
    }

    #[test]
    fn pca_finds_axes_that_are_not_those_of_the_data() {
        // Sobre la diagonal (1, 1, 1), con un desvío chico en (1, -1, 0).
        let rows: Vec<Vec<f32>> = [(-2.0, 0.5), (-1.0, -0.5), (1.0, -0.5), (2.0, 0.5)]
            .iter()
            .map(|(along, across)| vec![along + across, along - across, *along])
            .collect();
        let map = run(dense(&as_rows(&rows)), MapMethod::Linear);
        // A lo largo mide 2·√3 y de costado 0,5·√2.
        let side = 0.5 * 2.0_f32.sqrt() / (2.0 * 3.0_f32.sqrt());
        let xs: Vec<f32> = map.points.iter().map(|p| p[0]).collect();
        assert!(xs
            .iter()
            .zip([-1.0, -0.5, 0.5, 1.0])
            .all(|(a, b)| (a - b).abs() < 1e-4));
        assert!(map.points.iter().all(|p| (p[1].abs() - side).abs() < 1e-4));
        let [x, y] = map.explained.unwrap();
        assert!((x - 30.0 / 32.0).abs() < 1e-5 && (x + y - 1.0).abs() < 1e-5);
    }

    #[test]
    fn sparse_vectors_give_the_same_map_as_dense_ones() {
        let mut rows = clusters(200, 40);
        for (i, row) in rows.iter_mut().enumerate() {
            for (j, value) in row.iter_mut().enumerate() {
                if (i + j) % 3 != 0 {
                    *value = 0.0;
                }
            }
        }
        let rows = as_rows(&rows);
        let [a, b] = [dense(&rows), sparse(&rows)].map(|v| run(v, MapMethod::Linear));
        let distance = |a: &[f32; 2], b: &[f32; 2]| (a[0] - b[0]).hypot(a[1] - b[1]);
        let apart = a.points.iter().zip(&b.points).map(|(a, b)| distance(a, b));
        assert!(apart.fold(0.0, f32::max) < 1e-2);
        assert!((a.explained.unwrap()[0] - b.explained.unwrap()[0]).abs() < 1e-5);
    }

    #[test]
    fn huge_sparse_dimensions_do_not_take_huge_memory() {
        let mut vectors = Vectors::sparse();
        for row in 0..600_u32 {
            // Cada mitad usa sus propias posiciones, entre mil millones posibles.
            let base = 1 + row % 2 * 500_000_000;
            vectors.push((0..20).map(|i| (base + i * 1_000 + row % 7, 1.0)));
        }
        let map = run(vectors, MapMethod::Groups);
        assert_eq!(map.points.len(), 600);
        assert!(same_group(&map.points, |i| i % 2) > 0.99);
    }

    /// Qué parte de los puntos tiene como vecino más cercano a uno de su mismo grupo.
    fn same_group(points: &[[f32; 2]], group: impl Fn(usize) -> usize) -> f64 {
        let hits = (0..points.len()).filter(|&i| {
            let distance = |j: usize| {
                let (a, b) = (points[i], points[j]);
                (a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2)
            };
            let nearest = (0..points.len())
                .filter(|&j| j != i)
                .min_by(|&a, &b| distance(a).total_cmp(&distance(b)))
                .unwrap();
            group(nearest) == group(i)
        });
        hits.count() as f64 / points.len() as f64
    }

    #[test]
    fn groups_stay_together_and_the_map_repeats() {
        let rows = clusters(400, 60);
        let rows = as_rows(&rows);
        let map = run(dense(&rows), MapMethod::Groups);
        assert!(same_group(&map.points, |i| i % 8) > 0.95);
        assert!(map.explained.is_none());
        for method in [MapMethod::Groups, MapMethod::Linear] {
            let [a, b] = [0, 1].map(|_| run(dense(&rows), method));
            assert_eq!(a.points, b.points);
            assert_eq!(a.explained, b.explained);
        }
    }

    /// Qué tan ancho se dibuja cada grupo: la distancia media de sus filas al centro.
    fn widths(points: &[[f32; 2]], groups: usize) -> Vec<f32> {
        (0..groups)
            .map(|group| {
                let own: Vec<_> = points.iter().skip(group).step_by(groups).collect();
                let count = own.len() as f32;
                let [x, y] = [0, 1].map(|axis| own.iter().map(|p| p[axis]).sum::<f32>() / count);
                own.iter().map(|p| (p[0] - x).hypot(p[1] - y)).sum::<f32>() / count
            })
            .collect()
    }

    #[test]
    fn a_group_is_not_drawn_as_a_single_point() {
        // En los datos los ocho son igual de anchos y tienen la misma cantidad de filas.
        for (rows, dimensions) in [(400, 384), (1200, 384), (2000, 60)] {
            let rows = clusters(rows, dimensions);
            let map = run(dense(&as_rows(&rows)), MapMethod::Groups);
            let widths = widths(&map.points, 8);
            let widest = widths.iter().copied().fold(0.0, f32::max);
            assert!(widths.iter().all(|w| *w > widest / 2.0), "{widths:?}");
        }
    }

    #[test]
    fn the_length_of_a_vector_does_not_change_its_group() {
        let mut rows = clusters(200, 60);
        for (i, row) in rows.iter_mut().enumerate() {
            let length = 1.0 + (i % 13) as f32;
            row.iter_mut().for_each(|v| *v *= length);
        }
        let map = run(dense(&as_rows(&rows)), MapMethod::Groups);
        assert!(same_group(&map.points, |i| i % 8) > 0.95);
    }

    #[test]
    fn the_longest_axis_goes_from_minus_one_to_one() {
        let rows = clusters(100, 20);
        for method in [MapMethod::Groups, MapMethod::Linear] {
            let points = run(dense(&as_rows(&rows)), method).points;
            let extremes = [0, 1].map(|axis| {
                let values = || points.iter().map(move |p| p[axis]);
                (values().fold(1.0, f32::min), values().fold(-1.0, f32::max))
            });
            assert!(extremes.contains(&(-1.0, 1.0)), "{extremes:?}");
            // Centrado también en el otro eje.
            assert!(
                extremes.iter().all(|(a, b)| (a + b).abs() < 1e-6),
                "{extremes:?}"
            );
        }
    }

    #[test]
    fn draws_any_amount_of_rows() {
        let rows = clusters(45, 12);
        for count in 0..=rows.len() {
            for method in [MapMethod::Groups, MapMethod::Linear] {
                let mut vectors = Vectors::dense(12);
                for row in &rows[..count] {
                    vectors.push((0..).zip(row.iter().copied()));
                }
                let map = run(vectors, method);
                assert_eq!(map.points.len(), count);
                assert!(map.points.iter().flatten().all(|v| v.abs() <= 1.0));
            }
        }
        let empty = run(Vectors::sparse(), MapMethod::Groups);
        assert!(empty.points.is_empty() && empty.explained.is_none());
    }

    #[test]
    fn vectors_without_variation_go_to_the_center() {
        for value in [0.0, 0.1, 1234.567] {
            let row = [value; 30];
            let rows = vec![&row[..]; 50];
            for method in [MapMethod::Groups, MapMethod::Linear] {
                for vectors in [dense(&rows), sparse(&rows)] {
                    let map = run(vectors, method);
                    assert_eq!(map.points, vec![[0.0, 0.0]; 50], "{value}");
                    assert!(map.explained.is_none());
                }
            }
        }
    }

    #[test]
    fn accepts_a_single_dimension() {
        let values: Vec<[f32; 1]> = (0..40).map(|i| [i as f32 - 10.0]).collect();
        let rows: Vec<&[f32]> = values.iter().map(|v| &v[..]).collect();
        let map = run(dense(&rows), MapMethod::Linear);
        assert_close(&map.points[..1], &[[-1.0, 0.0]]);
        assert!((map.explained.unwrap()[0] - 1.0).abs() < 1e-5);
        assert_eq!(map.explained.unwrap()[1], 0.0);
        assert_eq!(run(dense(&rows), MapMethod::Groups).points.len(), 40);
    }

    #[test]
    fn survives_values_out_of_range_repeated_rows_and_zeros() {
        let mut rows = clusters(120, 16);
        rows[0][0] = f32::NAN;
        rows[1][1] = f32::INFINITY;
        rows[2].fill(f32::MAX);
        rows[3].fill(f32::MIN_POSITIVE / 8.0);
        rows[4..10].iter_mut().for_each(|row| row.fill(0.0));
        let copy = rows[10].clone();
        rows[11..80].fill(copy);
        for method in [MapMethod::Groups, MapMethod::Linear] {
            let map = run(dense(&as_rows(&rows)), method);
            assert!(map.points.iter().flatten().all(|v| v.abs() <= 1.0));
        }
    }

    #[test]
    fn stops_when_asked() {
        let rows = clusters(300, 20);
        for method in [MapMethod::Groups, MapMethod::Linear] {
            let vectors = dense(&as_rows(&rows));
            let stopped = catch_unwind(AssertUnwindSafe(|| {
                project(vectors, method, &AtomicBool::new(true))
            }));
            assert!(stopped.is_err());
        }
    }
}
