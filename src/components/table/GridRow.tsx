import { Maximize2 } from "lucide-react";
import { memo } from "react";
import type { CellValue } from "@/types/database";
import { cellContent } from "./cellContent";
import { CellText } from "./CellText";
import type { DataGridProps } from "./DataGrid";
import { HEADER_HEIGHT, isNumeric, ROW_HEIGHT, withExtra } from "./gridLayout";
import { positionAttributes } from "./gridPosition";

// Sin `cn` acá ni en `CellText`: son miles de celdas por segundo al hacer scroll.
const CELL =
  "group/cell relative flex min-w-0 items-center gap-1 border-r px-2 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-inset focus:ring-ring";

interface GridRowProps extends Pick<DataGridProps, "columnTypes" | "renderCell" | "rowActions"> {
  row: number;
  values: CellValue[];
  /** Columna de la celda a la que se llega con Tab, si está en esta fila. */
  activeColumn: number | null;
  /** Columnas a la vista; la activa se dibuja igual aunque quede afuera. */
  startColumn: number;
  endColumn: number;
  onView: (row: number, column: number) => void;
}

/** Con `memo`, al hacer scroll solo se dibujan las filas que aparecen. */
export const GridRow = memo(function GridRow({
  row,
  values,
  columnTypes,
  activeColumn,
  startColumn,
  endColumn,
  renderCell,
  rowActions,
  onView,
}: GridRowProps) {
  return (
    <div
      role="row"
      aria-rowindex={row + 2}
      // Por número de fila y no con `nth-child`: solo están en el DOM las filas a la vista.
      className={`group/row absolute left-0 grid w-full border-b [grid-template-columns:var(--grid-columns)] hover:bg-row-hover ${
        row % 2 === 1 ? "bg-row-stripe" : "bg-background"
      }`}
      style={{ top: HEADER_HEIGHT + row * ROW_HEIGHT, height: ROW_HEIGHT }}
    >
      {rowActions && (
        <div
          role="gridcell"
          data-row={row}
          className="sticky left-0 z-10 flex items-center justify-center border-r bg-inherit"
        >
          {rowActions(row)}
        </div>
      )}
      {withExtra(startColumn, endColumn, activeColumn).map((column) => {
        const value = values[column];
        const alignRight = isNumeric(columnTypes[column], value);
        const active = column === activeColumn;
        const custom = renderCell?.({ row, column, value });
        return (
          <div
            // Una consulta puede repetir nombres de columna: la posición es lo único único.
            key={column}
            role="gridcell"
            tabIndex={active ? 0 : -1}
            className={CELL}
            style={{ gridColumn: column + (rowActions ? 2 : 1) }}
            {...positionAttributes(row, column)}
          >
            {custom === undefined ? (
              <CellText
                value={cellContent(values, column, columnTypes[column])}
                alignRight={alignRight}
              />
            ) : (
              custom
            )}
            {active && value !== null && value !== "" && (
              <button
                type="button"
                aria-label="Ver valor completo"
                title="Ver valor completo"
                // Los números van a la derecha: a la izquierda, el botón no los corre.
                className={`hidden shrink-0 rounded-sm p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring group-focus-within/cell:block ${
                  alignRight ? "order-first" : ""
                }`}
                onClick={(event) => {
                  // Al cerrar, el foco vuelve a la celda: sin foco en ella este botón no se ve.
                  event.currentTarget.parentElement?.focus();
                  onView(row, column);
                }}
              >
                <Maximize2 className="h-3 w-3" />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
});
