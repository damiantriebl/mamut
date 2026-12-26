import { useState, type KeyboardEvent, type ReactNode } from "react";

interface ChartFrameProps {
  width: number;
  height: number;
  /** Lo que se ve, en una frase. Los números están en la tabla de al lado. */
  label: string;
  /** Dónde está cada marca, en unidades del dibujo. */
  marks: { x: number; y: number }[];
  tooltip: (mark: number) => ReactNode;
  children: (active: number | null, activate: (mark: number) => void) => ReactNode;
}

/** Dibujo con un detalle por marca, al pasar el mouse o con las flechas. */
export function ChartFrame({ width, height, label, marks, tooltip, children }: ChartFrameProps) {
  const [chosen, setActive] = useState<number | null>(null);
  const active = chosen !== null && chosen < marks.length ? chosen : null;

  const move = (event: KeyboardEvent) => {
    const last = marks.length - 1;
    const next = {
      ArrowRight: active === null ? 0 : Math.min(last, active + 1),
      ArrowLeft: active === null ? last : Math.max(0, active - 1),
      Home: 0,
      End: last,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setActive(next);
  };

  const mark = active === null ? null : marks[active];
  const left = mark && (mark.x / width) * 100;
  return (
    <div className="relative w-full" style={{ maxWidth: width }}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={label}
        tabIndex={0}
        className="block h-auto w-full rounded-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        onKeyDown={move}
        onBlur={() => setActive(null)}
        onPointerLeave={() => setActive(null)}
      >
        {children(active, setActive)}
      </svg>
      {mark && (
        <div
          role="status"
          className="pointer-events-none absolute z-10 whitespace-nowrap rounded-md border bg-popover px-2 py-1 text-xs"
          style={{
            left: `${left}%`,
            top: `${(mark.y / height) * 100}%`,
            // Corrido en la misma proporción, nunca se sale del dibujo.
            transform: `translate(-${left}%, calc(-100% - 10px))`,
          }}
        >
          {tooltip(active!)}
        </div>
      )}
    </div>
  );
}
