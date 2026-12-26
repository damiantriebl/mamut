import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

const MIN = 15;
const MAX = 85;
const STEP = 5;

interface SplitPaneProps {
  /** Nombre del separador para lectores de pantalla. */
  label: string;
  top: ReactNode;
  bottom: ReactNode;
}

/** Dos paneles, uno arriba del otro. Va en porcentaje para soportar estar oculto. */
export function SplitPane({ label, top, bottom }: SplitPaneProps) {
  const container = useRef<HTMLDivElement>(null);
  const [percent, setPercent] = useState(40);

  const moveTo = (next: number) => setPercent(Math.round(Math.min(MAX, Math.max(MIN, next))));

  const handleDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!container.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const box = container.current.getBoundingClientRect();
    moveTo(((event.clientY - box.top) / box.height) * 100);
  };

  const handleKey = (event: KeyboardEvent) => {
    const targets: Record<string, number> = {
      ArrowUp: percent - STEP,
      ArrowDown: percent + STEP,
      Home: MIN,
      End: MAX,
    };
    if (!(event.key in targets)) return;
    event.preventDefault();
    moveTo(targets[event.key]);
  };

  return (
    <div ref={container} className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 shrink-0 overflow-hidden" style={{ height: `${percent}%` }}>
        {top}
      </div>
      <div
        role="separator"
        aria-label={label}
        aria-orientation="horizontal"
        aria-valuenow={percent}
        aria-valuemin={MIN}
        aria-valuemax={MAX}
        tabIndex={0}
        className="h-1.5 shrink-0 cursor-row-resize touch-none border-y bg-muted/40 hover:bg-accent focus-visible:bg-ring focus-visible:outline-none"
        onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
        onPointerMove={handleDrag}
        onKeyDown={handleKey}
      />
      <div className="min-h-0 flex-1 overflow-hidden">{bottom}</div>
    </div>
  );
}
