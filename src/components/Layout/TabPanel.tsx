import { memo, useRef } from "react";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { QueryPanel } from "@/components/query/QueryPanel";
import { TableView } from "@/components/table/TableView";
import type { Tab } from "@/hooks/useTabManager";
import type { Environment } from "@/types/connection";
import type { Filter, QueryResult, TableRef } from "@/types/database";
import { panelId, tabId } from "./TabStrip";

interface TabPanelProps {
  tab: Tab;
  active: boolean;
  connectionKey: string;
  environment: Environment | null;
  refreshKey: number;
  onOpenTable: (table: TableRef, filters: Filter[]) => void;
  onSqlChange: (id: string, sql: string) => void;
  onExecuted: (result: QueryResult | null) => void;
}

/** `memo`: escribir en una consulta no tiene que redibujar las grillas de las demás. */
export const TabPanel = memo(function TabPanel({
  tab,
  active,
  connectionKey,
  environment,
  refreshKey,
  onOpenTable,
  onSqlChange,
  onExecuted,
}: TabPanelProps) {
  // Una tabla oculta se entera recién al mostrarse: pueden ser muchas, con miles de filas.
  const seenRefresh = useRef(refreshKey);
  if (active) seenRefresh.current = refreshKey;

  return (
    <div
      role="tabpanel"
      id={panelId(tab.id)}
      aria-labelledby={tabId(tab.id)}
      hidden={!active}
      className="absolute inset-0"
    >
      <ErrorBoundary name={tab.title}>
        {tab.kind === "table" ? (
          <TableView
            table={tab.table}
            isView={tab.isView}
            initialFilters={tab.filters}
            environment={environment}
            active={active}
            refreshKey={seenRefresh.current}
            onOpenTable={onOpenTable}
          />
        ) : (
          <QueryPanel
            sql={tab.sql}
            onSqlChange={(sql) => onSqlChange(tab.id, sql)}
            connectionKey={connectionKey}
            environment={environment}
            onExecuted={onExecuted}
          />
        )}
      </ErrorBoundary>
    </div>
  );
});
