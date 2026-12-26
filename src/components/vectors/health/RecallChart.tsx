import type { RecallReport } from "@/types/vectors";
import { ChartFrame } from "./ChartFrame";
import { GOAL } from "./recall";
import { ticks } from "./scale";
import { formatMs, formatPercent } from "./words";

const WIDTH = 440;
const HEIGHT = 230;
const PLOT = { left: 48, right: WIDTH - 16, top: 14, bottom: HEIGHT - 40 };
/** Lo que ocupa el cartel de un punto. */
const LABEL = { width: 110, height: 14 };

interface RecallChartProps {
  parameter: string;
  /** Ordenados por valor. */
  points: RecallReport["points"];
  inUse: number;
  recommended: number | null;
}

/** Aciertos contra tiempo: arriba y a la izquierda es mejor. */
export function RecallChart({ parameter, points, inUse, recommended }: RecallChartProps) {
  const worst = Math.min(...points.map((p) => p.recall));
  const low = Math.min(0.9, Math.floor(worst * 10) / 10);
  const slowest = Math.max(...points.map((p) => p.average_ms));
  const times = ticks(0, slowest * 1.08, 4);
  const x = (ms: number) => PLOT.left + (ms / (slowest * 1.08 || 1)) * (PLOT.right - PLOT.left);
  const y = (recall: number) =>
    PLOT.bottom - ((recall - low) / (1 - low)) * (PLOT.bottom - PLOT.top);
  const marks = points.map((p) => ({ x: x(p.average_ms), y: y(p.recall) }));

  // Debajo de la curva, sin pisar la línea del objetivo ni el cartel de más arriba.
  const labels: { x: number; y: number; text: string }[] = [];
  const named = points
    .map((p, i) => ({ value: p.value, ...marks[i] }))
    .filter((p) => p.value === inUse || p.value === recommended)
    .sort((a, b) => a.y - b.y);
  for (const point of named) {
    let top = point.y + 17;
    if (Math.abs(top - 4 - y(GOAL)) < 10) top = y(GOAL) + 15;
    const above = labels[labels.length - 1];
    if (above && Math.abs(above.x - point.x) < LABEL.width) {
      top = Math.max(top, above.y + LABEL.height);
    }
    const notes = [point.value === inUse && "hoy", point.value === recommended && "recomendado"];
    labels.push({ x: point.x, y: top, text: [point.value, ...notes].filter(Boolean).join(", ") });
  }

  return (
    <ChartFrame
      width={WIDTH}
      height={HEIGHT}
      label={`Aciertos según el tiempo de cada búsqueda, para ${points.length} valores de ${parameter}`}
      marks={marks}
      tooltip={(i) => (
        <>
          <strong className="font-semibold">{formatPercent(points[i].recall)}</strong> en{" "}
          <strong className="font-semibold">{formatMs(points[i].average_ms)}</strong>{" "}
          <span className="text-muted-foreground">
            con {parameter} = {points[i].value}
          </span>
        </>
      )}
    >
      {(active, activate) => (
        <>
          {ticks(low, 1, 4).map((mark) => (
            <g key={mark}>
              <line
                x1={PLOT.left}
                x2={PLOT.right}
                y1={y(mark)}
                y2={y(mark)}
                className="stroke-border"
              />
              <text
                x={PLOT.left - 6}
                y={y(mark)}
                dy="0.32em"
                textAnchor="end"
                className="fill-muted-foreground text-[11px] tabular-nums"
              >
                {formatPercent(mark)}
              </text>
            </g>
          ))}
          {times.map((mark) => (
            <text
              key={mark}
              x={x(mark)}
              y={PLOT.bottom + 16}
              textAnchor="middle"
              className="fill-muted-foreground text-[11px] tabular-nums"
            >
              {mark.toLocaleString("es-AR")}
            </text>
          ))}
          <text
            x={(PLOT.left + PLOT.right) / 2}
            y={HEIGHT - 6}
            textAnchor="middle"
            className="fill-muted-foreground text-[11px]"
          >
            Milisegundos por búsqueda
          </text>
          <line
            x1={PLOT.left}
            x2={PLOT.right}
            y1={y(GOAL)}
            y2={y(GOAL)}
            strokeWidth={1.5}
            strokeDasharray="6 4"
            className="stroke-muted-foreground"
          />
          <text
            x={PLOT.right}
            y={y(GOAL) + 14}
            textAnchor="end"
            className="fill-muted-foreground text-[11px]"
          >
            objetivo: {formatPercent(GOAL)}
          </text>
          <polyline
            points={marks.map((m) => `${m.x},${m.y}`).join(" ")}
            fill="none"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
            className="stroke-chart-1"
          />
          {marks.map((mark, i) => (
            <g key={points[i].value} onPointerEnter={() => activate(i)}>
              <circle
                cx={mark.x}
                cy={mark.y}
                r={active === i ? 6 : 4.5}
                strokeWidth={2}
                className="fill-chart-1 stroke-background"
              />
              <circle cx={mark.x} cy={mark.y} r={12} fill="transparent" />
            </g>
          ))}
          {labels.map((label) => {
            const toTheLeft = label.x > PLOT.right - LABEL.width;
            return (
              <text
                key={label.text}
                x={label.x + (toTheLeft ? -8 : 8)}
                y={label.y}
                textAnchor={toTheLeft ? "end" : "start"}
                // Un borde del color del fondo, para leerlo sobre las líneas.
                strokeWidth={5}
                strokeLinejoin="round"
                paintOrder="stroke"
                className="pointer-events-none fill-foreground stroke-background text-[11px]"
              >
                {label.text}
              </text>
            );
          })}
        </>
      )}
    </ChartFrame>
  );
}
