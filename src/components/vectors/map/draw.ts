import type { Coloring } from "./coloring";
import type { Layout, Size, Transform } from "./viewport";

export interface Scene {
  layout: Layout;
  transform: Transform;
  size: Size;
  /** Píxeles reales por píxel de la página. */
  density: number;
  zoom: number;
  coloring: Coloring;
  /** Los demás puntos quedan atenuados. */
  isEmphasized: (index: number) => boolean;
  selected: number | null;
  neighbours: number[];
  /** El que está bajo el cursor o elegido con el teclado. */
  current: number | null;
}

const DIMMED = 0.12;

/** Con muchos puntos, más chicos; al acercarse crecen un poco. */
function pointRadius(count: number, zoom: number) {
  const base = count > 3000 ? 3 : count > 1000 ? 3.5 : 4.5;
  return Math.round(base * Math.min(1.7, zoom ** 0.25) * 2) / 2;
}

const sprites = new Map<string, HTMLCanvasElement>();
/** Alcanza para todos los colores en varios tamaños; de ahí en más se empieza de nuevo. */
const MAX_SPRITES = 400;

/** Copiar un punto ya dibujado es mucho más rápido que trazar miles de círculos por cuadro. */
function sprite(color: string, hollow: boolean, radius: number, density: number, surface: string) {
  const id = [color, hollow, radius, density, surface].join("|");
  const known = sprites.get(id);
  if (known) return known;
  if (sprites.size >= MAX_SPRITES) sprites.clear();
  const canvas = document.createElement("canvas");
  const side = Math.ceil((radius + 1) * 2 * density) + 2;
  canvas.width = side;
  canvas.height = side;
  const context = canvas.getContext("2d");
  if (context) {
    context.scale(density, density);
    const center = side / density / 2;
    // El borde del color del fondo separa los puntos que se tocan.
    circle(context, center, center, radius + 1);
    context.fillStyle = surface;
    context.fill();
    circle(context, center, center, hollow ? radius - 0.75 : radius);
    if (hollow) {
      context.strokeStyle = color;
      context.lineWidth = 1.5;
      context.stroke();
    } else {
      context.fillStyle = color;
      context.fill();
    }
  }
  sprites.set(id, canvas);
  return canvas;
}

function circle(context: CanvasRenderingContext2D, x: number, y: number, radius: number) {
  context.beginPath();
  context.arc(x, y, radius, 0, 2 * Math.PI);
}

export function drawMap(canvas: HTMLCanvasElement, scene: Scene) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const { layout, transform, size, density, zoom, coloring, isEmphasized } = scene;
  const { selected, neighbours, current } = scene;
  const styles = getComputedStyle(canvas);
  const token = (name: string) => `hsl(${styles.getPropertyValue(name).trim()})`;
  const surface = token("--background");
  const ink = token("--foreground");

  const width = Math.round(size.width * density);
  const height = Math.round(size.height * density);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  context.setTransform(density, 0, 0, density, 0, 0);
  context.clearRect(0, 0, size.width, size.height);

  const count = layout.xs.length;
  const radius = pointRadius(count, zoom);
  const screenX = (i: number) => layout.xs[i] * transform.scale + transform.left;
  const screenY = (i: number) => layout.ys[i] * transform.scale + transform.top;

  const point = (i: number, r = radius) => {
    const x = screenX(i);
    const y = screenY(i);
    if (x < -r || y < -r || x > size.width + r || y > size.height + r) return;
    const hollow = coloring.groups[coloring.groupOf[i]]?.kind === "null";
    const image = sprite(coloring.colors[i], hollow, r, density, surface);
    const side = image.width / density;
    context.drawImage(image, x - side / 2, y - side / 2, side, side);
  };
  const ring = (i: number, r: number, lineWidth: number) => {
    circle(context, screenX(i), screenY(i), r);
    context.strokeStyle = ink;
    context.lineWidth = lineWidth;
    context.stroke();
  };

  const emphasized: number[] = [];
  context.globalAlpha = DIMMED;
  for (let i = 0; i < count; i++) {
    if (isEmphasized(i)) emphasized.push(i);
    else point(i);
  }
  context.globalAlpha = 1;
  // En el orden de la muestra, que mezcla los colores: agruparlos taparía siempre a los mismos.
  for (const i of emphasized) point(i);

  if (selected !== null) {
    context.globalAlpha = 0.45;
    context.strokeStyle = ink;
    context.lineWidth = 1;
    context.beginPath();
    for (const i of neighbours) {
      context.moveTo(screenX(selected), screenY(selected));
      context.lineTo(screenX(i), screenY(i));
    }
    context.stroke();
    context.globalAlpha = 1;
    for (const i of neighbours) {
      point(i, radius + 0.5);
      ring(i, radius + 2, 1.25);
    }
    point(selected, radius + 2);
    ring(selected, radius + 4.5, 2.5);
  }
  if (current !== null) {
    point(current, radius + 1);
    ring(current, radius + 2.5, 1.5);
  }
}
