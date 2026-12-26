import { ExternalLink, Search, X } from "lucide-react";
import type { KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { RowValues } from "@/types/database";
import type { MapPoint, VectorSearch } from "@/types/vectors";
import { formatDistance } from "../metrics";
import { canOpenRow, describeKey } from "../rows";
import type { SearchStart } from "./MapView";
import { rowText, valueText } from "./points";
import type { Neighbours } from "./useNeighbours";

interface RowPanelProps {
  point: MapPoint;
  labelColumn: string | null;
  colorColumn: string | null;
  neighbours: Neighbours;
  /** El mapa tiene filtros, y las parecidas se buscan con los mismos. */
  filtered: boolean;
  /** Posición de esa fila en el mapa, o `null` si no está en la muestra. */
  indexOf: (key: RowValues) => number | null;
  onSelect: (index: number) => void;
  /** Señala en el mapa la fila sobre la que se está parado. */
  onPoint: (index: number | null) => void;
  onOpenRow: (key: RowValues) => void;
  onSearch: (start: SearchStart) => void;
  onClose: () => void;
}

export function RowPanel({
  point,
  labelColumn,
  colorColumn,
  neighbours,
  filtered,
  indexOf,
  onSelect,
  onPoint,
  onOpenRow,
  onSearch,
  onClose,
}: RowPanelProps) {
  const { key, label } = point;

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") onClose();
  };

  return (
    <aside
      aria-label="Fila elegida"
      className="flex w-72 shrink-0 flex-col border-l"
      onKeyDown={handleKeyDown}
    >
      <div className="flex items-center gap-2 border-b py-1.5 pl-3 pr-1.5">
        <h3 className="min-w-0 flex-1 truncate font-mono text-xs" title={key ? describeKey(key) : ""}>
          {key ? describeKey(key) : "Fila sin clave"}
        </h3>
        <Button
          size="icon"
          variant="ghost"
          className="h-7 w-7"
          aria-label="Cerrar"
          title="Cerrar (Escape)"
          onClick={onClose}
        >
          <X aria-hidden />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="space-y-2 px-3 py-2">
          {labelColumn !== null && (
            <p className="max-h-40 select-text overflow-y-auto whitespace-pre-wrap break-words">
              {valueText(label)}
            </p>
          )}
          {colorColumn !== null && (
            <p className="break-words text-xs text-muted-foreground">
              {colorColumn}: <span className="text-foreground">{valueText(point.color)}</span>
            </p>
          )}
          {key ? (
            <div className="flex flex-wrap gap-2 pt-1">
              <Button size="sm" variant="secondary" onClick={() => onSearch({ key, label })}>
                <Search aria-hidden />
                Buscar parecidas
              </Button>
              {canOpenRow(key) && (
                <Button size="sm" variant="outline" onClick={() => onOpenRow(key)}>
                  <ExternalLink aria-hidden />
                  Abrir fila
                </Button>
              )}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              Es una vista: sus filas no tienen una clave que las identifique, así que no se pueden
              abrir ni buscar sus parecidas. Para eso, abrí la columna en la tabla de origen.
            </p>
          )}
          {key && !canOpenRow(key) && (
            <p className="text-xs text-muted-foreground">
              No se puede abrir en la grilla porque la tabla no tiene clave primaria.
            </p>
          )}
        </div>
        {key && (
          <NeighbourList
            neighbours={neighbours}
            labelColumn={labelColumn}
            filtered={filtered}
            indexOf={indexOf}
            onSelect={onSelect}
            onPoint={onPoint}
          />
        )}
      </div>
    </aside>
  );
}

type NeighbourListProps = Pick<
  RowPanelProps,
  "neighbours" | "labelColumn" | "filtered" | "indexOf" | "onSelect" | "onPoint"
>;

function NeighbourList({
  neighbours: { search, failure, retry },
  labelColumn,
  filtered,
  indexOf,
  onSelect,
  onPoint,
}: NeighbourListProps) {
  return (
    <section aria-label="Las más parecidas" className="border-t px-3 py-2">
      <h4 className="text-xs font-semibold">
        Las más parecidas{filtered && ", con estos filtros"}
      </h4>
      {failure ? (
        <div
          role={failure.kind === "error" ? "alert" : "status"}
          className={cn(
            "mt-1 space-y-2 text-xs",
            failure.kind === "error" ? "text-red-400" : "text-muted-foreground",
          )}
        >
          <p className="select-text whitespace-pre-line break-words">
            {failure.kind === "error"
              ? `No se pudieron buscar. ${failure.message}`
              : "La búsqueda se cortó antes de terminar."}
          </p>
          <Button size="sm" variant="outline" className="h-7 text-foreground" onClick={retry}>
            Reintentar
          </Button>
        </div>
      ) : !search ? (
        <p role="status" className="mt-1 text-xs text-muted-foreground">
          Buscando…
        </p>
      ) : (
        <Found
          search={search}
          labelColumn={labelColumn}
          indexOf={indexOf}
          onSelect={onSelect}
          onPoint={onPoint}
        />
      )}
    </section>
  );
}

interface FoundProps extends Pick<RowPanelProps, "labelColumn" | "indexOf" | "onSelect" | "onPoint"> {
  search: VectorSearch;
}

const ROW = "flex w-full items-baseline gap-2 px-3 py-1 text-left text-xs";

function Found({ search, labelColumn, indexOf, onSelect, onPoint }: FoundProps) {
  const { result, keys, distances, index } = search;
  const label = labelColumn === null ? -1 : result.columns.indexOf(labelColumn);
  if (result.rows.length === 0) {
    return (
      <p className="mt-1 text-xs text-muted-foreground">No hay otras filas para comparar.</p>
    );
  }
  return (
    <>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {distances.every((distance) => distance === null)
          ? "El vector de esta fila está en cero: no apunta a ningún lado, así que no hay distancia coseno."
          : "Distancia coseno real, no la del dibujo: 0 es igual y 2, opuesto."}
        {index !== null && " Se buscó con un índice, que puede saltear alguna."}
      </p>
      <ol className="-mx-3 mt-1">
        {keys.map((key, i) => {
          const at = indexOf(key);
          const full = rowText(label < 0 ? null : result.rows[i][label], key);
          const text = full.length > 200 ? `${full.slice(0, 200)}…` : full;
          const content = (
            <>
              <span className="min-w-0 flex-1 truncate" title={text}>
                {text}
              </span>
              {at === null && (
                <span className="shrink-0 text-muted-foreground">fuera del mapa</span>
              )}
              <span className="shrink-0 font-mono tabular-nums">
                {formatDistance(distances[i])}
              </span>
            </>
          );
          return (
            <li key={i}>
              {at === null ? (
                <div className={ROW}>{content}</div>
              ) : (
                <button
                  type="button"
                  title="Ir a esta fila en el mapa"
                  className={`${ROW} hover:bg-accent focus-visible:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring`}
                  onClick={() => onSelect(at)}
                  onMouseEnter={() => onPoint(at)}
                  onMouseLeave={() => onPoint(null)}
                  onFocus={() => onPoint(at)}
                  onBlur={() => onPoint(null)}
                >
                  {content}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </>
  );
}
