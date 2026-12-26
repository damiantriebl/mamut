import { cn } from "@/lib/utils";
import { formatNumber, plural } from "@/utils/format";
import type { Coloring } from "./coloring";
import { SCALE_COLORS } from "./palette";
import { Swatch } from "./PointTooltip";

interface LegendProps {
  column: string;
  coloring: Coloring;
  /** Id del grupo destacado. */
  highlighted: string | null;
  onHighlight: (id: string | null) => void;
}

export function Legend({ column, coloring, highlighted, onHighlight }: LegendProps) {
  const { groups, scale } = coloring;
  // Títulos, identificadores: cada punto tendría su color y no se vería ningún grupo.
  const neverRepeats =
    groups.some(({ kind }) => kind === "other") &&
    groups.every(({ kind, count }) => kind !== "value" || count === 1);
  return (
    <div
      role="group"
      aria-label={`Colores según ${column}`}
      className="flex flex-wrap items-center gap-x-1 gap-y-0.5 border-b px-3 py-1.5 text-xs"
    >
      <span className="mr-1 max-w-48 truncate font-mono text-muted-foreground" title={column}>
        {column}
      </span>
      {scale && (
        <span className="mr-2 flex items-center gap-1.5 tabular-nums">
          {scale.from}
          <span aria-hidden className="flex">
            {SCALE_COLORS.map((color) => (
              <span key={color} className="h-2.5 w-5" style={{ backgroundColor: color }} />
            ))}
          </span>
          {scale.to}
        </span>
      )}
      {groups.map(({ id, kind, label, title, color, count }) => (
        <button
          key={id}
          type="button"
          aria-pressed={id === highlighted}
          aria-label={`Destacar ${label}, ${plural(count, "punto")}`}
          title={title ?? label}
          className={cn(
            "flex items-center gap-1.5 rounded-md px-1.5 py-1 hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            id === highlighted && "bg-accent",
            highlighted !== null && id !== highlighted && "text-muted-foreground",
          )}
          onClick={() => onHighlight(id === highlighted ? null : id)}
        >
          <Swatch color={color} hollow={kind === "null"} />
          <span className={cn("max-w-40 truncate", kind === "null" && "italic")}>{label}</span>
          <span className="tabular-nums text-muted-foreground">{formatNumber(count)}</span>
        </button>
      ))}
      {neverRepeats && (
        <span className="text-muted-foreground">
          Los valores no se repiten: elegí otra columna para ver grupos.
        </span>
      )}
    </div>
  );
}
