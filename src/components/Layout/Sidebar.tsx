import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { readStored, writeStored } from "@/utils/storage";

export const SIDEBAR_ID = "explorador";
const WIDTH_KEY = "sidebar:width";
const DEFAULT = 280;
const MIN = 200;
const MAX = 560;
const STEP = 20;

const clamp = (width: number) => Math.min(MAX, Math.max(MIN, Math.round(width)));

/** Panel izquierdo. Oculto sigue montado, para no perder lo que estaba desplegado. */
export function Sidebar({ visible, children }: { visible: boolean; children: ReactNode }) {
  const [width, setWidth] = useState(() => clamp(Number(readStored(WIDTH_KEY, DEFAULT)) || DEFAULT));
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!dragging) writeStored(WIDTH_KEY, width);
  }, [dragging, width]);

  const handleKeyDown = (event: KeyboardEvent) => {
    const next = {
      ArrowLeft: width - STEP,
      ArrowRight: width + STEP,
      Home: MIN,
      End: MAX,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setWidth(clamp(next));
  };

  return (
    <div id={SIDEBAR_ID} hidden={!visible} className="relative shrink-0 border-r" style={{ width }}>
      <div className="h-full min-h-0 overflow-hidden">{children}</div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Ancho del explorador"
        aria-controls={SIDEBAR_ID}
        aria-valuenow={width}
        aria-valuemin={MIN}
        aria-valuemax={MAX}
        tabIndex={0}
        title="Arrastrá para cambiar el ancho"
        onKeyDown={handleKeyDown}
        onDoubleClick={() => setWidth(DEFAULT)}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          setDragging(true);
        }}
        // El panel empieza en el borde de la ventana: la posición es el ancho.
        onPointerMove={(event) => dragging && setWidth(clamp(event.clientX))}
        onLostPointerCapture={() => setDragging(false)}
        className={cn(
          "absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize touch-none select-none hover:bg-accent focus-visible:bg-ring focus-visible:outline-none",
          dragging && "bg-accent",
        )}
      />
    </div>
  );
}
