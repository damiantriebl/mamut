import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLoad } from "@/components/schema/useLoad";
import { FilterBar } from "@/components/table/FilterBar";
import { PanelError } from "@/components/table/PanelError";
import { Button } from "@/components/ui/button";
import { db } from "@/services/database";
import type { RowValues } from "@/types/database";
import type { SearchSource, VectorColumn } from "@/types/vectors";
import { isVectorType } from "@/utils/vector";
import type { SearchStart } from "../map/MapView";
import { useVectorIndexes } from "../useVectorIndexes";
import { OptionsBar, SEARCH_METRICS } from "./OptionsBar";
import { readPasted } from "./pastedVector";
import { ResultsGrid } from "./ResultsGrid";
import { Searching } from "./Searching";
import { SearchSummary } from "./SearchSummary";
import { SourceForm, type SourceKind } from "./SourceForm";
import { describeSearch } from "./summary";
import {
  describeOrigin,
  useVectorSearch,
  type Origin,
  type SearchOptions,
} from "./useVectorSearch";

export interface SearchViewProps {
  column: VectorColumn;
  refreshKey: number;
  /** Fila elegida en el mapa. Cada vez que llega un objeto nuevo, se busca desde ella. */
  start: SearchStart | null;
  /** Llamarla solo si `canOpenRow(key)`. */
  onOpenRow: (key: RowValues) => void;
  onOpenQuery: (sql: string, title?: string) => void;
}

/** `null` si falta completar algo. */
function rowSource(key: RowValues, keyColumns: string[]): SearchSource | null {
  // Sin clave primaria vale la posición física que vino del mapa o de los resultados.
  const names = keyColumns.length > 0 ? keyColumns : Object.keys(key);
  if (names.some((name) => String(key[name] ?? "").trim() === "")) return null;
  return { kind: "row", key: Object.fromEntries(names.map((name) => [name, key[name]])) };
}

export function SearchView({
  column,
  refreshKey,
  start,
  onOpenRow,
  onOpenQuery,
}: SearchViewProps): ReactNode {
  const { schema, name } = column.table;
  const version = String(refreshKey);
  const metadata = useLoad(
    useCallback(() => db.tableMetadata({ schema, name }), [schema, name]),
    version,
  );
  const target = useMemo(
    () => ({ table: { schema, name }, column: column.column }),
    [schema, name, column.column],
  );
  const indexes = useVectorIndexes(target, version);
  const search = useVectorSearch(column, refreshKey);
  const { shown, previous, searching, cancelled, error } = search;

  // Lo que no se tocó sigue a la columna: al crear un índice, se empieza a comparar.
  const [chosen, setChosen] = useState<Partial<SearchOptions>>({});
  const options: SearchOptions = {
    metric:
      indexes.data?.indexes.find((i) => i.valid && SEARCH_METRICS.includes(i.metric))?.metric ??
      "cosine",
    limit: 10,
    filters: [],
    compare: column.indexed,
    ...chosen,
  };
  const [filtering, setFiltering] = useState(false);

  const [chosenKind, setKind] = useState<SourceKind | null>(null);
  const [row, setRow] = useState<SearchStart | null>(null);
  const [text, setText] = useState("");
  const pasted = useMemo(
    // Las columnas de bits no tienen esta vista.
    () => (column.type === "bit" ? null : readPasted(text, column.type, column.dimensions)),
    [text, column.type, column.dimensions],
  );

  const keyColumns = useMemo(
    () => metadata.data?.columns.filter((c) => c.is_primary_key).map((c) => c.name) ?? null,
    [metadata.data],
  );
  const isView = column.relation === "view";
  const kind = chosenKind ?? (isView || keyColumns?.length === 0 ? "vector" : "row");

  // Hasta conocer los índices no se sabe con qué distancia conviene empezar.
  const ready = indexes.data !== undefined || indexes.error !== undefined;

  const showOrigin = ({ source, label }: Origin) => {
    setKind(source.kind);
    if (source.kind === "row") setRow({ key: source.key, label });
    else setText(source.text);
  };

  const searchFrom = (origin: Origin) => {
    // Con resultados a la vista, un índice nuevo ya no cambia la distancia elegida.
    setChosen((current) => ({ ...current, metric: options.metric }));
    void search.searchFrom(origin, options);
  };

  const searchFromRow = ({ key, label }: SearchStart) => {
    const origin: Origin = { source: { kind: "row", key }, label };
    showOrigin(origin);
    searchFrom(origin);
  };

  const change = (next: Partial<SearchOptions>) => {
    setChosen((current) => ({ ...current, ...next }));
    search.searchWith({ ...options, ...next });
  };

  const goBack = () => {
    if (!previous) return;
    showOrigin(previous.origin);
    setChosen(previous.options);
    search.back();
  };

  const attended = useRef<SearchStart | null>(null);
  const waiting = start !== null && start !== attended.current && !ready;
  useEffect(() => {
    if (!start || !ready || attended.current === start) return;
    attended.current = start;
    searchFromRow(start);
  }, [start, ready]);

  const written: SearchSource | null =
    kind === "row"
      ? row && keyColumns && rowSource(row.key, keyColumns)
      : pasted && "text" in pasted
        ? { kind: "vector", text: pasted.text }
        : null;

  const outdated = shown !== null && shown.version !== refreshKey;
  const statements = useMemo(
    () => (shown ? describeSearch(shown, column, indexes.data?.indexes, outdated) : []),
    [shown, column, indexes.data, outdated],
  );

  const pending =
    searching || waiting ? (
      <Searching
        cancelling={search.cancelling}
        onCancel={searching ? search.cancel : undefined}
      />
    ) : null;

  const notice = cancelled
    ? `Búsqueda cancelada.${shown ? " Se siguen viendo los resultados anteriores." : ""}`
    : outdated && !searching
      ? "Los datos pudieron cambiar después de esta búsqueda."
      : null;

  const again = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // "Cancelar" ya no está: con el teclado, se sigue desde el aviso.
    if (cancelled && document.activeElement === document.body) again.current?.focus();
  }, [cancelled]);

  const filterColumns =
    metadata.data?.columns
      .filter((c) => !isVectorType(c.udt_name))
      .map((c) => c.name) ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col text-sm">
      <SourceForm
        kinds={isView ? ["vector"] : ["row", "vector"]}
        kind={kind}
        onKind={setKind}
        keyColumns={keyColumns}
        rowKey={row?.key ?? null}
        onKeyValue={(key, value) =>
          setRow((current) => ({ key: { ...current?.key, [key]: value }, label: null }))
        }
        text={text}
        pasted={pasted}
        onText={setText}
        canSearch={ready && written !== null}
        searching={searching || waiting}
        onSearch={() =>
          written &&
          searchFrom({ source: written, label: kind === "row" ? (row?.label ?? null) : null })
        }
      />
      <OptionsBar
        options={options}
        onChange={change}
        canFilter={filterColumns.length > 0}
        filtering={filtering}
        onToggleFilters={() => setFiltering((open) => !open)}
      />
      <FilterBar
        columns={filterColumns}
        columnInfo={metadata.data?.columns ?? []}
        filters={options.filters}
        adding={filtering && filterColumns.length > 0}
        onChange={(filters) => change({ filters })}
      />
      {metadata.error && (
        <PanelError
          title="No se pudieron leer las columnas de la tabla. Hasta que carguen, solo se puede buscar desde un vector y sin filtros."
          message={metadata.error}
          action={{ label: "Reintentar", onClick: metadata.retry }}
        />
      )}
      {indexes.error && (
        <PanelError
          title="No se pudieron leer los índices de la columna. La búsqueda funciona igual."
          message={indexes.error}
          action={{ label: "Reintentar", onClick: indexes.retry }}
        />
      )}
      {error && (
        <PanelError
          title={
            shown
              ? "No se pudo buscar. Se siguen viendo los resultados anteriores."
              : "No se pudo buscar."
          }
          message={error}
          action={{ label: "Reintentar", onClick: () => search.searchWith(options) }}
        />
      )}
      {notice && (
        <div className="flex items-center gap-2 border-b bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
          <p role="status">{notice}</p>
          <Button
            ref={again}
            size="sm"
            variant="outline"
            className="ml-auto h-7 text-foreground"
            onClick={() => search.searchWith(options)}
          >
            Buscar de nuevo
          </Button>
        </div>
      )}
      {shown && (
        <SearchSummary
          search={shown}
          statements={statements}
          previous={previous}
          pending={pending}
          onBack={goBack}
          onOpenSql={() =>
            onOpenQuery(shown.response.sql, `Parecidas a ${describeOrigin(shown.origin)}`)
          }
        />
      )}
      <div className="min-h-0 flex-1 overflow-auto" aria-busy={searching}>
        {shown ? (
          <ResultsGrid
            response={shown.response}
            onOpenRow={onOpenRow}
            onSearchFrom={(key) => searchFromRow({ key, label: null })}
          />
        ) : pending ? (
          <div className="p-3">{pending}</div>
        ) : (
          !error && <HowToStart kind={kind} isView={isView} hasKey={keyColumns?.length !== 0} />
        )}
      </div>
    </div>
  );
}

function HowToStart({
  kind,
  isView,
  hasKey,
}: {
  kind: SourceKind;
  isView: boolean;
  hasKey: boolean;
}) {
  const paste = "Pegá un vector generado con el mismo modelo que los guardados y apretá Buscar.";
  return (
    <div className="max-w-prose space-y-2 p-3 text-sm text-muted-foreground">
      <p>
        Acá ves qué filas devuelve una búsqueda por similitud, a qué distancia están y si el índice
        se saltea alguna.
      </p>
      <p>
        {isView
          ? `Esto es una vista y sus filas no se pueden ubicar una por una. ${paste}`
          : !hasKey
            ? "La tabla no tiene clave primaria. Elegí un punto en el Mapa para partir de una fila, o pegá un vector generado con el mismo modelo que los guardados y apretá Buscar."
            : kind === "row"
              ? "Escribí la clave de una fila que conozcas y apretá Buscar: las primeras deberían hablar de lo mismo. También podés elegir un punto en el Mapa."
              : paste}
      </p>
    </div>
  );
}
