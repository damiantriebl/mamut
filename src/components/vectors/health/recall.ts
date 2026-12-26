import type { RecallReport, VectorIndex } from "@/types/vectors";
import { DEFAULTS } from "./indexDraft";
import { formatMs, formatPercent } from "./words";

/** Filas cercanas que pide cada búsqueda. */
export const NEAREST = 10;
export const SEARCHES = 20;
/** Lo que se busca: perder como mucho una fila de cada veinte. */
export const GOAL = 0.95;

/** Con el mismo redondeo con que se muestra: si dice 95 %, llega. */
const reachesGoal = (recall: number) => Math.round(recall * 1000) >= GOAL * 1000;

const EF_SEARCH = [20, 40, 100, 200, 400];
const PROBES = [1, 5, 10, 20, 50];

export const listsOf = (index: VectorIndex) => index.lists ?? DEFAULTS.lists;

/** Lo que usa pgvector si no se fija `ivfflat.probes`, que entonces vale -1. */
const automaticProbes = (index: VectorIndex) =>
  Math.round(Math.sqrt(listsOf(index)));

export const currentValue = (report: RecallReport, index: VectorIndex) =>
  report.current_value > 0 ? report.current_value : automaticProbes(index);

/** `inUse`: el valor de hoy, si ya se conoce por una medición anterior. */
export function valuesToTry(index: VectorIndex, inUse: number | null): number[] {
  const usual = index.method === "hnsw" ? EF_SEARCH : [...PROBES, automaticProbes(index)];
  const values = inUse === null ? usual : [...usual, inUse];
  // Mirar todas las listas es la búsqueda exacta: Postgres ya no usaría el índice.
  const limit = index.method === "hnsw" ? Infinity : listsOf(index);
  return [...new Set(values)].filter((v) => v < limit || v === 1).sort((a, b) => a - b);
}

export interface Advice {
  text: string;
  /** El valor recomendado; `null` si ninguno alcanza. */
  value: number | null;
  /** Para copiar, si conviene cambiar algo. */
  sql: string | null;
}

export function advise(report: RecallReport, index: VectorIndex): Advice {
  const points = [...report.points].sort((a, b) => a.value - b.value);
  if (points.length === 0) {
    return { text: "No hay filas suficientes para medir.", value: null, sql: null };
  }
  const inUse = currentValue(report, index);
  const today = points.find((p) => p.value === inUse);
  const best = points.find((p) => reachesGoal(p.recall));

  if (!best) {
    const top = points.reduce((a, b) => (b.recall > a.recall ? b : a));
    return {
      text: `Ningún valor llega al ${formatPercent(GOAL)}: el mejor es ${top.value}, que acierta el ${formatPercent(top.recall)}. ${rebuild(index)}`,
      value: null,
      sql: null,
    };
  }

  const sql = `SET ${report.parameter} = ${best.value};`;
  const result = `acierta el ${formatPercent(best.recall)} y tarda ${formatMs(best.average_ms)}`;
  if (today && reachesGoal(today.recall)) {
    const fine = `Hoy se usa ${today.value}, que acierta el ${formatPercent(today.recall)} y tarda ${formatMs(today.average_ms)}: está bien así.`;
    return best.average_ms < today.average_ms
      ? { text: `${fine} Si buscás más velocidad, ${best.value} ${result}.`, value: best.value, sql }
      : { text: fine, value: today.value, sql: null };
  }
  return {
    text: `Con ${best.value} ${result}. Hoy se usa ${inUse}, ${
      today ? `que acierta el ${formatPercent(today.recall)}` : "que no se midió"
    }.`,
    value: best.value,
    sql,
  };
}

function rebuild(index: VectorIndex) {
  if (index.method === "ivfflat") {
    return "Si la tabla creció mucho desde que creaste el índice, volvé a crearlo. Si no, probá con uno hnsw, que acierta más.";
  }
  const m = Math.min(100, (index.m ?? DEFAULTS.m) * 2);
  const construction = Math.min(1000, Math.max(m * 2, (index.ef_construction ?? DEFAULTS.ef_construction) * 2));
  return `Volvé a crear el índice con más conexiones: m = ${m} y ef_construction = ${construction}.`;
}
