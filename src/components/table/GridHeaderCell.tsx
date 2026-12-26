import { ArrowDown, ArrowUp } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { HEADER_ROW, positionAttributes } from "./gridPosition";

interface GridHeaderCellProps {
  column: number;
  name: string;
  type?: string;
  hint?: ReactNode;
  alignRight: boolean;
  tabbable: boolean;
  width: number;
  /** `undefined` si la grilla no se puede ordenar. */
  order?: "none" | "ascending" | "descending";
  onSort?: () => void;
  onResize: (width: number) => void;
}

export function GridHeaderCell({
  column,
  name,
  type,
  hint,
  alignRight,
  tabbable,
  width,
  order,
  onSort,
  onResize,
}: GridHeaderCellProps) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const OrderIcon = order === "descending" ? ArrowDown : ArrowUp;

  return (
    <div
      role="columnheader"
      aria-sort={order}
      tabIndex={tabbable ? 0 : -1}
      title={type ? `${name} (${type})` : name}
      onClick={onSort}
      className={cn(
        "relative flex min-w-0 select-none flex-col justify-center border-r px-2 focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
        alignRight && "items-end",
        onSort && "cursor-pointer hover:bg-accent",
      )}
      {...positionAttributes(HEADER_ROW, column)}
    >
      <span className="flex max-w-full items-center gap-1 text-xs font-medium">
        {hint}
        <span className="truncate">{name}</span>
        {order && order !== "none" && <OrderIcon className="h-3 w-3 shrink-0" aria-hidden />}
      </span>
      {type && (
        <span className="max-w-full truncate font-mono text-[11px] leading-4 text-muted-foreground">
          {type}
        </span>
      )}
      <span
        data-resize={column}
        className="absolute inset-y-0 right-0 w-1.5 cursor-col-resize touch-none hover:bg-ring/50 active:bg-ring"
        // Soltar el borde no es un clic en el encabezado: no tiene que ordenar.
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX, width };
        }}
        onPointerMove={(event) => {
          if (drag.current) onResize(drag.current.width + event.clientX - drag.current.x);
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      />
    </div>
  );
}
