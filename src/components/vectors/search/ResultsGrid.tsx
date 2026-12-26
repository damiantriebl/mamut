import { ArrowUpRight, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { CellButton } from "@/components/table/CellButton";
import { DataGrid, type GridCell } from "@/components/table/DataGrid";
import type { RowValues } from "@/types/database";
import type { VectorSearch } from "@/types/vectors";
import { formatDistance } from "../metrics";
import { canOpenRow } from "../rows";
import { rankRows, type RankedRow } from "./ranking";

interface ResultsGridProps {
  response: VectorSearch;
  onOpenRow: (key: RowValues) => void;
  onSearchFrom: (key: RowValues) => void;
}

export function ResultsGrid({ response, onOpenRow, onSearchFrom }: ResultsGridProps) {
  const area = useRef<HTMLDivElement>(null);
  const { columns, column_types } = response.result;
  const ranked = useMemo(() => rankRows(response), [response]);
  const rows = useMemo(() => ranked.map((row) => [row.distance, ...row.values]), [ranked]);

  useEffect(() => {
    const grid = area.current!.querySelector("[role=grid]")!;
    grid.scrollTop = 0;
    // El botón que se usó pudo desaparecer, como "Volver" al llegar a la primera.
    if (document.activeElement === document.body) {
      grid.querySelector<HTMLElement>("[tabindex='0']")?.focus({ preventScroll: true });
    }
  }, [response]);

  const renderCell = useCallback(
    ({ row, column }: GridCell) => (column === 0 ? <Distance row={ranked[row]} /> : undefined),
    [ranked],
  );

  const rowActions = (row: number) => {
    const { key } = ranked[row];
    if (key === null) return null;
    return (
      <>
        {canOpenRow(key) && (
          <CellButton icon={ArrowUpRight} label="Abrir fila" onClick={() => onOpenRow(key)} />
        )}
        <CellButton icon={Search} label="Buscar desde esta" onClick={() => onSearchFrom(key)} />
      </>
    );
  };

  return (
    <div ref={area} className="h-full min-h-0">
      <DataGrid
        columns={["Distancia", ...columns]}
        columnTypes={["float8", ...column_types]}
        rows={rows}
        renderCell={renderCell}
        rowActions={ranked.some((row) => row.key !== null) ? rowActions : undefined}
        emptyMessage="Sin resultados"
      />
    </div>
  );
}

function Distance({ row: { distance, missed, bar } }: { row: RankedRow }) {
  return (
    <>
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-1 left-0 rounded-r-sm bg-chart-1/40"
        style={{ width: `${bar * 100}%` }}
      />
      {missed && (
        <span
          className="relative shrink-0 rounded-sm border border-amber-500/40 bg-background px-1 font-sans text-[10px] leading-4 text-amber-400"
          title="Está entre las más cercanas, pero el índice no la encontró."
        >
          faltó
        </span>
      )}
      <span
        className={`relative min-w-0 flex-1 truncate text-right tabular-nums ${
          distance === null ? "italic text-muted-foreground" : ""
        }`}
        title={distance === null ? "No se puede calcular" : String(distance)}
      >
        {formatDistance(distance)}
      </span>
    </>
  );
}
