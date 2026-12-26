import { useEffect, useState } from "react";
import type { Filter, TableRef } from "@/types/database";
import { hasSecret } from "@/utils/sqlSecrets";
import { readStored, writeStored } from "@/utils/storage";

export interface TableTab {
  id: string;
  kind: "table";
  title: string;
  table: TableRef;
  isView: boolean;
  filters: Filter[];
}

export interface QueryTab {
  id: string;
  kind: "query";
  title: string;
  sql: string;
}

/** Análisis de una columna de pgvector. */
export interface VectorTab {
  id: string;
  kind: "vectors";
  title: string;
  table: TableRef;
  column: string;
}

export type Tab = TableTab | QueryTab | VectorTab;

interface State {
  tabs: Tab[];
  activeId: string | null;
}

const newId = () => crypto.randomUUID();

function nextQueryTitle(tabs: Tab[]) {
  const used = tabs.map((t) => Number(/^Consulta (\d+)$/.exec(t.title)?.[1] ?? 0));
  return `Consulta ${Math.max(0, ...used) + 1}`;
}

/**
 * Pestañas de una conexión. Entre sesiones se recuerdan las consultas, salvo las que
 * tienen una contraseña escrita; las tablas se vuelven a abrir.
 */
export function useTabManager(connectionKey: string) {
  const storageKey = `tabs:${connectionKey}`;
  const [state, setState] = useState<State>(() => {
    const tabs = readStored<QueryTab[]>(storageKey, []);
    return { tabs, activeId: tabs[0]?.id ?? null };
  });

  useEffect(() => {
    writeStored(
      storageKey,
      state.tabs.filter((t) => t.kind === "query" && !hasSecret(t.sql)),
    );
  }, [storageKey, state.tabs]);

  const add = (create: (tabs: Tab[]) => Tab) =>
    setState((s) => {
      const tab = create(s.tabs);
      return { tabs: [...s.tabs, tab], activeId: tab.id };
    });

  return {
    tabs: state.tabs,
    activeId: state.activeId,

    activate: (id: string) => setState((s) => ({ ...s, activeId: id })),

    /**
     * Vuelve a la pestaña si la tabla ya está abierta. Con filtros abre siempre otra: en la
     * que ya está se pudieron cambiar, y mostraría filas distintas de las pedidas.
     */
    openTable: (table: TableRef, options: { filters?: Filter[]; isView?: boolean } = {}) => {
      const filters = options.filters ?? [];
      setState((s) => {
        const open = s.tabs.find(
          (t) =>
            filters.length === 0 &&
            t.kind === "table" &&
            t.table.schema === table.schema &&
            t.table.name === table.name &&
            t.filters.length === 0,
        );
        if (open) return { ...s, activeId: open.id };
        const tab: TableTab = {
          id: newId(),
          kind: "table",
          title: table.name,
          table: { schema: table.schema, name: table.name },
          isView: options.isView ?? false,
          filters,
        };
        return { tabs: [...s.tabs, tab], activeId: tab.id };
      });
    },

    /** Una sola pestaña por columna: vuelve a la que ya está, con su mapa hecho. */
    openVectors: ({ schema, name }: TableRef, column: string) =>
      setState((s) => {
        const open = s.tabs.find(
          (t) =>
            t.kind === "vectors" &&
            t.table.schema === schema &&
            t.table.name === name &&
            t.column === column,
        );
        if (open) return { ...s, activeId: open.id };
        const tab: VectorTab = {
          id: newId(),
          kind: "vectors",
          title: `${name}.${column}`,
          table: { schema, name },
          column,
        };
        return { tabs: [...s.tabs, tab], activeId: tab.id };
      }),

    openQuery: (sql = "", title?: string) =>
      add((tabs) => ({ id: newId(), kind: "query", title: title ?? nextQueryTitle(tabs), sql })),

    updateSql: (id: string, sql: string) =>
      setState((s) => ({
        ...s,
        tabs: s.tabs.map((t) => (t.id === id && t.kind === "query" ? { ...t, sql } : t)),
      })),

    close: (id: string) =>
      setState((s) => {
        const index = s.tabs.findIndex((t) => t.id === id);
        const tabs = s.tabs.filter((t) => t.id !== id);
        const neighbour = tabs[index] ?? tabs[index - 1];
        return { tabs, activeId: s.activeId === id ? (neighbour?.id ?? null) : s.activeId };
      }),
  };
}
