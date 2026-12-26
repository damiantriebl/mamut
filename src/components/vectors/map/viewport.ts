/** Puntos centrados en el origen. El eje más largo va de -1 a 1 y la `y` crece hacia abajo. */
export interface Layout {
  xs: Float64Array;
  ys: Float64Array;
  halfWidth: number;
  halfHeight: number;
}

/** Qué punto del mapa está en el centro de la pantalla, y cuántas veces más grande que entero. */
export interface View {
  x: number;
  y: number;
  zoom: number;
}

export interface Size {
  width: number;
  height: number;
}

/** De una posición del mapa a píxeles: `x * scale + left`. */
export interface Transform {
  scale: number;
  left: number;
  top: number;
}

export type Direction = "left" | "right" | "up" | "down";
type Accepts = (index: number) => boolean;

export const FIT: View = { x: 0, y: 0, zoom: 1 };
const MAX_ZOOM = 200;
/** Lugar para que los puntos del borde se vean enteros. */
const PADDING = 24;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function layoutOf(points: { x: number; y: number }[]): Layout {
  let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const { x, y } of points) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const width = maxX - minX;
  const height = maxY - minY;
  // La misma escala en los dos ejes: estirar uno cambiaría qué puntos se ven cerca.
  const half = Math.max(width, height) / 2 || 1;
  return {
    xs: Float64Array.from(points, ({ x }) => (x - (minX + maxX) / 2) / half),
    ys: Float64Array.from(points, ({ y }) => ((minY + maxY) / 2 - y) / half),
    halfWidth: width / 2 / half,
    halfHeight: height / 2 / half,
  };
}

export const isSameLayout = (a: Layout, b: Layout) =>
  a.xs.length === b.xs.length &&
  a.xs.every((x, i) => x === b.xs[i]) &&
  a.ys.every((y, i) => y === b.ys[i]);

export function transformOf(layout: Layout, view: View, { width, height }: Size): Transform {
  const fit = Math.min(
    (width - 2 * PADDING) / 2 / (layout.halfWidth || Number.EPSILON),
    (height - 2 * PADDING) / 2 / (layout.halfHeight || Number.EPSILON),
    // Con un solo punto, o todos en el mismo lugar, no hay ancho ni alto que ajustar.
    Math.max(width, height),
  );
  const scale = Math.max(fit, 1) * view.zoom;
  return { scale, left: width / 2 - view.x * scale, top: height / 2 - view.y * scale };
}

/** El centro no sale de los puntos: así no se los puede perder de vista. */
function moveTo(layout: Layout, x: number, y: number, zoom: number): View {
  return {
    x: clamp(x, -layout.halfWidth, layout.halfWidth),
    y: clamp(y, -layout.halfHeight, layout.halfHeight),
    zoom,
  };
}

/** Lo que está en `at` (en píxeles) queda quieto. Al alejar del todo, se ve entero. */
export function zoomAt(
  layout: Layout,
  view: View,
  size: Size,
  at: { x: number; y: number },
  factor: number,
): View {
  const zoom = clamp(view.zoom * factor, 1, MAX_ZOOM);
  if (zoom === 1) return FIT;
  const { scale } = transformOf(layout, view, size);
  const keep = (1 - view.zoom / zoom) / scale;
  return moveTo(
    layout,
    view.x + (at.x - size.width / 2) * keep,
    view.y + (at.y - size.height / 2) * keep,
    zoom,
  );
}

export function pan(layout: Layout, view: View, size: Size, dx: number, dy: number): View {
  const { scale } = transformOf(layout, view, size);
  return moveTo(layout, view.x - dx / scale, view.y - dy / scale, view.zoom);
}

/** Centra el punto solo si no se ve. */
export function reveal(layout: Layout, view: View, size: Size, index: number): View {
  const { scale, left, top } = transformOf(layout, view, size);
  const x = layout.xs[index] * scale + left;
  const y = layout.ys[index] * scale + top;
  const isVisible =
    x >= PADDING / 2 &&
    y >= PADDING / 2 &&
    x <= size.width - PADDING / 2 &&
    y <= size.height - PADDING / 2;
  return isVisible ? view : moveTo(layout, layout.xs[index], layout.ys[index], view.zoom);
}

/** El punto más cercano a una posición en píxeles, o `null` si no hay ninguno a `radius`. */
export function nearest(
  layout: Layout,
  { scale, left, top }: Transform,
  at: { x: number; y: number },
  radius: number,
  accepts: Accepts,
): number | null {
  let best: number | null = null;
  let distance = radius;
  for (let i = 0; i < layout.xs.length; i++) {
    const next = Math.hypot(
      layout.xs[i] * scale + left - at.x,
      layout.ys[i] * scale + top - at.y,
    );
    if (next <= distance && accepts(i)) {
      best = i;
      distance = next;
    }
  }
  return best;
}

/** El más cercano dentro del cuarto de vuelta que apunta hacia `direction`. */
export function toward(
  layout: Layout,
  from: number,
  direction: Direction,
  accepts: Accepts,
): number | null {
  const sign = direction === "right" || direction === "down" ? 1 : -1;
  const horizontal = direction === "left" || direction === "right";
  let best: number | null = null;
  let distance = Infinity;
  for (let i = 0; i < layout.xs.length; i++) {
    const dx = layout.xs[i] - layout.xs[from];
    const dy = layout.ys[i] - layout.ys[from];
    const along = sign * (horizontal ? dx : dy);
    const across = Math.abs(horizontal ? dy : dx);
    if (along <= 0 || across > along) continue;
    const next = Math.hypot(dx, dy);
    if (next < distance && accepts(i)) {
      best = i;
      distance = next;
    }
  }
  return best;
}
