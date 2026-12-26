import {
  ChevronDown,
  Download,
  Filter as FilterIcon,
  Plus,
  RefreshCw,
  ScatterChart,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
  /** Columnas de pgvector. */
  vectorColumns: string[];
  onOpenVectors: (column: string) => void;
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
  vectorColumns,
  onOpenVectors,
  onToggleFilters,
  onInsert,
  onExport,
  onReload,
  onCancel,
}: TableToolbarProps) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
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
      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
        {onCancel && (
          <Button size="sm" variant="outline" onClick={onCancel}>
            <X aria-hidden />
            Cancelar la carga
          </Button>
        )}
        <VectorsButton columns={vectorColumns} onOpen={onOpenVectors} />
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

interface VectorsButtonProps {
  columns: string[];
  onOpen: (column: string) => void;
}

function VectorsButton({ columns, onOpen }: VectorsButtonProps) {
  if (columns.length === 0) return null;
  if (columns.length === 1) {
    return (
      <Button
        size="sm"
        variant="outline"
        title={`Analizar los vectores de ${columns[0]}`}
        onClick={() => onOpen(columns[0])}
      >
        <ScatterChart aria-hidden />
        Vectores
      </Button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" title="Elegir qué vectores analizar">
          <ScatterChart aria-hidden />
          Vectores
          <ChevronDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {columns.map((column) => (
          <DropdownMenuItem
            key={column}
            className="font-mono text-xs"
            onSelect={() => onOpen(column)}
          >
            {column}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
