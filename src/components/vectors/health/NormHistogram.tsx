import type { VectorQuality } from "@/types/vectors";
import { formatNumber, plural } from "@/utils/format";
import { ChartFrame } from "./ChartFrame";
import { ticks } from "./scale";
import { formatNorm } from "./words";

type Bin = NonNullable<VectorQuality["norms"]>["histogram"][number];

const WIDTH = 560;
const HEIGHT = 170;
const PLOT = { left: 48, right: WIDTH - 8, top: 10, bottom: HEIGHT - 24 };
const MAX_BAR = 24;
const GAP = 2;
const CORNER = 4;

const range = (bin: Bin) => `de ${formatNorm(bin.from)} a ${formatNorm(bin.to)}`;

/** Barra con las puntas de arriba redondeadas, apoyada en el eje. */
function bar(x: number, top: number, width: number) {
  const r = Math.min(CORNER, width / 2, PLOT.bottom - top);
  return `M${x},${PLOT.bottom}V${top + r}Q${x},${top} ${x + r},${top}H${x + width - r}Q${x + width},${top} ${x + width},${top + r}V${PLOT.bottom}Z`;
}

/** Cuántos vectores hay de cada tamaño. Con una sola barra no hay nada que comparar. */
export function NormHistogram({ bins }: { bins: Bin[] }) {
  const most = Math.max(...bins.map((bin) => bin.rows));
  const marks = ticks(0, most, 4).filter(Number.isInteger);
  const top = Math.max(most, marks[marks.length - 1]);
  const slot = (PLOT.right - PLOT.left) / bins.length;
  const width = Math.min(MAX_BAR, slot - GAP);
  const y = (rows: number) => PLOT.bottom - (rows / top) * (PLOT.bottom - PLOT.top);
  const center = (i: number) => PLOT.left + slot * (i + 0.5);
  const barTop = (bin: Bin) => (bin.rows === 0 ? PLOT.bottom : Math.min(PLOT.bottom - 2, y(bin.rows)));
  const first = bins[0];
  const last = bins[bins.length - 1];

  return (
    <div className="space-y-2">
      <ChartFrame
        width={WIDTH}
        height={HEIGHT}
        label={`Cantidad de vectores según cuánto miden, de ${formatNorm(first.from)} a ${formatNorm(last.to)}`}
        marks={bins.map((bin, i) => ({ x: center(i), y: barTop(bin) }))}
        tooltip={(i) => (
          <>
            <strong className="font-semibold">{plural(bins[i].rows, "vector", "vectores")}</strong>{" "}
            <span className="text-muted-foreground">{range(bins[i])}</span>
          </>
        )}
      >
        {(active, activate) => (
          <>
            {marks.map((mark) => (
              <g key={mark}>
                <line
                  x1={PLOT.left}
                  x2={PLOT.right}
                  y1={y(mark)}
                  y2={y(mark)}
                  className={mark === 0 ? "stroke-muted-foreground/60" : "stroke-border"}
                />
                <text
                  x={PLOT.left - 6}
                  y={y(mark)}
                  dy="0.32em"
                  textAnchor="end"
                  className="fill-muted-foreground text-[11px] tabular-nums"
                >
                  {formatNumber(mark)}
                </text>
              </g>
            ))}
            {bins.map((bin, i) => (
              <g key={bin.from}>
                {bin.rows > 0 && (
                  <path
                    d={bar(center(i) - width / 2, barTop(bin), width)}
                    className={`fill-chart-1 ${active === null || active === i ? "" : "opacity-60"}`}
                  />
                )}
                <rect
                  x={PLOT.left + slot * i}
                  y={PLOT.top}
                  width={slot}
                  height={PLOT.bottom - PLOT.top}
                  fill="transparent"
                  onPointerEnter={() => activate(i)}
                />
              </g>
            ))}
            {[
              { x: PLOT.left, value: first.from, anchor: "start" as const },
              {
                x: (PLOT.left + PLOT.right) / 2,
                value: (first.from + last.to) / 2,
                anchor: "middle" as const,
              },
              { x: PLOT.right, value: last.to, anchor: "end" as const },
            ].map(({ x, value, anchor }) => (
              <text
                key={anchor}
                x={x}
                y={HEIGHT - 6}
                textAnchor={anchor}
                className="fill-muted-foreground text-[11px] tabular-nums"
              >
                {formatNorm(value)}
              </text>
            ))}
          </>
        )}
      </ChartFrame>
      <details className="text-xs">
        <summary className="w-fit cursor-pointer rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
          Ver los números
        </summary>
        <table className="mt-1 tabular-nums">
          <thead className="text-muted-foreground">
            <tr>
              <th className="py-0.5 pr-6 text-left font-medium">Tamaño</th>
              <th className="py-0.5 text-right font-medium">Vectores</th>
            </tr>
          </thead>
          <tbody>
            {bins.map((bin) => (
              <tr key={bin.from}>
                <td className="py-0.5 pr-6">{range(bin)}</td>
                <td className="py-0.5 text-right">{formatNumber(bin.rows)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
