import { Download, Filter as FilterIcon, Plus, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { TableRef } from "@/types/database";
import { plural } from "@/utils/format";

interface TableToolbarProps {
  table: TableRef;
  /** `null` hasta la primera respuesta. */
  totalRows: number | null;
  isFiltered: boolean;
  loading: boolean;
  addingFilter: boolean;
  canInsert: boolean;
  onToggleFilters: () => void;
  onInsert: () => void;
  onExport: () => void;
  onReload: () => void;
  /** Solo cuando la carga tarda más de lo normal. */
  onCancel?: () => void;
}

export function TableToolbar({
  table,
  totalRows,
  isFiltered,
  loading,
  addingFilter,
  canInsert,
  onToggleFilters,
  onInsert,
  onExport,
  onReload,
  onCancel,
}: TableToolbarProps) {
  return (
    <div className="flex items-center gap-2 border-b px-3 py-2">
      <h2 className="min-w-0 truncate font-mono text-sm" title={`${table.schema}.${table.name}`}>
        <span className="text-muted-foreground">{table.schema}.</span>
        <span className="font-semibold">{table.name}</span>
      </h2>
      {totalRows !== null && (
        <span className="whitespace-nowrap text-xs text-muted-foreground">
          {plural(totalRows, "fila")}
          {isFiltered && " con estos filtros"}
        </span>
      )}
      <div className="ml-auto flex items-center gap-2">
        {onCancel && (
          <Button size="sm" variant="outline" onClick={onCancel}>
            <X aria-hidden />
            Cancelar la carga
          </Button>
        )}
        <Button
          size="sm"
          variant={addingFilter ? "secondary" : "outline"}
          aria-expanded={addingFilter}
          disabled={totalRows === null}
          onClick={onToggleFilters}
        >
          <FilterIcon aria-hidden />
          Filtrar
        </Button>
        {canInsert && (
          <Button size="sm" variant="outline" onClick={onInsert}>
            <Plus aria-hidden />
            Insertar
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={onExport}>
          <Download aria-hidden />
          Exportar
        </Button>
        <Button
          size="icon"
          variant="outline"
          className="h-8 w-8"
          aria-label="Actualizar"
          title="Actualizar"
          onClick={onReload}
        >
          <RefreshCw className={cn(loading && "animate-spin")} aria-hidden />
        </Button>
      </div>
    </div>
  );
}
