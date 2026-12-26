import { Maximize2, Minus, Plus, type LucideIcon } from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { MapPoint } from "@/types/vectors";
import { plural } from "@/utils/format";
import type { Coloring } from "./coloring";
import { drawMap } from "./draw";
import { PointTooltip } from "./PointTooltip";
import { rowText, valueText } from "./points";
import {
  FIT,
  nearest,
  pan,
  reveal,
  toward,
  transformOf,
  zoomAt,
  type Direction,
  type Layout,
  type View,
} from "./viewport";

interface MapCanvasProps {
  points: MapPoint[];
  layout: Layout;
  coloring: Coloring;
  colorColumn: string | null;
  /** Grupo destacado de la leyenda, o `null` si se ven todos igual. */
  highlighted: number | null;
  selected: number | null;
  neighbours: number[];
  /** Punto que se está señalando desde otra parte, como la lista de parecidas. */
  pointed: number | null;
  onSelect: (index: number | null) => void;
}

/** Alcanza con pasar cerca: un punto de 6 píxeles es difícil de acertar. */
const HIT_RADIUS = 14;
/** Menos que esto es un clic con el pulso movido, no un arrastre. */
const DRAG_THRESHOLD = 4;
const ZOOM_STEP = 1.5;

const ARROWS: Record<string, Direction> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

export function MapCanvas({
  points,
  layout,
  coloring,
  colorColumn,
  highlighted,
  selected,
  neighbours,
  pointed,
  onSelect,
}: MapCanvasProps) {
  const helpId = useId();
  const container = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [{ size, density }, setScreen] = useState({ size: { width: 0, height: 0 }, density: 1 });
  const [view, setView] = useState<View>(FIT);
  const [cursor, setCursor] = useState<{ index: number; byKeyboard: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);

  const isVisible = size.width > 0 && size.height > 0;
  const transform = transformOf(layout, view, size);
  const isEmphasized = (i: number) => highlighted === null || coloring.groupOf[i] === highlighted;
  const current = cursor?.index ?? pointed;

  useLayoutEffect(() => {
    const element = container.current!;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element;
      setScreen((s) =>
        s.size.width === width && s.size.height === height && s.density === devicePixelRatio
          ? s
          : { size: { width, height }, density: devicePixelRatio },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    // Al pasar a un monitor con otra escala cambia la densidad, no el tamaño.
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  useLayoutEffect(() => {
    if (!isVisible) return;
    drawMap(canvas.current!, {
      layout,
      transform,
      size,
      density,
      zoom: view.zoom,
      coloring,
      isEmphasized,
      selected,
      neighbours,
      current,
    });
  }, [layout, view, size, density, coloring, highlighted, selected, neighbours, current]);

  // La rueda de React no deja evitar que la ventana también la use.
  useEffect(() => {
    const element = container.current!;
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      const at = positionOf(event, element);
      // En líneas y no en píxeles, según el dispositivo.
      const amount = event.deltaMode === 0 ? event.deltaY : event.deltaY * 33;
      setView((v) => zoomAt(layout, v, size, at, Math.exp(-amount / 400)));
    };
    element.addEventListener("wheel", handleWheel, { passive: false });
    return () => element.removeEventListener("wheel", handleWheel);
  }, [layout, size]);

  // Se puede elegir desde la lista de parecidas uno que quedó fuera de la vista.
  useEffect(() => {
    if (selected !== null && isVisible) setView((v) => reveal(layout, v, size, selected));
  }, [selected, layout]);

  const zoom = (factor: number) =>
    setView((v) => zoomAt(layout, v, size, { x: size.width / 2, y: size.height / 2 }, factor));

  const pointAt = (event: PointerEvent) =>
    nearest(layout, transform, positionOf(event, container.current!), HIT_RADIUS, isEmphasized);

  const handlePointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    container.current!.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, moved: false };
  };

  const handlePointerMove = (event: PointerEvent) => {
    const from = drag.current;
    if (!from) {
      const index = pointAt(event);
      setCursor((c) =>
        index === null ? null : c?.index === index ? c : { index, byKeyboard: false },
      );
      return;
    }
    const dx = event.clientX - from.x;
    const dy = event.clientY - from.y;
    if (!from.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    drag.current = { x: event.clientX, y: event.clientY, moved: true };
    setDragging(true);
    setCursor(null);
    setView((v) => pan(layout, v, size, dx, dy));
  };

  const endDrag = () => {
    drag.current = null;
    setDragging(false);
  };

  const handlePointerUp = (event: PointerEvent) => {
    const wasClick = drag.current !== null && !drag.current.moved;
    endDrag();
    const index = wasClick ? pointAt(event) : null;
    if (index !== null) onSelect(index);
  };

  const moveCursor = (direction: Direction) => {
    const from = cursor?.index ?? selected;
    const center = { x: size.width / 2, y: size.height / 2 };
    const next =
      from === null
        ? nearest(layout, transform, center, Infinity, isEmphasized)
        : (toward(layout, from, direction, isEmphasized) ?? from);
    if (next === null) return;
    setCursor({ index: next, byKeyboard: true });
    setView((v) => reveal(layout, v, size, next));
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const direction = ARROWS[event.key];
    if (direction) moveCursor(direction);
    else if (event.key === "Enter" && cursor) onSelect(cursor.index);
    else if (event.key === "Escape") {
      setCursor(null);
      onSelect(null);
    } else if (event.key === "+" || event.key === "=") zoom(ZOOM_STEP);
    else if (event.key === "-") zoom(1 / ZOOM_STEP);
    else if (event.key === "0") setView(FIT);
    else return;
    event.preventDefault();
  };

  const describe = (index: number) => {
    const { label, key, color } = points[index];
    const text = rowText(label, key);
    return colorColumn === null ? text : `${text}, ${colorColumn}: ${valueText(color)}`;
  };

  return (
    <div className="relative h-full min-h-0 overflow-hidden">
      <div
        ref={container}
        role="application"
        aria-label={`Mapa de ${plural(points.length, "punto")}`}
        aria-describedby={helpId}
        tabIndex={0}
        className={cn(
          "h-full touch-none select-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
          dragging ? "cursor-grabbing" : current !== null ? "cursor-pointer" : "cursor-grab",
        )}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={endDrag}
        onPointerLeave={() => setCursor(null)}
        onKeyDown={handleKeyDown}
        onBlur={() => setCursor(null)}
      >
        <canvas ref={canvas} aria-hidden className="absolute inset-0 h-full w-full" />
      </div>
      {/* Del elegido ya se ve todo en el panel, y el texto taparía a sus parecidas. */}
      {isVisible && current !== null && current !== selected && (
        <PointTooltip
          x={layout.xs[current] * transform.scale + transform.left}
          y={layout.ys[current] * transform.scale + transform.top}
          size={size}
          text={rowText(points[current].label, points[current].key)}
          color={
            colorColumn === null
              ? null
              : {
                  column: colorColumn,
                  value: points[current].color,
                  swatch: coloring.colors[current],
                  kind: coloring.groups[coloring.groupOf[current]]?.kind ?? "value",
                }
          }
        />
      )}
      <p id={helpId} className="sr-only">
        Con las flechas vas al punto más cercano en esa dirección. Enter lo elige y Escape lo
        suelta. Más y menos acercan y alejan, y cero muestra todo.
      </p>
      <p aria-live="polite" className="sr-only">
        {cursor?.byKeyboard && describe(cursor.index)}
      </p>
      <div className="absolute right-3 top-3 flex flex-col gap-1">
        <ZoomButton icon={Plus} label="Acercar" hint="+" onClick={() => zoom(ZOOM_STEP)} />
        <ZoomButton icon={Minus} label="Alejar" hint="-" onClick={() => zoom(1 / ZOOM_STEP)} />
        <ZoomButton icon={Maximize2} label="Ver todo" hint="0" onClick={() => setView(FIT)} />
      </div>
    </div>
  );
}

interface ZoomButtonProps {
  icon: LucideIcon;
  label: string;
  /** Tecla que hace lo mismo con el foco en el mapa. */
  hint: string;
  onClick: () => void;
}

function ZoomButton({ icon: Icon, label, hint, onClick }: ZoomButtonProps) {
  return (
    <Button
      size="icon"
      variant="outline"
      className="h-7 w-7"
      aria-label={label}
      title={`${label} (${hint})`}
      onClick={onClick}
    >
      <Icon aria-hidden />
    </Button>
  );
}

function positionOf(event: { clientX: number; clientY: number }, element: HTMLElement) {
  const { left, top } = element.getBoundingClientRect();
  return { x: event.clientX - left, y: event.clientY - top };
}
