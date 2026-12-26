import { memo, useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Plus, Table2 } from "lucide-react";
import { useConfirm } from "@/components/ConfirmDialog";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { SchemaExplorer } from "@/components/schema/SchemaExplorer";
import { Button } from "@/components/ui/button";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { useTabManager } from "@/hooks/useTabManager";
import type { ConnectionStatus } from "@/types/connection";
import type { Filter, TableRef } from "@/types/database";
import { readStored, writeStored } from "@/utils/storage";
import { ConnectionLost } from "./ConnectionLost";
import { connectionKey } from "./connectionIdentity";
import { Sidebar, SIDEBAR_ID } from "./Sidebar";
import { TabPanel } from "./TabPanel";
import { TabStrip } from "./TabStrip";
import { useSession } from "./useSession";
import { whenNoDialog } from "./whenNoDialog";
import { WorkspaceHeader } from "./WorkspaceHeader";

const VISIBLE_KEY = "sidebar:visible";

/** Escribir en una consulta redibuja el área; el explorador puede tener miles de nodos. */
const Explorer = memo(SchemaExplorer);

interface WorkspaceProps {
  /** Con la que se abrió: nombre, entorno y destino no cambian mientras está montada. */
  connection: ConnectionStatus;
  onDisconnected: () => void;
  /** Al cerrarse el área, avisa que ya no hay ninguna abierta. */
  onTransactionChange: (open: boolean) => void;
  onHelp: () => void;
}

export function Workspace({
  connection,
  onDisconnected,
  onTransactionChange,
  onHelp,
}: WorkspaceProps) {
  const key = connectionKey(connection);
  const { environment, profileId } = connection;
  const confirm = useConfirm();
  const session = useSession(connection, onDisconnected);
  const { inTransaction } = session;
  useEffect(() => {
    onTransactionChange(inTransaction);
    return () => onTransactionChange(false);
  }, [inTransaction, onTransactionChange]);

  const [sidebarVisible, setSidebarVisible] = useState(() => readStored(VISIBLE_KEY, true));
  useEffect(() => writeStored(VISIBLE_KEY, sidebarVisible), [sidebarVisible]);

  const manager = useTabManager(key);
  const { tabs, activeId } = manager;
  // Las funciones de `useTabManager` son nuevas en cada dibujo; estas no cambian,
  // y por eso `memo` sirve en los paneles.
  const latest = useRef(manager);
  latest.current = manager;
  const openTable = useCallback(
    (table: TableRef, options: { isView: boolean }) => latest.current.openTable(table, options),
    [],
  );
  const openFiltered = useCallback(
    (table: TableRef, filters: Filter[]) => latest.current.openTable(table, { filters }),
    [],
  );
  const openVectors = useCallback(
    (table: TableRef, column: string) => latest.current.openVectors(table, column),
    [],
  );
  const openQuery = useCallback(
    (sql?: string, title?: string) => latest.current.openQuery(sql, title),
    [],
  );
  const updateSql = useCallback(
    (id: string, sql: string) => latest.current.updateSql(id, sql),
    [],
  );

  const closeTab = async (id: string | null) => {
    const tab = tabs.find((t) => t.id === id);
    if (!tab) return false;
    if (tab.kind === "query" && tab.sql.trim()) {
      const accepted = await confirm({
        title: `Cerrar «${tab.title}»`,
        description: "El texto de la consulta se pierde. Si está en curso, se cancela.",
        detail: tab.sql,
        confirmLabel: "Cerrar consulta",
        destructive: true,
      });
      if (!accepted) return false;
    }
    latest.current.close(tab.id);
    return true;
  };

  const cycle = (step: number) => {
    if (tabs.length === 0) return;
    const index = tabs.findIndex((t) => t.id === activeId);
    manager.activate(tabs[(index + step + tabs.length) % tabs.length].id);
  };

  const toggleSidebar = () => setSidebarVisible((visible) => !visible);

  const pickTable = () => {
    // Si estaba oculto, recién se puede enfocar después de dibujarlo.
    flushSync(() => setSidebarVisible(true));
    document.querySelector<HTMLElement>(`#${SIDEBAR_ID} :is(input, button)`)?.focus();
  };

  useKeyboardShortcuts([
    { keys: "ctrl+t", action: whenNoDialog(() => openQuery()) },
    { keys: "ctrl+w", action: whenNoDialog(() => void closeTab(activeId)) },
    { keys: "ctrl+tab", action: whenNoDialog(() => cycle(1)) },
    { keys: "ctrl+shift+tab", action: whenNoDialog(() => cycle(-1)) },
    { keys: "ctrl+b", action: whenNoDialog(toggleSidebar) },
  ]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <WorkspaceHeader
        connection={connection}
        inTransaction={inTransaction}
        busy={session.busy}
        sidebarVisible={sidebarVisible}
        onToggleSidebar={toggleSidebar}
        onCommit={session.commit}
        onRollback={session.rollback}
        onDisconnect={session.disconnect}
        onHelp={onHelp}
      />
      {!session.connected && (
        <ConnectionLost
          onReconnect={profileId === null ? null : () => session.reconnect(profileId)}
          onChoose={onDisconnected}
        />
      )}
      <div className="flex min-h-0 flex-1">
        <Sidebar visible={sidebarVisible}>
          <ErrorBoundary name="El explorador">
            <Explorer
              connectionKey={key}
              environment={environment}
              refreshKey={session.refreshKey}
              onOpenTable={openTable}
              onOpenQuery={openQuery}
              onOpenVectors={openVectors}
              onImported={session.handleImported}
            />
          </ErrorBoundary>
        </Sidebar>
        <main className="flex min-w-0 flex-1 flex-col">
          <TabStrip
            tabs={tabs}
            activeId={activeId}
            onActivate={manager.activate}
            onClose={closeTab}
            onNewQuery={() => openQuery()}
          />
          <div className="relative min-h-0 flex-1">
            {tabs.map((tab) => (
              <TabPanel
                key={tab.id}
                tab={tab}
                active={tab.id === activeId}
                connectionKey={key}
                environment={environment}
                refreshKey={session.refreshKey}
                onOpenTable={openFiltered}
                onOpenVectors={openVectors}
                onOpenQuery={openQuery}
                onStructureChanged={session.handleImported}
                onSqlChange={updateSql}
                onExecuted={session.handleExecuted}
              />
            ))}
            {tabs.length === 0 && (
              <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                <p className="text-muted-foreground">No hay nada abierto.</p>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={pickTable}>
                    <Table2 aria-hidden />
                    Elegir una tabla
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => openQuery()}>
                    <Plus aria-hidden />
                    Nueva consulta
                  </Button>
                </div>
              </div>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
