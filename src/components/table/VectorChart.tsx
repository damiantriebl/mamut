import { useMemo, useState, type PointerEvent } from "react";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/utils/format";
import {
  formatComponent,
  vectorBars,
  type ParsedVector,
  type VectorBar,
  type VectorStats,
} from "@/utils/vector";

/** Una cada dos píxeles, más o menos: el diálogo mide siempre lo mismo. */
const MAX_BARS = 280;
/** Con pocos componentes, las barras no se estiran a todo el ancho. */
const MAX_BAR_WIDTH = 16;
const HEIGHT = 100;

function describeBar({ from, to, min, max }: VectorBar) {
  const [low, high] = [formatComponent(min), formatComponent(max)];
  return from === to
    ? `Componente ${formatNumber(from)}: ${low}`
    : `Componentes ${formatNumber(from)} a ${formatNumber(to)}: de ${low} a ${high}`;
}

/** Los componentes en orden, con su signo. */
export function VectorChart({ vector, stats }: { vector: ParsedVector; stats: VectorStats }) {
  const bars = useMemo(() => vectorBars(vector, MAX_BARS), [vector]);
  const [pointed, setPointed] = useState<VectorBar | null>(null);

  // La misma escala a los dos lados del cero: así se comparan positivos y negativos.
  const limit = Math.max(stats.max, -stats.min);
  const top = stats.max > 0 ? limit : 0;
  const bottom = stats.min < 0 ? -limit : 0;
  const y = (value: number) => ((top - value) / (top - bottom)) * HEIGHT;

  const width = bars.length > 60 ? 1 : 0.8;
  const shape = bars
    .map(({ min, max }, i) => {
      const [high, low] = [y(Math.max(max, 0)), y(Math.min(min, 0))];
      return `M${i} ${high}h${width}V${low}h${-width}z`;
    })
    .join("");

  const point = (event: PointerEvent<SVGSVGElement>) => {
    const { left, width: total } = event.currentTarget.getBoundingClientRect();
    setPointed(bars[Math.floor(((event.clientX - left) / total) * bars.length)] ?? null);
  };

  const size = bars[0].to;
  const caption =
    size > 1
      ? `Cada barra junta ${formatNumber(size)} componentes seguidos y va del menor al mayor.`
      : "Una barra por componente, en orden.";

  return (
    <figure className="flex flex-col gap-2">
      <div className="flex gap-2">
        <div
          aria-hidden
          className="relative w-12 shrink-0 text-right text-[11px] leading-none tabular-nums text-muted-foreground"
        >
          {top > 0 && <span className="absolute right-0 top-0">{formatComponent(top)}</span>}
          <span
            className={cn(
              "absolute right-0",
              top > 0 && (bottom < 0 ? "-translate-y-1/2" : "-translate-y-full"),
            )}
            style={{ top: `${y(0)}%` }}
          >
            0
          </span>
          {bottom < 0 && <span className="absolute bottom-0 right-0">{formatComponent(bottom)}</span>}
        </div>
        <svg
          role="img"
          aria-label={`Componentes del vector, entre ${formatComponent(stats.min)} y ${formatComponent(stats.max)}`}
          viewBox={`0 0 ${bars.length} ${HEIGHT}`}
          preserveAspectRatio="none"
          className="h-24 min-w-0 flex-1"
          style={{ maxWidth: bars.length * MAX_BAR_WIDTH }}
          onPointerMove={point}
          onPointerLeave={() => setPointed(null)}
        >
          <path d={shape} className="fill-foreground/80" />
          <line
            x1={0}
            x2={bars.length}
            y1={y(0)}
            y2={y(0)}
            vectorEffect="non-scaling-stroke"
            className="stroke-muted-foreground"
          />
        </svg>
      </div>
      <figcaption className="tabular-nums text-muted-foreground">
        {pointed ? describeBar(pointed) : caption}
      </figcaption>
    </figure>
  );
}
