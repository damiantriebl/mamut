import type { CellValue } from "@/types/database";
import type { ColorGroup } from "./coloring";
import { valueText } from "./points";
import type { Size } from "./viewport";

interface PointTooltipProps {
  x: number;
  y: number;
  size: Size;
  text: string;
  /** `null` si el mapa no tiene color. */
  color: { column: string; value: CellValue; swatch: string; kind: ColorGroup["kind"] } | null;
}

const GAP = 14;
const MAX_WIDTH = 256;

/** Del lado del punto donde hay más lugar, para no salirse del mapa. */
export function PointTooltip({ x, y, size, text, color }: PointTooltipProps) {
  const toLeft = x > size.width / 2;
  const above = y > size.height / 2;
  const room = (toLeft ? x : size.width - x) - 2 * GAP;
  return (
    <div
      className="pointer-events-none absolute z-10 w-max rounded-md border bg-popover px-2.5 py-1.5 text-xs"
      style={{
        left: x + (toLeft ? -GAP : GAP),
        top: y + (above ? -GAP : GAP),
        maxWidth: Math.min(MAX_WIDTH, room),
        transform: `translate(${toLeft ? "-100%" : "0"}, ${above ? "-100%" : "0"})`,
      }}
    >
      <p className="line-clamp-4 break-words font-medium">{text.slice(0, 400)}</p>
      {color && (
        <p className="mt-1 flex items-center gap-1.5 text-muted-foreground">
          <Swatch color={color.swatch} hollow={color.kind === "null"} />
          <span className="truncate">
            {color.column}: <span className="text-foreground">{valueText(color.value)}</span>
          </span>
        </p>
      )}
    </div>
  );
}

/** Igual al punto del dibujo: hueco si es NULL. */
export function Swatch({ color, hollow }: { color: string; hollow: boolean }) {
  return (
    <span
      aria-hidden
      className="h-2.5 w-2.5 shrink-0 rounded-full border-2"
      style={{ borderColor: color, backgroundColor: hollow ? "transparent" : color }}
    />
  );
}
