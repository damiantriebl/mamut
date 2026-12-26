import { useEffect, useMemo, useRef, useState } from "react";
import { db } from "@/services/database";
import type { CellValue, Filter, QueryResult, Sort, TableRef } from "@/types/database";
import { errorToString } from "@/utils/error";
import { readStored, writeStored } from "@/utils/storage";

/** Lo máximo que devuelve el motor en una página. */
export const ALL_ROWS = 10_000;
/** Con vectores de 18 KB cada uno, diez mil filas serían cientos de MB. */
export const MAX_VECTOR_ROWS = 1000;
export const PAGE_SIZES = [50, 100, 250, MAX_VECTOR_ROWS, ALL_ROWS];
const PAGE_SIZE_KEY = "table:pageSize";
/** Antes de esto, el botón de cancelar aparecería y se iría en cada carga normal. */
const SLOW_MS = 2000;

export interface TableRequest {
  filters: Filter[];
  sort: Sort | null;
  page: number;
  pageSize: number;
}

interface Loaded {
  /** El pedido que trajo estas filas; el actual puede estar todavía en camino. */
  request: TableRequest;
  result: QueryResult;
  totalRows: number;
}

function storedPageSize() {
  const size = readStored(PAGE_SIZE_KEY, PAGE_SIZES[0]);
  return PAGE_SIZES.includes(size) ? size : PAGE_SIZES[0];
}

export function useTableData(
  { schema, name }: TableRef,
  initialFilters: Filter[],
  refreshKey: number,
  active: boolean,
  /** `null` mientras no se sabe si la tabla tiene vectores. */
  maxPageSize: number | null,
) {
  const [chosen, setChosen] = useState<TableRequest>(() => ({
    filters: initialFilters,
    sort: null,
    page: 1,
    pageSize: storedPageSize(),
  }));
  const waiting = maxPageSize === null && chosen.pageSize > MAX_VECTOR_ROWS;
  // El límite no toca lo elegido: vuelve a valer si la tabla deja de tener vectores.
  const pageSize = Math.min(chosen.pageSize, maxPageSize ?? MAX_VECTOR_ROWS);
  const request = useMemo(
    () => (pageSize === chosen.pageSize ? chosen : { ...chosen, pageSize }),
    [chosen, pageSize],
  );
  const [version, setVersion] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(true);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const runId = useRef("");
  /** Lo último que se terminó de pedir, haya salido bien o mal. */
  const settled = useRef<unknown[]>([]);

  useEffect(() => {
    // Oculta no lee: ocuparía la conexión sin que se vea qué está haciendo esperar.
    if (!active || waiting) return;
    const wanted = [request, version, refreshKey];
    if (wanted.every((value, i) => value === settled.current[i])) return;
    let current = true;
    let pending = true;
    const id = crypto.randomUUID();
    runId.current = id;
    const { filters, sort, page, pageSize } = request;
    setLoading(true);
    setSlow(false);
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    const loading = db.browse(
      {
        table: { schema, name },
        filters,
        order_by: sort?.column ?? null,
        descending: sort?.descending ?? false,
        page,
        page_size: pageSize,
      },
      id,
    );
    const finished = () => {
      pending = false;
      clearTimeout(timer);
      if (current) settled.current = wanted;
    };
    loading.then(finished, finished);
    loading.then(
      (result) => {
        if (!current) return;
        const totalRows = result.pagination?.total_rows ?? result.rows.length;
        if (result.rows.length === 0 && page > 1) {
          // La página se quedó sin filas, por ejemplo al borrar la última: ir a la última que hay.
          const lastPage = Math.max(1, Math.ceil(totalRows / pageSize));
          setChosen((r) => ({ ...r, page: Math.min(page - 1, lastPage) }));
          return;
        }
        setLoaded({ request, result, totalRows });
        setError(null);
        setLoading(false);
      },
      (reason) => {
        if (!current) return;
        setError(errorToString(reason));
        setLoading(false);
      },
    );
    return () => {
      current = false;
      clearTimeout(timer);
      // Ya nadie va a ver estas filas, y mientras se leen hacen esperar a todo lo demás.
      // Si no se pudo cortar, lo que venga después espera su turno y también se cancela.
      if (pending) db.cancel(id).catch(() => {});
    };
  }, [schema, name, request, version, refreshKey, active, waiting]);

  /** Otro filtro, orden o tamaño cambia qué filas hay en cada página: se vuelve a la primera. */
  const change = (next: Partial<TableRequest>) =>
    setChosen((r) => ({ ...r, page: 1, ...next }));

  return {
    request,
    loaded,
    loading,
    /** Tarda más de lo normal: la tabla es enorme, o la tiene bloqueada otra sesión. */
    slow: loading && slow,
    error,
    cancel: () => db.cancel(runId.current),
    reload: () => setVersion((v) => v + 1),
    setPage: (page: number) => change({ page }),
    setFilters: (filters: Filter[]) => change({ filters }),
    setPageSize: (pageSize: number) => {
      writeStored(PAGE_SIZE_KEY, pageSize);
      change({ pageSize });
    },
    /** Ascendente, descendente y sin orden. */
    toggleSort: (column: string) => {
      const { sort } = request;
      if (sort?.column !== column) change({ sort: { column, descending: false } });
      else change({ sort: sort.descending ? null : { column, descending: true } });
    },
    replaceRow: (matches: (row: CellValue[]) => boolean, updated: CellValue[]) =>
      setLoaded(
        (l) =>
          l && {
            ...l,
            result: { ...l.result, rows: l.result.rows.map((r) => (matches(r) ? updated : r)) },
          },
      ),
  };
}
