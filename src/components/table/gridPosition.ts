/** La fila -1 es el encabezado. */
export interface GridPosition {
  row: number;
  column: number;
}

export const HEADER_ROW = -1;

/** Atributos que identifican a una celda en el DOM. */
export const positionAttributes = (row: number, column: number) => ({
  "data-row": row,
  "data-column": column,
});

export const positionSelector = ({ row, column }: GridPosition) =>
  `[data-row="${row}"][data-column="${column}"]`;

/** Celda que contiene al elemento de un evento, o `null` si está fuera de la grilla. */
export function positionOf(target: EventTarget): GridPosition | null {
  const cell = (target as Element).closest<HTMLElement>("[data-row][data-column]");
  return cell && { row: Number(cell.dataset.row), column: Number(cell.dataset.column) };
}

/** Fila que contiene al elemento, también si está en la columna de acciones. */
export function rowOf(target: EventTarget): number | null {
  const cell = (target as Element).closest<HTMLElement>("[data-row]");
  return cell && Number(cell.dataset.row);
}

/** El foco está en la celda misma y no en un botón o un campo que tenga adentro. */
export const isCell = (target: EventTarget) =>
  (target as HTMLElement).dataset.column !== undefined;
