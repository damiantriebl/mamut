import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useToast } from "@/components/Toast";
import type { CellValue, Sort } from "@/types/database";
import { errorToString } from "@/utils/error";
import { GridHeaderCell } from "./GridHeaderCell";
import {
  ACTIONS_WIDTH,
  clampWidth,
  HEADER_HEIGHT,
  initialWidth,
  isNumeric,
  ROW_HEIGHT,
  scrollToReveal,
  visibleColumns,
  visibleRange,
  withExtra,
} from "./gridLayout";
import {
  HEADER_ROW,
  isCell,
  positionOf,
  positionSelector,
  rowOf,
  type GridPosition,
} from "./gridPosition";
import { GridRow } from "./GridRow";
import { ValueDialog } from "./ValueDialog";

export interface GridCell {
  row: number;
  column: number;
  value: CellValue;
}

export interface DataGridProps {
  columns: string[];
  /** Puede venir vacío: con varias sentencias juntas no se conocen los tipos. */
  columnTypes: string[];
  rows: CellValue[][];
  sort?: Sort | null;
  onSort?: (column: string) => void;
  /** Reemplaza el contenido de una celda; `undefined` deja el que trae la grilla. */
  renderCell?: (cell: GridCell) => ReactNode | undefined;
  /** Se muestra junto al nombre de la columna: clave primaria, clave foránea. */
  renderColumnHint?: (column: string) => ReactNode;
  /** Primera columna, fija, con los botones de cada fila. */
  rowActions?: (row: number) => ReactNode;
  emptyMessage?: string;
}

/** Alto que se supone mientras la grilla está oculta y no se puede medir. */
const DEFAULT_HEIGHT = 600;
const RESIZE_STEP = 16;

/** Ocupa el alto de su contenedor y tiene su propio scroll. */
export function DataGrid(props: DataGridProps) {
  // Con otras columnas es otro resultado: ancho, foco y scroll empiezan de nuevo.
  return <Grid key={JSON.stringify([props.columns, props.columnTypes])} {...props} />;
}

function Grid({
  columns,
  columnTypes,
  rows,
  sort,
  onSort,
  renderCell,
  renderColumnHint,
  rowActions,
  emptyMessage = "Sin filas",
}: DataGridProps) {
  const { addToast } = useToast();
  const scroller = useRef<HTMLDivElement>(null);
  const lastScroll = useRef({ top: 0, left: 0 });
  const [height, setHeight] = useState(DEFAULT_HEIGHT);
  const [width, setWidth] = useState(Infinity);
  const [firstVisible, setFirstVisible] = useState(0);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [active, setActive] = useState<GridPosition | null>(null);
  const focusPending = useRef(false);
  const [viewing, setViewing] = useState<GridPosition | null>(null);
  const [resized, setResized] = useState<Record<number, number>>({});

  // El ancho sale de las primeras filas que llegan: al cambiar de página no se mueve.
  const hasRows = rows.length > 0;
  const initial = useMemo(
    () => columns.map((name, i) => initialWidth(name, columnTypes[i], rows, i)),
    [hasRows],
  );
  const widths = initial.map((width, i) => resized[i] ?? width);
  const actionsWidth = rowActions ? ACTIONS_WIDTH : 0;
  const template = [...(rowActions ? [ACTIONS_WIDTH] : []), ...widths];

  const resize = (column: number, width: number) =>
    setResized((current) => ({ ...current, [column]: clampWidth(width) }));

  useLayoutEffect(() => {
    const element = scroller.current!;
    const measure = () => {
      // Oculta mide cero y pierde el scroll: se conserva lo último que se vio.
      if (element.clientHeight === 0) return;
      setHeight(element.clientHeight);
      setWidth(element.clientWidth || Infinity);
      element.scrollTop = lastScroll.current.top;
      element.scrollLeft = lastScroll.current.left;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const handleScroll = () => {
    const element = scroller.current!;
    if (element.clientHeight === 0) return;
    lastScroll.current = { top: element.scrollTop, left: element.scrollLeft };
    setFirstVisible(Math.floor(element.scrollTop / ROW_HEIGHT));
    setScrollLeft(element.scrollLeft);
  };

  /** Celda a la que se llega con Tab. Si ahora hay menos filas, la última. */
  const target = {
    row: Math.min(active?.row ?? 0, rows.length - 1),
    column: active?.column ?? 0,
  };

  const focusTarget = () =>
    scroller.current
      ?.querySelector<HTMLElement>(positionSelector(target))
      ?.focus({ preventScroll: true });

  const moveTo = (row: number, column: number) => {
    const next = {
      row: Math.max(HEADER_ROW, Math.min(row, rows.length - 1)),
      column: Math.max(0, Math.min(column, columns.length - 1)),
    };
    const element = scroller.current!;
    if (next.row !== HEADER_ROW) {
      const viewport = element.clientHeight - HEADER_HEIGHT;
      element.scrollTop = scrollToReveal(
        element.scrollTop,
        viewport,
        next.row * ROW_HEIGHT,
        ROW_HEIGHT,
      );
    }
    const left = widths.slice(0, next.column).reduce((sum, width) => sum + width, 0);
    element.scrollLeft = scrollToReveal(
      element.scrollLeft,
      element.clientWidth - actionsWidth,
      left,
      widths[next.column],
    );
    focusPending.current = true;
    setActive(next);
  };

  // Después de dibujar: la fila de destino puede no haber estado en el DOM.
  useLayoutEffect(() => {
    if (!focusPending.current) return;
    focusPending.current = false;
    focusTarget();
  });

  const copy = async (value: CellValue) => {
    try {
      await navigator.clipboard.writeText(value === null ? "NULL" : String(value));
      return true;
    } catch (error) {
      addToast({
        type: "error",
        title: "No se pudo copiar el valor",
        message: errorToString(error),
      });
      return false;
    }
  };

  const view = useCallback((row: number, column: number) => setViewing({ row, column }), []);

  /** Entrar a los botones de una fila también la vuelve la fila activa. */
  const handleFocus = ({ target: focused }: FocusEvent) => {
    const row = rowOf(focused);
    if (row === null) return;
    const column = positionOf(focused)?.column ?? target.column;
    if (row !== active?.row || column !== active.column) setActive({ row, column });
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (!isCell(event.target)) return;
    const { row, column } = positionOf(event.target)!;
    const inHeader = row === HEADER_ROW;
    const command = event.ctrlKey || event.metaKey;

    if (command && event.key.toLowerCase() === "c") {
      // Con texto seleccionado manda la copia del navegador.
      if (inHeader || window.getSelection()?.toString()) return;
      void copy(rows[row][column]);
    } else if (event.key === "Enter") {
      if (!inHeader) view(row, column);
      else if (onSort) onSort(columns[column]);
      else return;
    } else if (inHeader && event.shiftKey && event.key === "ArrowLeft") {
      resize(column, widths[column] - RESIZE_STEP);
    } else if (inHeader && event.shiftKey && event.key === "ArrowRight") {
      resize(column, widths[column] + RESIZE_STEP);
    } else {
      const page = Math.max(1, Math.floor((height - HEADER_HEIGHT) / ROW_HEIGHT));
      const moves: Record<string, [number, number]> = {
        ArrowUp: [row - 1, column],
        ArrowDown: [row + 1, column],
        ArrowLeft: [row, column - 1],
        ArrowRight: [row, column + 1],
        PageUp: [Math.max(0, row - page), column],
        PageDown: [row + page, column],
        Home: [command ? 0 : row, 0],
        End: [command ? rows.length - 1 : row, columns.length - 1],
      };
      if (!(event.key in moves)) return;
      moveTo(...moves[event.key]);
    }
    event.preventDefault();
  };

  const { start, end } = visibleRange(firstVisible, height, rows.length);
  const shownColumns = visibleColumns(widths, scrollLeft, width);

  return (
    <div
      ref={scroller}
      role="grid"
      aria-label="Datos"
      aria-rowcount={rows.length + 1}
      className="relative h-full min-h-0 w-full overflow-auto bg-background"
      style={{ "--grid-columns": template.map((width) => `${width}px`).join(" ") } as CSSProperties}
      onScroll={handleScroll}
      onKeyDown={handleKeyDown}
      onFocus={handleFocus}
      onDoubleClick={(event) => {
        const position = positionOf(event.target);
        if (position && position.row !== HEADER_ROW) setViewing(position);
      }}
    >
      <div
        className="relative min-w-full"
        style={{
          width: template.reduce((sum, width) => sum + width, 0),
          height: HEADER_HEIGHT + rows.length * ROW_HEIGHT,
        }}
      >
        <div
          role="row"
          aria-rowindex={1}
          className="sticky top-0 z-20 grid border-b bg-card [grid-template-columns:var(--grid-columns)]"
          style={{ height: HEADER_HEIGHT }}
        >
          {rowActions && (
            <div
              role="columnheader"
              aria-label="Acciones"
              className="sticky left-0 z-10 border-r bg-card"
            />
          )}
          {columns.map((name, i) => {
            const sorted = sort?.column === name;
            return (
              <GridHeaderCell
                key={i}
                column={i}
                name={name}
                type={columnTypes[i]}
                hint={renderColumnHint?.(name)}
                alignRight={isNumeric(columnTypes[i], rows[0]?.[i] ?? null)}
                tabbable={target.row === HEADER_ROW && target.column === i}
                width={widths[i]}
                order={
                  onSort && (sorted ? (sort.descending ? "descending" : "ascending") : "none")
                }
                onSort={onSort && (() => onSort(name))}
                onResize={(width) => resize(i, width)}
              />
            );
          })}
        </div>
        {/* La fila con foco se dibuja siempre: si saliera del DOM, el foco se perdería. */}
        {withExtra(start, end, target.row).map((row) => (
          <GridRow
            key={row}
            row={row}
            values={rows[row]}
            columnTypes={columnTypes}
            activeColumn={row === target.row ? target.column : null}
            startColumn={shownColumns.start}
            endColumn={shownColumns.end}
            renderCell={renderCell}
            rowActions={rowActions}
            onView={view}
          />
        ))}
      </div>
      {!hasRows && (
        <p className="sticky left-0 px-3 py-6 text-center text-sm text-muted-foreground">
          {emptyMessage}
        </p>
      )}
      {viewing && rows[viewing.row] && (
        <ValueDialog
          column={columns[viewing.column]}
          type={columnTypes[viewing.column]}
          value={rows[viewing.row][viewing.column]}
          onCopy={copy}
          onClose={() => setViewing(null)}
        />
      )}
    </div>
  );
}
