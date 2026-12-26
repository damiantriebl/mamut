import { useMemo, useState } from "react";
import { FileCode2, MoreHorizontal, RefreshCw, Search, Upload } from "lucide-react";
import { ExportDialog } from "@/components/files/ExportDialog";
import { ImportDialog } from "@/components/files/ImportDialog";
import { useSqlImport } from "@/components/files/useSqlImport";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useWriteGuard } from "@/hooks/useWriteGuard";
import { cn } from "@/lib/utils";
import { db } from "@/services/database";
import type { Environment } from "@/types/connection";
import type { IndexInfo, TableRef } from "@/types/database";
import { errorToString } from "@/utils/error";
import type { ExplorerActions } from "./actions";
import { CreateIndexDialog } from "./CreateIndexDialog";
import { ProceduresSection } from "./ProceduresSection";
import { matches } from "./search";
import { LoadError } from "./Section";
import { StatisticsFooter } from "./StatisticsFooter";
import { TablesSection } from "./TablesSection";
import { Tree } from "./Tree";
import { useFavorites } from "./useFavorites";
import { rememberByTable, useLoad } from "./useLoad";
import { useOpenNodes } from "./useOpenNodes";
import { groupByTable } from "./vectors";
import { ViewsSection } from "./ViewsSection";

export interface SchemaExplorerProps {
  /** Identifica las favoritas de esta conexión. */
  connectionKey: string;
  environment: Environment | null;
  /** Al cambiar, se vuelve a leer la estructura. */
  refreshKey: number;
  onOpenTable: (table: TableRef, options: { isView: boolean }) => void;
  onOpenQuery: (sql: string, title?: string) => void;
  /** Abre el análisis de una columna de pgvector. */
  onOpenVectors: (table: TableRef, column: string) => void;
  /** Un archivo SQL pudo cambiar estructura y datos. Quien lo recibe cambia `refreshKey`. */
  onImported: () => void;
}

/** Con otra conexión se empieza de cero: nada de lo leído ni desplegado vale. */
export function SchemaExplorer(props: SchemaExplorerProps) {
  return <Explorer key={props.connectionKey} {...props} />;
}

function Explorer({
  connectionKey,
  environment,
  refreshKey,
  onOpenTable,
  onOpenQuery,
  onOpenVectors,
  onImported,
}: SchemaExplorerProps) {
  const { addToast } = useToast();
  const guard = useWriteGuard(environment);
  const [refreshes, setRefreshes] = useState(0);
  const refresh = () => setRefreshes((n) => n + 1);
  const version = `${refreshKey}.${refreshes}`;

  const tables = useLoad(db.tables, version);
  const views = useLoad(db.views, version);
  const procedures = useLoad(db.procedures, version);
  const statistics = useLoad(db.statistics, version);
  const overview = useLoad(db.vectorColumns, version);
  const vectors = useMemo(() => groupByTable(overview.data?.columns ?? []), [overview.data]);
  const loaders = useMemo(
    () => ({
      metadata: rememberByTable(db.tableMetadata),
      indexes: rememberByTable(db.tableIndexes),
    }),
    // Con cada versión se olvida lo leído de cada tabla.
    [version],
  );

  const [searchText, setSearchText] = useState("");
  const search = searchText.trim();
  const nodes = useOpenNodes(search);
  const favorites = useFavorites(connectionKey);
  const sqlImport = useSqlImport(environment, onImported);
  const [exporting, setExporting] = useState<TableRef | null>(null);
  const [indexing, setIndexing] = useState<TableRef | null>(null);

  const copyName = async (name: string) => {
    try {
      await navigator.clipboard.writeText(name);
      addToast({ type: "success", message: `Se copió ${name}.`, duration: 2000 });
    } catch (reason) {
      addToast({ type: "error", title: "No se pudo copiar", message: errorToString(reason) });
    }
  };

  const dropIndex = async (index: IndexInfo) => {
    const accepted = await guard({
      title: `Borrar el índice ${index.name}`,
      description:
        "Las consultas que lo usan pueden volverse más lentas. Para volver a crearlo hace falta esta definición:",
      detail: index.definition,
      confirmLabel: "Borrar índice",
      destructive: true,
      always: true,
    });
    if (!accepted) return;
    try {
      await db.dropIndex(index.schema_name, index.name);
      addToast({ type: "success", message: `Se borró el índice ${index.name}.` });
      refresh();
    } catch (reason) {
      addToast({
        type: "error",
        title: `No se pudo borrar el índice ${index.name}`,
        message: errorToString(reason),
        duration: 10000,
      });
    }
  };

  const actions: ExplorerActions = {
    openTable: ({ schema, name }, options) => onOpenTable({ schema, name }, options),
    openQuery: onOpenQuery,
    openVectors: ({ schema, name }, column) => onOpenVectors({ schema, name }, column),
    copyName,
    exportTable: ({ schema, name }) => setExporting({ schema, name }),
    createIndex: ({ schema, name }) => setIndexing({ schema, name }),
    dropIndex,
  };

  const lists = [tables, views, procedures];
  const loading = lists.some((l) => l.loading);
  const nothingFound =
    search !== "" &&
    lists.every((l) => l.data && !l.error && !l.data.some((item) => matches(item, search)));

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col bg-card text-sm">
      <div className="flex items-center gap-1 border-b px-2 py-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2 top-2 h-4 w-4 text-muted-foreground" />
          <Input
            type="search"
            aria-label="Buscar en la estructura"
            placeholder="Buscar"
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
            className="h-8 pl-8 pr-2"
          />
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 shrink-0"
          aria-label="Actualizar la estructura"
          title="Actualizar la estructura"
          onClick={refresh}
        >
          <RefreshCw className={cn(loading && "animate-spin")} />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 shrink-0"
              aria-label="Más acciones"
              title="Más acciones"
            >
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => onOpenQuery("")}>
              <FileCode2 className="h-4 w-4" />
              Nueva consulta
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={sqlImport.start}>
              <Upload className="h-4 w-4" />
              Importar SQL…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {nothingFound && (
        <p role="status" className="px-3 py-2 text-xs text-muted-foreground">
          Nada coincide con «{search}».
        </p>
      )}
      <Tree label="Estructura de la base">
        <TablesSection
          loaded={tables}
          search={search}
          nodes={nodes}
          favorites={favorites}
          loaders={loaders}
          vectors={vectors}
          actions={actions}
        />
        <ViewsSection
          loaded={views}
          search={search}
          nodes={nodes}
          vectors={vectors}
          actions={actions}
        />
        <ProceduresSection loaded={procedures} search={search} nodes={nodes} actions={actions} />
      </Tree>
      {overview.error && (
        <LoadError
          message="No se pudo saber qué tablas tienen vectores. Lo demás funciona igual."
          loaded={overview}
        />
      )}
      <StatisticsFooter loaded={statistics} />

      {exporting && (
        <ExportDialog
          open
          onOpenChange={(open) => !open && setExporting(null)}
          source={{ kind: "table", table: exporting, filters: [] }}
        />
      )}
      {indexing && (
        <CreateIndexDialog
          table={indexing}
          environment={environment}
          loadMetadata={loaders.metadata}
          onClose={() => setIndexing(null)}
          onCreated={refresh}
        />
      )}
      <ImportDialog
        state={sqlImport.state}
        onClose={sqlImport.close}
        onRetry={sqlImport.start}
      />
    </div>
  );
}
