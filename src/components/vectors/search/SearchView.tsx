import type { ReactNode } from "react";
import type { RowValues } from "@/types/database";
import type { VectorColumn } from "@/types/vectors";
import type { SearchStart } from "../map/MapView";

export interface SearchViewProps {
  column: VectorColumn;
  refreshKey: number;
  /** Fila elegida en el mapa. Cada vez que llega un objeto nuevo, se busca desde ella. */
  start: SearchStart | null;
  /** Llamarla solo si `canOpenRow(key)`. */
  onOpenRow: (key: RowValues) => void;
  onOpenQuery: (sql: string, title?: string) => void;
}

export function SearchView(_props: SearchViewProps): ReactNode {
  return null;
}
