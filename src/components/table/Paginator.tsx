import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatNumber } from "@/utils/format";
import { ALL_ROWS, PAGE_SIZES } from "./useTableData";

interface PaginatorProps {
  page: number;
  pageSize: number;
  totalRows: number;
  /** Filas que se están viendo, para no contar de más en la última página. */
  first: number;
  last: number;
  onPage: (page: number) => void;
  onPageSize: (pageSize: number) => void;
}

export function Paginator({
  page,
  pageSize,
  totalRows,
  first,
  last,
  onPage,
  onPageSize,
}: PaginatorProps) {
  const lastPage = Math.max(1, Math.ceil(totalRows / pageSize));
  const moves = [
    { label: "Primera página", icon: ChevronsLeft, to: 1, disabled: page <= 1 },
    { label: "Página anterior", icon: ChevronLeft, to: page - 1, disabled: page <= 1 },
    { label: "Página siguiente", icon: ChevronRight, to: page + 1, disabled: page >= lastPage },
    { label: "Última página", icon: ChevronsRight, to: lastPage, disabled: page >= lastPage },
  ];

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t px-3 py-1.5 text-xs text-muted-foreground">
      <span>
        {last === 0
          ? "Sin filas"
          : `Filas ${formatNumber(first)} a ${formatNumber(last)} de ${formatNumber(totalRows)}`}
      </span>
      {pageSize === ALL_ROWS && totalRows > ALL_ROWS && (
        <span className="text-amber-500">
          Son demasiadas para verlas juntas: van de a {formatNumber(ALL_ROWS)} por página.
        </span>
      )}
      <div className="ml-auto flex items-center gap-2">
        <span aria-hidden>Filas por página</span>
        <Select value={String(pageSize)} onValueChange={(size) => onPageSize(Number(size))}>
          <SelectTrigger aria-label="Filas por página" className="h-7 w-20 px-2 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PAGE_SIZES.map((size) => (
              <SelectItem key={size} value={String(size)} className="text-xs">
                {size === ALL_ROWS ? "Todas" : size}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span>
          Página {formatNumber(page)} de {formatNumber(lastPage)}
        </span>
        <div className="flex">
          {moves.map(({ label, icon: Icon, to, disabled }) => (
            <Button
              key={label}
              size="icon"
              variant="ghost"
              className="h-7 w-7"
              aria-label={label}
              title={label}
              disabled={disabled}
              onClick={() => onPage(to)}
            >
              <Icon aria-hidden />
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}
