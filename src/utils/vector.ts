import type { VectorType } from "@/types/vectors";
import { formatNumber, plural } from "./format";

/** Los que se escriben como una lista de números. */
export type NumericVectorType = Exclude<VectorType, "bit">;

const TYPES: ReadonlySet<string> = new Set<NumericVectorType>(["vector", "halfvec", "sparsevec"]);

/** Recibe el nombre corto del tipo, como llega en `column_types` y en `udt_name`. */
export const isVectorType = (type: string | undefined): type is NumericVectorType =>
  type !== undefined && TYPES.has(type);

const PREVIEW = 3;
const rounded = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 3, useGrouping: false });

/** `-0.0341` -> `-0,034`, y en un sparsevec `9:-0.0341` -> `9:-0,034` */
function previewItem(item: string) {
  const value = item.indexOf(":") + 1;
  const number = rounded.format(Number(item.slice(value)));
  return item.slice(0, value) + (number === "-0" ? "0" : number);
}

/**
 * `1536 d · [0,012, -0,034, 0,002, …]`, o `null` si no es el texto que escribe pgvector.
 * Convierte solo los números que muestra, pero contar las dimensiones recorre todo: hay
 * que guardar el resultado.
 */
export function vectorSummary(text: string, type: NumericVectorType): string | null {
  const [open, close] = type === "sparsevec" ? "{}" : "[]";
  const end = text.lastIndexOf(close);
  if (text[0] !== open || end < 0) return null;

  const items: string[] = [];
  let count = 0;
  for (let from = 1; from < end; count++) {
    const comma = text.indexOf(",", from);
    const to = comma < 0 ? end : comma;
    if (count < PREVIEW) items.push(previewItem(text.slice(from, to)));
    from = to + 1;
  }
  if (count > PREVIEW) items.push("…");
  const size = type === "sparsevec" ? `${count} de ${text.slice(end + 2)}` : count;
  return `${size} d · ${open}${items.join(", ")}${close}`;
}

export interface ParsedVector {
  dimensions: number;
  /** En un sparsevec, solo los que están escritos: los demás son cero. */
  values: number[];
  /** Lugar de cada valor desde 0, si no están todos. */
  positions: number[] | null;
}

const NUMBER = /^\s*[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*$/i;
const NOT_FINITE = /^[+-]?(nan|inf(inity)?)$/i;
const DENSE = /^\s*\[([^]*)\]\s*$/;
const SPARSE = /^\s*\{([^]*)\}\s*\/\s*(\d+)\s*$/;
const PAIR = /^\s*(\d+)\s*:([^]*)$/;
/** Desde acá el redondeo de cada tipo da infinito, y pgvector lo rechaza. */
const TOO_BIG: Record<NumericVectorType, number> = {
  vector: 3.4028235677973366e38,
  sparsevec: 3.4028235677973366e38,
  halfvec: 65520,
};

const shorten = (text: string) => (text.length > 24 ? `${text.slice(0, 24)}…` : text);

function numberProblem(item: string, which: string, type: NumericVectorType): string | null {
  const written = item.trim();
  if (written === "") return `${which} está vacío: sobra una coma o falta un número.`;
  if (NOT_FINITE.test(written)) {
    return `${which} es ${written}: pgvector solo acepta números finitos.`;
  }
  if (!NUMBER.test(written)) return `${which} no es un número: «${shorten(written)}».`;
  if (Math.abs(Number(written)) >= TOO_BIG[type]) {
    return `${which} es demasiado grande para este tipo de vector: ${shorten(written)}.`;
  }
  return null;
}

function shapeProblem(text: string, type: NumericVectorType) {
  if (type === "sparsevec") {
    return "No es un vector disperso. Va cada posición con su valor entre llaves y, al final, la cantidad de dimensiones: {1:0.5,3:2}/1000.";
  }
  const [opens, closes] = [text.trim().startsWith("["), text.trim().endsWith("]")];
  if (opens !== closes) {
    return `Falta el corchete del ${opens ? "final" : "principio"}: puede que se haya copiado cortado.`;
  }
  return "No es un vector. Escribí los números entre corchetes, separados por comas y con punto para los decimales: [0.1,-0.2,0.3].";
}

/** Lo mismo que acepta Postgres, con el motivo si no se puede leer. */
export function parseVector(
  text: string,
  type: NumericVectorType,
): ParsedVector | { problem: string } {
  const sparse = type === "sparsevec";
  const match = (sparse ? SPARSE : DENSE).exec(text);
  if (!match) return { problem: shapeProblem(text, type) };

  const items = match[1].trim() === "" ? [] : match[1].split(",");
  const values: number[] = [];
  const positions: number[] = [];
  const dimensions = sparse ? Number(match[2]) : items.length;
  if (dimensions === 0) return { problem: "Un vector tiene al menos una dimensión." };

  const seen = new Set<number>();
  for (const [i, item] of items.entries()) {
    const pair = sparse ? PAIR.exec(item) : null;
    if (sparse && !pair) {
      return {
        problem: `No se entiende «${shorten(item.trim())}»: va una posición y su valor, como 7:0.5.`,
      };
    }
    const value = pair ? pair[2] : item;
    const which = pair ? `El valor de la posición ${pair[1]}` : `El componente ${formatNumber(i + 1)}`;
    const problem = numberProblem(value, which, type);
    if (problem) return { problem };
    values.push(Number(value));
    if (!pair) continue;
    const position = Number(pair[1]);
    if (position < 1 || position > dimensions) {
      return {
        problem: `La posición ${position} no existe: van de 1 a ${formatNumber(dimensions)}.`,
      };
    }
    if (seen.has(position)) return { problem: `La posición ${position} está repetida.` };
    seen.add(position);
    positions.push(position - 1);
  }
  return { dimensions, values, positions: sparse ? positions : null };
}

/** `expected` es `null` si la columna no declara una dimensión. */
export function dimensionProblem({ dimensions }: ParsedVector, expected: number | null) {
  if (expected === null || expected === dimensions) return null;
  const written = plural(dimensions, "dimensión", "dimensiones");
  return `Este vector tiene ${written} y la columna guarda vectores de ${formatNumber(expected)}. Tiene que salir del mismo modelo que los demás.`;
}

/**
 * Lo que impide guardar `text` en la columna, o `null`. `dataType` es `vector(384)`, puede
 * traer el esquema adelante y no siempre dice la dimensión.
 */
export function vectorProblem(text: string, type: NumericVectorType, dataType: string) {
  const vector = parseVector(text, type);
  if ("problem" in vector) return vector.problem;
  const declared = /\((\d+)\)$/.exec(dataType)?.[1];
  return dimensionProblem(vector, declared === undefined ? null : Number(declared));
}

export interface VectorStats {
  norm: number;
  /** Mide 1, salvo el redondeo de guardarlo con menos decimales. */
  normalized: boolean;
  min: number;
  max: number;
  mean: number;
  zeros: number;
}

const NORM_TOLERANCE = 1e-3;

export function vectorStats({ dimensions, values }: ParsedVector): VectorStats {
  let [min, max, sum, squares, written] = [Infinity, -Infinity, 0, 0, 0];
  for (const value of values) {
    min = Math.min(min, value);
    max = Math.max(max, value);
    sum += value;
    squares += value * value;
    if (value !== 0) written++;
  }
  const zeros = dimensions - written;
  const norm = Math.sqrt(squares);
  return {
    norm,
    normalized: Math.abs(norm - 1) < NORM_TOLERANCE,
    min: zeros > 0 ? Math.min(min, 0) : min,
    max: zeros > 0 ? Math.max(max, 0) : max,
    mean: sum / dimensions,
    zeros,
  };
}

/** Uno o más componentes seguidos. */
export interface VectorBar {
  /** Posiciones desde 1, las dos incluidas. */
  from: number;
  to: number;
  min: number;
  max: number;
}

/** Como mucho `limit` barras: si hay más componentes, cada una junta varios. */
export function vectorBars({ dimensions, values, positions }: ParsedVector, limit: number) {
  const size = Math.ceil(dimensions / limit);
  const bars = Array.from({ length: Math.ceil(dimensions / size) }, (_, i) => ({
    from: i * size + 1,
    to: Math.min(dimensions, (i + 1) * size),
    min: Infinity,
    max: -Infinity,
    written: 0,
  }));
  values.forEach((value, i) => {
    const bar = bars[Math.floor((positions ? positions[i] : i) / size)];
    bar.min = Math.min(bar.min, value);
    bar.max = Math.max(bar.max, value);
    bar.written++;
  });
  return bars.map(({ from, to, min, max, written }): VectorBar => {
    const hasUnwritten = written < to - from + 1;
    return {
      from,
      to,
      min: hasUnwritten ? Math.min(min, 0) : min,
      max: hasUnwritten ? Math.max(max, 0) : max,
    };
  });
}

const significant = new Intl.NumberFormat("es-AR", { maximumSignificantDigits: 4 });
const scientific = new Intl.NumberFormat("es-AR", {
  maximumSignificantDigits: 3,
  notation: "scientific",
});

/** Sin la notación científica, `1e-18` serían veinte ceros. */
export const formatComponent = (value: number) =>
  (value !== 0 && Math.abs(value) < 1e-6 ? scientific : significant).format(value);
