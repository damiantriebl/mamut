import { Loader2 } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { useLoad } from "@/components/schema/useLoad";
import { FilterBar } from "@/components/table/FilterBar";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { db } from "@/services/database";
import type { ColumnInfo, Filter, RowValues } from "@/types/database";
import type { MapPoint, MapRequest, VectorColumn, VectorMap } from "@/types/vectors";
import { errorToString } from "@/utils/error";
import { plural } from "@/utils/format";
import { colorPoints, plainColoring } from "./coloring";
import { Legend } from "./Legend";
import { MapCanvas } from "./MapCanvas";
import { MapFooter } from "./MapFooter";
import { MapMessage, MapNotice } from "./MapNotice";
import { MapToolbar } from "./MapToolbar";
import { isVector, optionsFor, readOptions, saveOptions, type MapOptions } from "./options";
import { keyId, pointId } from "./points";
import { RowPanel } from "./RowPanel";
import { useNeighbours } from "./useNeighbours";
import { useVectorMap, type LoadedMap } from "./useVectorMap";
import { isSameLayout, layoutOf, type Layout } from "./viewport";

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

const NO_POINTS: MapPoint[] = [];
const NO_FILTERS: Filter[] = [];

export function MapView({ column, refreshKey, onOpenRow, onSearch }: MapViewProps) {
  const { schema, name } = column.table;
  const target = useMemo(
    () => ({ table: { schema, name }, column: column.column }),
    [schema, name, column.column],
  );
  const { addToast } = useToast();
  const [saved, setSaved] = useState(() => readOptions(target));
  const [filters, setFilters] = useState(NO_FILTERS);
  const [filtering, setFiltering] = useState(false);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pointedId, setPointedId] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);

  const loadMetadata = useCallback(() => db.tableMetadata(target.table), [target]);
  const metadata = useLoad(loadMetadata);
  const columns = metadata.data?.columns;
  const options = columns ? optionsFor(columns, saved) : null;
  const request: MapRequest | null = options && { target, filters, ...options };
  const { loaded, loading, failure, cancel, reload } = useVectorMap(request, refreshKey);

  const drawing = useDrawing(loaded, columns);
  const points = loaded?.map.points ?? NO_POINTS;
  const indexes = useMemo(
    () => new Map(points.map((point, i) => [pointId(point), i])),
    [points],
  );
  // Se guarda la fila y no su posición: en otro mapa puede tener otra, o no estar.
  const locate = (id: string | null) => (id === null ? null : (indexes.get(id) ?? null));
  const selected = locate(selectedId);
  const selectedPoint = selected === null ? null : points[selected];
  const mapFilters = loaded?.request.filters ?? NO_FILTERS;
  const neighbours = useNeighbours(target, selectedPoint?.key ?? null, mapFilters);
  const { search } = neighbours;

  const indexOf = (key: RowValues) => indexes.get(keyId(key)) ?? null;
  const neighbourIndexes = useMemo(
    () => (search?.keys ?? []).map(indexOf).filter((i) => i !== null),
    [search, indexes],
  );

  const change = (changes: Partial<MapOptions>) => {
    if (!options) return;
    const next = { ...options, ...changes };
    if (next.color !== options.color) setHighlighted(null);
    setSaved(next);
    saveOptions(target, next);
  };

  const idOf = (index: number | null) => (index === null ? null : pointId(points[index]));

  const select = (index: number | null) => {
    setPointedId(null);
    setSelectedId(idOf(index));
  };

  /** Desde el panel: lo que tenía el foco desaparece, así que vuelve al mapa. */
  const selectFromPanel = (index: number | null) => {
    select(index);
    area.current?.querySelector<HTMLElement>("[role=application]")?.focus();
  };

  const recalculate = () => {
    metadata.retry();
    reload();
    neighbours.retry();
  };

  const cancelMap = () =>
    cancel().catch((reason) =>
      addToast({
        type: "error",
        title: "No se pudo cancelar el cálculo",
        message: errorToString(reason),
      }),
    );

  const colorColumn = loaded?.request.color ?? null;
  const groups = drawing?.coloring.groups ?? [];
  const highlightedGroup = groups.findIndex(({ id }) => id === highlighted);
  const isStale = loaded !== null && !loading && !failure && loaded.refreshKey !== refreshKey;

  return (
    <div className="flex h-full min-h-0 flex-col text-sm">
      {columns && options && (
        <>
          <MapToolbar
            columns={columns}
            options={options}
            filtering={filtering}
            onChange={change}
            onToggleFilters={() => setFiltering((open) => !open)}
          />
          <FilterBar
            columns={columns.filter((c) => !isVector(c)).map((c) => c.name)}
            columnInfo={columns}
            filters={filters}
            adding={filtering}
            onChange={setFilters}
          />
        </>
      )}
      {metadata.error && (
        <MapNotice
          tone="error"
          title="No se pudieron leer las columnas de la tabla."
          message={metadata.error}
          action={{ label: "Reintentar", onClick: metadata.retry }}
        />
      )}
      {failure?.kind === "error" && (
        <MapNotice
          tone="error"
          title={
            loaded
              ? "No se pudo calcular el mapa. Se sigue viendo el anterior."
              : "No se pudo calcular el mapa."
          }
          message={failure.message}
          action={{ label: "Reintentar", onClick: reload }}
        />
      )}
      {failure?.kind === "cancelled" && loaded && (
        <MapNotice
          tone="info"
          title="Cancelaste el cálculo. Se sigue viendo el mapa anterior."
          action={{ label: "Calcular", onClick: reload }}
        />
      )}
      {isStale && (
        <MapNotice
          tone="info"
          title="Los datos pudieron cambiar desde que se calculó este mapa."
          action={{ label: "Actualizar", onClick: recalculate }}
        />
      )}
      {drawing && colorColumn !== null && points.length > 0 && (
        <Legend
          column={colorColumn}
          coloring={drawing.coloring}
          highlighted={highlightedGroup < 0 ? null : highlighted}
          onHighlight={setHighlighted}
        />
      )}
      <div className="flex min-h-0 flex-1">
        <div ref={area} className="relative min-w-0 flex-1" aria-busy={loading}>
          {loaded && drawing && points.length > 0 ? (
            <div className={cn("h-full", loading && "opacity-50")}>
              <MapCanvas
                key={drawing.layoutKey}
                points={points}
                layout={drawing.layout}
                coloring={drawing.coloring}
                colorColumn={colorColumn}
                highlighted={highlightedGroup < 0 ? null : highlightedGroup}
                selected={selected}
                neighbours={neighbourIndexes}
                pointed={locate(pointedId)}
                onSelect={select}
              />
            </div>
          ) : (
            loaded && !loading && <EmptyMap map={loaded.map} filtered={mapFilters.length > 0} />
          )}
          {!loaded && failure?.kind === "cancelled" && (
            <MapMessage action={{ label: "Calcular el mapa", onClick: reload }}>
              <p>Cancelaste el cálculo del mapa.</p>
            </MapMessage>
          )}
          {loading && !metadata.error && (
            <Calculating
              sample={options?.sample ?? null}
              small={points.length > 0}
              onCancel={cancelMap}
            />
          )}
        </div>
        {selectedPoint && loaded && (
          <RowPanel
            point={selectedPoint}
            labelColumn={loaded.request.label}
            colorColumn={colorColumn}
            neighbours={neighbours}
            filtered={mapFilters.length > 0}
            indexOf={indexOf}
            onSelect={selectFromPanel}
            onPoint={(index) => setPointedId(idOf(index))}
            onOpenRow={onOpenRow}
            onSearch={onSearch}
            onClose={() => selectFromPanel(null)}
          />
        )}
      </div>
      {loaded && points.length > 0 && (
        <MapFooter map={loaded.map} filtered={mapFilters.length > 0} />
      )}
    </div>
  );
}

/** Dónde va cada punto y de qué color. */
function useDrawing(loaded: LoadedMap | null, columns: ColumnInfo[] | undefined) {
  const placed = useRef<{ layout: Layout; layoutKey: number } | null>(null);
  const painted = useRef<{ column: string | null; slots: ReadonlyMap<string, number> }>({
    column: null,
    slots: new Map(),
  });

  const position = useMemo(() => {
    if (!loaded) return null;
    const layout = layoutOf(loaded.map.points);
    const previous = placed.current;
    // Cambiar solo el color trae los mismos puntos: así no se pierde el acercamiento.
    if (previous && isSameLayout(previous.layout, layout)) return previous;
    placed.current = { layout, layoutKey: (previous?.layoutKey ?? 0) + 1 };
    return placed.current;
  }, [loaded]);

  const coloring = useMemo(() => {
    if (!loaded) return null;
    const { color } = loaded.request;
    if (color === null) return plainColoring(loaded.map.points.length);
    const slots = painted.current.column === color ? painted.current.slots : new Map();
    const next = colorPoints(
      loaded.map.points.map((point) => point.color),
      columns?.find((c) => c.name === color),
      slots,
    );
    painted.current = { column: color, slots: next.slots };
    return next;
  }, [loaded]);

  return position && coloring && { ...position, coloring };
}

function EmptyMap({ map: { total, nulls }, filtered }: { map: VectorMap; filtered: boolean }) {
  return (
    <MapMessage>
      {total === 0 ? (
        <p>{filtered ? "Ninguna fila cumple con los filtros." : "La tabla está vacía."}</p>
      ) : nulls >= total ? (
        <>
          <p className="text-foreground">Todavía no hay vectores para dibujar.</p>
          <p>
            {plural(total, "fila")}
            {filtered && " con estos filtros"}, todas con el vector en NULL. Cuando cargues los
            embeddings, vas a ver el mapa acá.
          </p>
        </>
      ) : (
        <p>Ninguna de las filas de la muestra tiene un vector que se pueda dibujar.</p>
      )}
    </MapMessage>
  );
}

interface CalculatingProps {
  sample: number | null;
  /** Hay un mapa anterior a la vista: el aviso no lo tapa. */
  small: boolean;
  onCancel: () => void;
}

function Calculating({ sample, small, onCancel }: CalculatingProps) {
  return (
    <div
      role="status"
      className={cn(
        "absolute flex items-center gap-3",
        small
          ? "left-3 top-3 rounded-md border bg-background py-1 pl-3 pr-1 text-xs"
          : "inset-0 flex-col justify-center text-muted-foreground",
      )}
    >
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
      <div className={cn(!small && "text-center")}>
        <p className={cn(!small && "text-foreground")}>Calculando el mapa…</p>
        {!small && sample !== null && (
          <p className="mt-1 text-xs">
            Ubica juntas las filas parecidas. Cuanto más grande la muestra, más tarda.
          </p>
        )}
      </div>
      {sample !== null && (
        <Button size="sm" variant={small ? "ghost" : "outline"} className="h-7" onClick={onCancel}>
          Cancelar
        </Button>
      )}
    </div>
  );
}
