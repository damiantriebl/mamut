import { ArrowUpRight, Trash2 } from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type SyntheticEvent,
} from "react";
import { ExportDialog } from "@/components/files/ExportDialog";
import { useToast } from "@/components/Toast";
import { useWriteGuard } from "@/hooks/useWriteGuard";
import { db } from "@/services/database";
import type { Environment } from "@/types/connection";
import type { CellValue, Filter, TableRef } from "@/types/database";
import { errorToString } from "@/utils/error";
import { formatNumber, plural } from "@/utils/format";
import { isVectorType } from "@/utils/vector";
import { CellButton } from "./CellButton";
import { cellContent } from "./cellContent";
import { CellEditor } from "./CellEditor";
import { CellText } from "./CellText";
import { ColumnHint } from "./ColumnHint";
import { isWritable } from "./columns";
import { DataGrid, type GridCell } from "./DataGrid";
import { FilterBar } from "./FilterBar";
import { isNumeric } from "./gridLayout";
import { isCell, positionOf } from "./gridPosition";
import { InsertRowDialog } from "./InsertRowDialog";
import { Paginator } from "./Paginator";
import { PanelError } from "./PanelError";
import { describeValues, isSameKey, referencesFrom, rowKey, type Reference } from "./rowKey";
import { TableToolbar } from "./TableToolbar";
import { useCellEditing } from "./useCellEditing";
import { ALL_ROWS, MAX_VECTOR_ROWS, useTableData } from "./useTableData";
import { useTableMetadata } from "./useTableMetadata";

export interface TableViewProps {
  table: TableRef;
  isView: boolean;
  initialFilters: Filter[];
  environment: Environment | null;
  /** Su pestaña está a la vista. */
  active: boolean;
  /**
   * Al cambiar, se vuelven a leer los datos: otra pestaña, una importación o un ROLLBACK
   * pudo modificarlos.
   */
  refreshKey: number;
  /** Abre otra tabla ya filtrada, por ejemplo al seguir una clave foránea. */
  onOpenTable: (table: TableRef, filters: Filter[]) => void;
  /** Abre el análisis de una columna de pgvector. */
  onOpenVectors: (table: TableRef, column: string) => void;
}

export function TableView(props: TableViewProps) {
  const { table, initialFilters } = props;
  // Con otra tabla, o la misma abierta con otros filtros, todo el estado empieza de nuevo.
  return (
    <TablePanel key={JSON.stringify([table.schema, table.name, initialFilters])} {...props} />
  );
}

const NO_ROWS: CellValue[][] = [];
const NO_COLUMNS: string[] = [];

function TablePanel({
  table,
  isView,
  initialFilters,
  environment,
  active,
  refreshKey,
  onOpenTable,
  onOpenVectors,
}: TableViewProps) {
  const {
    metadata,
    error: metadataError,
    reload: reloadMetadata,
  } = useTableMetadata(table, refreshKey);
  const vectorColumns = (metadata?.columns ?? [])
    .filter((c) => isVectorType(c.udt_name))
    .map((c) => c.name);
  // Si no se pudo saber qué columnas hay, puede haber vectores: se pide lo que siempre entra.
  const isLimited = metadata ? vectorColumns.length > 0 : metadataError !== null;
  const maxPageSize = isLimited ? MAX_VECTOR_ROWS : metadata ? ALL_ROWS : null;
  const data = useTableData(table, initialFilters, refreshKey, active, maxPageSize);
  const { request, loaded, replaceRow } = data;
  const guard = useWriteGuard(environment);
  const { addToast } = useToast();
  const gridArea = useRef<HTMLDivElement>(null);
  const [addingFilter, setAddingFilter] = useState(false);
  const [inserting, setInserting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const rows = loaded?.result.rows ?? NO_ROWS;
  const columns = loaded?.result.columns ?? NO_COLUMNS;
  const columnTypes = loaded?.result.column_types ?? NO_COLUMNS;

  const hasPrimaryKey = metadata?.columns.some((c) => c.is_primary_key) ?? false;
  // Si la estructura llegó antes que los datos, a las filas les puede faltar parte de la clave.
  const rowsAreStale =
    loaded !== null &&
    (metadata?.columns.some((c) => c.is_primary_key && !columns.includes(c.name)) ?? false);
  const canWrite = !isView && hasPrimaryKey && !rowsAreStale;
  const readOnlyReason = isView
    ? "Solo lectura: es una vista. Sus datos se modifican en las tablas de origen."
    : metadata && !hasPrimaryKey
      ? "Solo lectura: la tabla no tiene clave primaria, así que no hay forma segura de ubicar una fila."
      : rowsAreStale
        ? "Solo lectura: cambió la clave primaria de la tabla. Actualizá para ver los datos nuevos y poder editar."
        : null;

  const reloadAll = () => {
    data.reload();
    reloadMetadata();
  };

  const cancelLoading = () =>
    data.cancel().catch((reason) =>
      addToast({
        type: "error",
        title: "No se pudo cancelar la carga",
        message: errorToString(reason),
      }),
    );

  const cellEditing = useCellEditing({
    table,
    environment,
    onSaved: (key, updated) =>
      replaceRow((row) => isSameKey(rowKey(row, columns, metadata!), key), updated),
    onMissing: () => {
      addToast({
        type: "warning",
        title: "No se guardó el cambio",
        message: "La fila ya no existe. Se volvieron a cargar los datos.",
      });
      data.reload();
    },
  });
  const { editing } = cellEditing;

  // Por clave y no por posición: al recargar, la fila puede quedar en otro lugar.
  const editingRow = useMemo(
    () =>
      editing && metadata
        ? rows.findIndex((row) => isSameKey(rowKey(row, columns, metadata), editing.key))
        : -1,
    [editing, metadata, rows, columns],
  );

  const loadedRequest = loaded?.request;
  useEffect(() => {
    const grid = gridArea.current?.querySelector("[role=grid]");
    if (grid) grid.scrollTop = 0;
  }, [loadedRequest]);

  const focusGrid = () =>
    gridArea.current
      ?.querySelector<HTMLElement>("[role=grid] [tabindex='0']")
      ?.focus({ preventScroll: true });

  // Si la fila borrada era la última, el foco se fue con ella: pasa a la que quedó.
  const deletedRow = useRef(false);
  useEffect(() => {
    if (deletedRow.current && document.activeElement === document.body) focusGrid();
    deletedRow.current = false;
  }, [rows]);

  /** Doble clic o Enter edita. Si la celda no se puede editar, la grilla muestra el valor. */
  const startEditing = (event: SyntheticEvent) => {
    const target = event.target as Element;
    if (!canWrite || target.closest("button, [data-editor]")) return;
    const position = positionOf(target);
    const row = position && rows[position.row];
    const column = position && metadata?.columns.find((c) => c.name === columns[position.column]);
    const key = row && metadata && rowKey(row, columns, metadata);
    if (!key || !column || !isWritable(column)) return;
    event.preventDefault();
    event.stopPropagation();
    cellEditing.start(key, column, row[position.column]);
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && isCell(event.target)) startEditing(event);
  };

  const deleteRow = async (row: CellValue[]) => {
    const key = metadata && rowKey(row, columns, metadata);
    if (!key) return;
    setDeleteError(null);
    const accepted = await guard({
      title: `Borrar 1 fila de ${table.name}`,
      description: "No se puede deshacer.",
      detail: describeValues(key),
      confirmLabel: "Borrar",
      always: true,
      destructive: true,
    });
    // El diálogo devuelve el foco al botón de borrar, que solo se ve si su fila tiene el foco.
    focusGrid();
    if (!accepted) return;
    try {
      const deleted = await db.deleteRow(table, key);
      addToast(
        deleted > 0
          ? { type: "success", message: `Se borró ${plural(deleted, "fila")} de ${table.name}.` }
          : { type: "warning", message: "La fila ya no existía. Se volvieron a cargar los datos." },
      );
      deletedRow.current = true;
      data.reload();
    } catch (reason) {
      setDeleteError(errorToString(reason));
    }
  };

  const followReference = ({ foreignKey, values }: Reference) =>
    onOpenTable(
      { schema: foreignKey.referenced_schema, name: foreignKey.referenced_table },
      Object.entries(values).map(([column, value]) => ({
        column,
        operator: "=",
        value: String(value),
      })),
    );

  const renderCell = ({ row, column, value }: GridCell) => {
    const name = columns[column];
    const isEditing = row === editingRow && name === editing?.column.name;
    const references = metadata
      ? referencesFrom(name, rows[row], columns, metadata.foreign_keys)
      : [];
    if (!isEditing && references.length === 0) return undefined;
    return (
      <>
        <CellText
          value={cellContent(rows[row], column, columnTypes[column])}
          alignRight={isNumeric(columnTypes[column], value)}
        />
        {references.map((reference) => (
          <CellButton
            key={reference.foreignKey.name}
            icon={ArrowUpRight}
            label={`Ir a ${reference.foreignKey.referenced_schema}.${reference.foreignKey.referenced_table}`}
            onClick={() => followReference(reference)}
          />
        ))}
        {isEditing && (
          <CellEditor
            key={name}
            editing={editing}
            busy={cellEditing.busy}
            error={cellEditing.error}
            onSave={cellEditing.save}
            onCancel={cellEditing.cancel}
          />
        )}
      </>
    );
  };

  const rowActions = (row: number) => (
    <CellButton icon={Trash2} label="Borrar fila" onClick={() => void deleteRow(rows[row])} />
  );

  const firstRow = loaded ? (loaded.request.page - 1) * loaded.request.pageSize : 0;

  return (
    <div className="flex h-full min-h-0 flex-col text-sm">
      <TableToolbar
        table={table}
        totalRows={loaded?.totalRows ?? null}
        isFiltered={(loaded?.request.filters.length ?? 0) > 0}
        loading={data.loading}
        addingFilter={addingFilter}
        canInsert={canWrite}
        vectorColumns={vectorColumns}
        onOpenVectors={(column) => onOpenVectors(table, column)}
        onToggleFilters={() => setAddingFilter((open) => !open)}
        onInsert={() => setInserting(true)}
        onExport={() => setExporting(true)}
        onReload={reloadAll}
        onCancel={data.slow ? cancelLoading : undefined}
      />
      <FilterBar
        columns={columns}
        columnInfo={metadata?.columns ?? []}
        filters={request.filters}
        adding={addingFilter && loaded !== null}
        onChange={data.setFilters}
      />
      {readOnlyReason && (
        <p className="border-b bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
          {readOnlyReason}
        </p>
      )}
      {data.error && (
        <PanelError
          title={
            loaded
              ? "No se pudieron cargar los datos. Se siguen viendo los anteriores."
              : "No se pudieron cargar los datos."
          }
          message={data.error}
          action={{ label: "Reintentar", onClick: reloadAll }}
        />
      )}
      {metadataError && (
        <PanelError
          title={
            metadata
              ? "No se pudo volver a leer la estructura de la tabla."
              : "No se pudo leer la estructura de la tabla. Hasta que cargue, no se puede editar."
          }
          message={metadataError}
          action={{ label: "Reintentar", onClick: reloadMetadata }}
        />
      )}
      {editing && editingRow < 0 && cellEditing.error && (
        <PanelError
          title={`No se guardó el cambio en ${editing.column.name}, de una fila que ya no está a la vista (${describeValues(editing.key).replace(/\n/g, ", ")}).`}
          message={cellEditing.error}
          action={{ label: "Descartar el cambio", onClick: cellEditing.cancel }}
        />
      )}
      {deleteError && (
        <PanelError
          title="No se pudo borrar la fila."
          message={deleteError}
          action={{ label: "Descartar", onClick: () => setDeleteError(null) }}
        />
      )}
      <div
        ref={gridArea}
        className="min-h-0 flex-1"
        aria-busy={data.loading}
        onDoubleClickCapture={startEditing}
        onKeyDownCapture={handleKeyDown}
      >
        {loaded ? (
          <DataGrid
            columns={columns}
            columnTypes={columnTypes}
            rows={rows}
            sort={request.sort}
            onSort={data.toggleSort}
            renderCell={renderCell}
            renderColumnHint={
              metadata ? (name) => <ColumnHint name={name} metadata={metadata} /> : undefined
            }
            rowActions={canWrite ? rowActions : undefined}
            emptyMessage={
              loaded.request.filters.length > 0
                ? "Ninguna fila cumple con los filtros."
                : "La tabla está vacía."
            }
          />
        ) : (
          data.loading && <p className="p-3 text-xs text-muted-foreground">Cargando filas…</p>
        )}
      </div>
      {loaded && (
        <Paginator
          page={request.page}
          pageSize={request.pageSize}
          maxPageSize={maxPageSize ?? MAX_VECTOR_ROWS}
          limitReason={
            isLimited
              ? `${metadata ? "Con vectores" : "Sin leer la estructura"} se ven hasta ${formatNumber(MAX_VECTOR_ROWS)} filas por página.`
              : null
          }
          totalRows={loaded.totalRows}
          first={firstRow + 1}
          last={rows.length === 0 ? 0 : firstRow + rows.length}
          onPage={data.setPage}
          onPageSize={data.setPageSize}
        />
      )}
      {inserting && metadata && (
        <InsertRowDialog
          table={table}
          columns={metadata.columns}
          environment={environment}
          onClose={() => setInserting(false)}
          onInserted={() => {
            setInserting(false);
            data.reload();
          }}
        />
      )}
      <ExportDialog
        open={exporting}
        onOpenChange={setExporting}
        source={{ kind: "table", table, filters: request.filters, isView }}
      />
    </div>
  );
}
