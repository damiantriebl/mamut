import type { CellValue, ColumnInfo } from "@/types/database";
import { plural } from "@/utils/format";
import { CATEGORY_COLORS, NULL_COLOR, OTHER_COLOR, scaleColor } from "./palette";

/** Una entrada de la leyenda que se puede destacar. */
export interface ColorGroup {
  id: string;
  kind: "value" | "other" | "null";
  label: string;
  title?: string;
  color: string;
  count: number;
}

export interface ColorScale {
  from: string;
  to: string;
}

export interface Coloring {
  groups: ColorGroup[];
  scale: ColorScale | null;
  /** Una por punto: su posición en `groups`, o -1 si está en la escala. */
  groupOf: number[];
  /** Uno por punto. */
  colors: string[];
  /** Qué color quedó para cada valor, para respetarlo en el próximo mapa. */
  slots: ReadonlyMap<string, number>;
}

const NUMBER_TYPES = new Set(["int2", "int4", "int8", "float4", "float8", "numeric"]);
const DATE_TYPES = new Set(["date", "timestamp", "timestamptz"]);
/** Un valor suelto muy lejos de los demás dejaría a todo el resto del mismo color. */
const TAIL = 0.02;

/** `2026-01-31 15:30:00.5-03`, como lo escribe Postgres. */
const DATE = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2}:\d{2}(?:\.\d+)?)([+-]\d{2}(?::\d{2})?)?)?$/;

function parseDate(value: CellValue): number {
  const [, day, time = "00:00:00", zone = "+00"] = DATE.exec(String(value)) ?? [];
  return day ? Date.parse(`${day}T${time}${zone.length === 3 ? `${zone}:00` : zone}`) : NaN;
}

interface Measure {
  parse: (value: CellValue) => number;
  /** Los extremos de la escala, con el detalle que haga falta para distinguirlos. */
  format: (from: CellValue, to: CellValue) => [string, string];
}

function formatNumbers(from: CellValue, to: CellValue): [string, string] {
  const [low, high] = [Number(from), Number(to)];
  const needed = Math.ceil(-Math.log10(high - low)) + 1;
  const maximumFractionDigits = Math.min(20, Math.max(3, needed));
  const format = (n: number) => n.toLocaleString("es-AR", { maximumFractionDigits });
  return [format(low), format(high)];
}

/** Hasta el día, el minuto o entera: lo primero en lo que difieran. */
function formatDates(from: CellValue, to: CellValue): [string, string] {
  const [low, high] = [String(from), String(to)];
  const length = [10, 16].find((n) => low.slice(0, n) !== high.slice(0, n));
  return [low.slice(0, length), high.slice(0, length)];
}

/** Cómo leer la columna como una cantidad. Una clave foránea es un número, pero no mide nada. */
function measureOf(column: ColumnInfo | undefined): Measure | null {
  if (!column || column.is_foreign_key) return null;
  if (NUMBER_TYPES.has(column.udt_name)) return { parse: Number, format: formatNumbers };
  if (DATE_TYPES.has(column.udt_name)) return { parse: parseDate, format: formatDates };
  return null;
}

const nullGroup = (count: number): ColorGroup => ({
  id: "null",
  kind: "null",
  label: "NULL",
  color: NULL_COLOR,
  count,
});

/** Sin columna de color: todos iguales y sin leyenda. */
export const plainColoring = (count: number): Coloring => ({
  groups: [],
  scale: null,
  groupOf: new Array<number>(count).fill(-1),
  colors: new Array<string>(count).fill(CATEGORY_COLORS[0]),
  slots: new Map(),
});

/**
 * Da un color a cada punto. `slots` son los colores del mapa anterior: al filtrar, los valores
 * que siguen conservan el suyo.
 */
export function colorPoints(
  values: CellValue[],
  column: ColumnInfo | undefined,
  slots: ReadonlyMap<string, number>,
): Coloring {
  const counts = new Map<string, number>();
  for (const value of values) {
    if (value !== null) counts.set(String(value), (counts.get(String(value)) ?? 0) + 1);
  }
  const measure = measureOf(column);
  return measure && counts.size > CATEGORY_COLORS.length
    ? byScale(values, measure, slots)
    : byCategory(values, counts, slots);
}

function byCategory(
  values: CellValue[],
  counts: Map<string, number>,
  remembered: ReadonlyMap<string, number>,
): Coloring {
  const sorted = [...counts].sort(
    ([a, countA], [b, countB]) =>
      countB - countA || a.localeCompare(b, "es", { numeric: true }),
  );
  const top = sorted.slice(0, CATEGORY_COLORS.length);
  const rest = sorted.slice(CATEGORY_COLORS.length);

  const taken = new Map<number, string>();
  for (const [value] of top) {
    const slot = remembered.get(value);
    if (slot !== undefined && !taken.has(slot)) taken.set(slot, value);
  }
  const kept = new Set(taken.values());
  let free = 0;
  for (const [value] of top) {
    if (kept.has(value)) continue;
    while (taken.has(free)) free++;
    taken.set(free, value);
  }
  const slots = new Map(remembered);
  for (const [slot, value] of taken) slots.set(value, slot);

  const groups: ColorGroup[] = top.map(([value, count]) => ({
    id: `=${value}`,
    kind: "value",
    label: value === "" ? "(texto vacío)" : value,
    color: CATEGORY_COLORS[slots.get(value)!],
    count,
  }));
  if (rest.length > 0) {
    groups.push({
      id: "other",
      kind: "other",
      label: "Otras",
      title: plural(rest.length, "valor menos frecuente", "valores menos frecuentes"),
      color: OTHER_COLOR,
      count: rest.reduce((sum, [, count]) => sum + count, 0),
    });
  }
  const nulls = values.filter((value) => value === null).length;
  if (nulls > 0) groups.push(nullGroup(nulls));

  const position = new Map(groups.map((group, i) => [group.id, i]));
  const groupOf = values.map((value) =>
    value === null
      ? position.get("null")!
      : (position.get(`=${value}`) ?? position.get("other")!),
  );
  return { groups, scale: null, groupOf, colors: groupOf.map((g) => groups[g].color), slots };
}

function byScale(
  values: CellValue[],
  { parse, format }: Measure,
  slots: ReadonlyMap<string, number>,
): Coloring {
  const amounts = values.map((value) => (value === null ? NaN : parse(value)));
  const sorted = amounts
    .map((amount, i) => ({ amount, value: values[i] }))
    .filter(({ amount }) => Number.isFinite(amount))
    .sort((a, b) => a.amount - b.amount);
  const last = sorted.length - 1;
  let low = Math.floor(last * TAIL);
  let high = last - low;
  if (sorted[low]?.amount === sorted[high]?.amount) [low, high] = [0, last];
  const from = sorted[low];
  const to = sorted[high];

  const nulls = values.filter((value) => value === null).length;
  // NaN, infinito y las fechas de antes de Cristo no tienen lugar en la escala.
  const others = values.length - sorted.length - nulls;
  const groups: ColorGroup[] = [];
  if (others > 0) {
    groups.push({
      id: "other",
      kind: "other",
      label: "Fuera de la escala",
      title: "Valores como NaN o infinito",
      color: OTHER_COLOR,
      count: others,
    });
  }
  if (nulls > 0) groups.push(nullGroup(nulls));

  const groupOf = amounts.map((amount, i) =>
    Number.isFinite(amount)
      ? -1
      : groups.findIndex(({ kind }) => kind === (values[i] === null ? "null" : "other")),
  );
  const [least, most] = from ? format(from.value, to.value) : [];
  return {
    groups,
    scale: from
      ? {
          from: `${from.amount > sorted[0].amount ? "≤ " : ""}${least}`,
          to: `${to.amount < sorted[last].amount ? "≥ " : ""}${most}`,
        }
      : null,
    groupOf,
    colors: groupOf.map((group, i) =>
      group >= 0
        ? groups[group].color
        : scaleColor((amounts[i] - from.amount) / (to.amount - from.amount || 1)),
    ),
    slots,
  };
}
