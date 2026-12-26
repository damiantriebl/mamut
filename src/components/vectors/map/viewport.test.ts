import { describe, expect, it } from "vitest";
import { cross, point } from "./testData";
import {
  FIT,
  isSameLayout,
  layoutOf,
  nearest,
  pan,
  reveal,
  toward,
  transformOf,
  zoomAt,
  type View,
} from "./viewport";

const layout = layoutOf(cross);
const size = { width: 600, height: 400 };
const all = () => true;

const onScreen = (index: number, view: View, of = layout) => {
  const { scale, left, top } = transformOf(of, view, size);
  return { x: of.xs[index] * scale + left, y: of.ys[index] * scale + top };
};

describe("encuadre", () => {
  it("muestra todos los puntos, con la y hacia arriba y sin deformar", () => {
    expect(onScreen(0, FIT)).toEqual({ x: 300, y: 200 });
    expect(onScreen(3, FIT)).toEqual({ x: 300, y: 24 });
    expect(onScreen(4, FIT)).toEqual({ x: 300, y: 376 });
    expect(onScreen(1, FIT)).toEqual({ x: 476, y: 200 });
  });

  it("soporta un solo punto y todos en una línea", () => {
    expect(onScreen(0, FIT, layoutOf([point(1, 7, 7)]))).toEqual({ x: 300, y: 200 });
    const line = layoutOf([point(1, 3, 0), point(2, 3, 5)]);
    expect(onScreen(0, FIT, line)).toEqual({ x: 300, y: 376 });
    expect(onScreen(1, FIT, line)).toEqual({ x: 300, y: 24 });
  });

  it("reconoce los mismos puntos", () => {
    expect(isSameLayout(layout, layoutOf(cross))).toBe(true);
    expect(isSameLayout(layout, layoutOf(cross.slice(1)))).toBe(false);
  });
});

describe("acercar y mover", () => {
  it("deja quieto lo que está bajo el cursor", () => {
    const before = onScreen(1, FIT);
    const once = zoomAt(layout, FIT, size, before, 3);
    const twice = zoomAt(layout, once, size, before, 1.7);
    for (const view of [once, twice]) {
      expect(onScreen(1, view).x).toBeCloseTo(before.x);
      expect(onScreen(1, view).y).toBeCloseTo(before.y);
    }
    expect(twice.zoom).toBeCloseTo(5.1);
  });

  it("tiene un tope y al alejar del todo vuelve a mostrar entero", () => {
    const close = zoomAt(layout, FIT, size, { x: 100, y: 100 }, 1e9);
    expect(close.zoom).toBe(200);
    expect(zoomAt(layout, close, size, { x: 0, y: 0 }, 1e-9)).toEqual(FIT);
  });

  it("arrastra la misma cantidad de píxeles, sin perder de vista los puntos", () => {
    const close = zoomAt(layout, FIT, size, { x: 300, y: 200 }, 4);
    const moved = pan(layout, close, size, 30, -20);
    expect(onScreen(0, moved).x).toBeCloseTo(330);
    expect(onScreen(0, moved).y).toBeCloseTo(180);
    expect(pan(layout, close, size, 1e6, 0).x).toBe(-1);
  });

  it("centra un punto solo si no se ve", () => {
    const close = zoomAt(layout, FIT, size, onScreen(0, FIT), 10);
    expect(reveal(layout, close, size, 0)).toBe(close);
    expect(onScreen(1, reveal(layout, close, size, 1)).x).toBeCloseTo(300);
  });
});

describe("encontrar un punto", () => {
  const transform = transformOf(layout, FIT, size);

  it("elige el más cercano dentro del radio", () => {
    expect(nearest(layout, transform, { x: 470, y: 205 }, 14, all)).toBe(1);
    expect(nearest(layout, transform, { x: 400, y: 200 }, 14, all)).toBeNull();
    expect(nearest(layout, transform, { x: 470, y: 205 }, Infinity, (i) => i !== 1)).toBe(0);
  });

  it("va al más cercano en cada dirección", () => {
    expect(toward(layout, 0, "right", all)).toBe(1);
    expect(toward(layout, 0, "left", all)).toBe(2);
    expect(toward(layout, 0, "up", all)).toBe(3);
    expect(toward(layout, 0, "down", all)).toBe(4);
    expect(toward(layout, 1, "right", all)).toBeNull();
    expect(toward(layout, 2, "right", (i) => i !== 0)).toBe(3);
  });
});
