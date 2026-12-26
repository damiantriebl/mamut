/**
 * Se distinguen todos de a pares, también con daltonismo: en una nube de puntos cualquiera
 * puede quedar al lado de cualquier otro. Se eligieron midiendo esa diferencia y el contraste
 * sobre el fondo oscuro de la aplicación, y lejos del rojo, ámbar y verde que indican estado.
 */
export const CATEGORY_COLORS = [
  "#539dcf",
  "#b4911b",
  "#c4699a",
  "#3d8d60",
  "#ab70fe",
  "#1e56ea",
  "#a05001",
  "#7f4cae",
];
export const OTHER_COLOR = "#5f6877";
export const NULL_COLOR = "#9ca3af";

/** De menor a mayor. Un solo tono: lo que cambia es la claridad. */
export const SCALE_COLORS = ["#1757ac", "#2370cd", "#338ced", "#6aabf1", "#9dc8f7", "#cce3fd"];
/** Pasos que ya no se distinguen entre sí: alcanzan para que la escala se vea continua. */
const SCALE_STEPS = 32;

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** `position` va de 0 a 1; lo que se pasa queda en la punta. */
export function scaleColor(position: number): string {
  const step = Math.round(Math.min(1, Math.max(0, position)) * SCALE_STEPS) / SCALE_STEPS;
  const at = step * (SCALE_COLORS.length - 1);
  const from = Math.min(Math.floor(at), SCALE_COLORS.length - 2);
  const start = channels(SCALE_COLORS[from]);
  const end = channels(SCALE_COLORS[from + 1]);
  const mixed = start.map((value, i) => Math.round(value + (end[i] - value) * (at - from)));
  return `#${mixed.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}
