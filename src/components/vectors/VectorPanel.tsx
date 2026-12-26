import { useCallback, useMemo, useState } from "react";
import { useLoad } from "@/components/schema/useLoad";
import { PanelError } from "@/components/table/PanelError";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { db } from "@/services/database";
import type { Environment } from "@/types/connection";
import type { Filter, RowValues, TableRef } from "@/types/database";
import type { VectorTarget } from "@/types/vectors";
import { HealthView } from "./health/HealthView";
import { MapView, type SearchStart } from "./map/MapView";
import { keyFilters } from "./rows";
import { SearchView } from "./search/SearchView";

export interface VectorPanelProps {
  connectionKey: string;
  target: VectorTarget;
  environment: Environment | null;
  /** Al cambiar, otra pestaña o una importación pudo modificar los datos. */
  refreshKey: number;
  onOpenTable: (table: TableRef, filters: Filter[]) => void;
  onOpenQuery: (sql: string, title?: string) => void;
  onStructureChanged: () => void;
}

type View = "map" | "search" | "health";

const VIEWS: { value: View; label: string }[] = [
  { value: "map", label: "Mapa" },
  { value: "search", label: "Buscar" },
  { value: "health", label: "Calidad e índices" },
];

export function VectorPanel({
  connectionKey,
  target,
  environment,
  refreshKey,
  onOpenTable,
  onOpenQuery,
  onStructureChanged,
}: VectorPanelProps) {
  const { schema, name } = target.table;
  const overview = useLoad(db.vectorColumns, String(refreshKey));
  const found = overview.data?.columns.find(
    (c) => c.table.schema === schema && c.table.name === name && c.column === target.column,
  );
  // Mismo objeto mientras no cambie nada: las vistas lo usan como dependencia.
  const identity = JSON.stringify(found);
  const column = useMemo(() => found, [identity]);
  const extension = overview.data?.extension ?? null;

  const [chosen, setChosen] = useState<View | null>(null);
  const [opened, setOpened] = useState<ReadonlySet<View>>(new Set());
  const [start, setStart] = useState<SearchStart | null>(null);

  // Los bits solo tienen índices: no hay un mapa ni normas que mostrar.
  const views = column?.type === "bit" ? VIEWS.filter((v) => v.value === "health") : VIEWS;
  const view = chosen ?? views[0].value;

  const show = (next: View) => {
    setOpened((current) => new Set(current).add(view).add(next));
    setChosen(next);
  };

  const openRow = useCallback(
    (key: RowValues) => onOpenTable({ schema, name }, keyFilters(key)),
    [onOpenTable, schema, name],
  );
  const search = (from: SearchStart) => {
    setStart(from);
    show("search");
  };

  return (
    <div className="flex h-full min-h-0 flex-col text-sm">
      <div className="flex items-baseline gap-2 border-b px-3 py-2">
        <h2 className="min-w-0 truncate font-mono text-sm">
          <span className="text-muted-foreground">
            {schema}.{name}.
          </span>
          <span className="font-semibold">{target.column}</span>
        </h2>
        {column && extension && (
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {column.type}
            {column.dimensions === null ? " sin dimensión fija" : `(${column.dimensions})`} · pgvector{" "}
            {extension.version}
          </span>
        )}
      </div>
      {overview.error && (
        <PanelError
          title="No se pudo leer la columna."
          message={overview.error}
          action={{ label: "Reintentar", onClick: overview.retry }}
        />
      )}
      {!overview.data && overview.loading && (
        <p className="p-3 text-xs text-muted-foreground">Cargando…</p>
      )}
      {overview.data && !column && (
        <p role="status" className="p-3 text-sm text-muted-foreground">
          {extension
            ? "Esta columna ya no existe o dejó de ser vectorial."
            : "Esta base no tiene instalada la extensión pgvector."}
        </p>
      )}
      {column && extension && (
        <Tabs
          value={view}
          onValueChange={(next) => show(next as View)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <TabsList className="mx-3 mt-2 h-8 self-start">
            {views.map(({ value, label }) => (
              <TabsTrigger key={value} value={value} className="h-6 text-xs">
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
          {views.map(({ value }) => (
            // Una vez abierta queda montada: volver al mapa no lo calcula de nuevo.
            <TabsContent
              key={value}
              value={value}
              forceMount={value === view || opened.has(value) ? true : undefined}
              hidden={value !== view}
              className="mt-2 min-h-0 flex-1 border-t"
            >
              {value === "map" ? (
                <MapView
                  column={column}
                  refreshKey={refreshKey}
                  onOpenRow={openRow}
                  onSearch={search}
                />
              ) : value === "search" ? (
                <SearchView
                  column={column}
                  refreshKey={refreshKey}
                  start={start}
                  onOpenRow={openRow}
                  onOpenQuery={onOpenQuery}
                />
              ) : (
                <HealthView
                  connectionKey={connectionKey}
                  column={column}
                  extensionVersion={extension.version}
                  environment={environment}
                  refreshKey={refreshKey}
                  onOpenRow={openRow}
                  onOpenQuery={onOpenQuery}
                  onStructureChanged={onStructureChanged}
                />
              )}
            </TabsContent>
          ))}
        </Tabs>
      )}
    </div>
  );
}
