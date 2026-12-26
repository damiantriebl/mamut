import type { ReactNode } from "react";
import type { RowValues } from "@/types/database";
import type { VectorColumn } from "@/types/vectors";

export interface MapViewProps {
  column: VectorColumn;
  /** Cambió algo en la base. Rehacer el mapa tarda: se avisa y decide el usuario. */
  refreshKey: number;
  /** Abre la fila en la grilla. Llamarla solo si `canOpenRow(key)`. */
  onOpenRow: (key: RowValues) => void;
  /** Pasa a la vista de búsqueda con esa fila como punto de partida. */
  onSearch: (start: SearchStart) => void;
}

export interface SearchStart {
  key: RowValues;
  label: string | null;
}

export function MapView(_props: MapViewProps): ReactNode {
  return null;
}
