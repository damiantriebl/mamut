import { ScatterChart } from "lucide-react";
import type { TableRef } from "@/types/database";
import type { VectorColumn } from "@/types/vectors";
import type { ExplorerActions } from "./actions";
import type { MenuAction } from "./TreeItem";
import { tableKey } from "./useLoad";

/** Columnas vectoriales de cada tabla o vista. */
export type VectorsByTable = ReadonlyMap<string, VectorColumn[]>;

export function groupByTable(columns: VectorColumn[]): VectorsByTable {
  const groups = new Map<string, VectorColumn[]>();
  for (const column of columns) {
    const key = tableKey(column.table);
    groups.set(key, [...(groups.get(key) ?? []), column]);
  }
  return groups;
}

const NONE: VectorColumn[] = [];
export const vectorsOf = (vectors: VectorsByTable, table: TableRef) =>
  vectors.get(tableKey(table)) ?? NONE;

/** `Vectores en embedding, resumen` */
export const describeVectors = (columns: VectorColumn[]) =>
  `Vectores en ${columns.map((c) => c.column).join(", ")}`;

/** Va dentro de una fila cuyo `label` ya dice "con vectores". */
export const VectorMark = () => (
  <ScatterChart className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
);

export const vectorActions = (
  table: TableRef,
  columns: VectorColumn[],
  actions: ExplorerActions,
): MenuAction[] =>
  columns.map(({ column }) => ({
    label: columns.length === 1 ? "Analizar vectores" : `Analizar vectores de ${column}`,
    icon: ScatterChart,
    onSelect: () => actions.openVectors(table, column),
  }));
