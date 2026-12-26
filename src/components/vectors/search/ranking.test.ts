import { describe, expect, it } from "vitest";
import { barLengths, rankRows } from "./ranking";
import { found } from "./testData";

describe("barLengths", () => {
  it("parte de cero: el doble de largo es el doble de lejos", () => {
    expect(barLengths([0.1, 0.2, 0.4])).toEqual([0.25, 0.5, 1]);
  });

  it("con negativas parte de la más cercana", () => {
    expect(barLengths([-3, -2, -1])).toEqual([0, 0.5, 1]);
    expect(barLengths([-1, 0, 3])).toEqual([0, 0.25, 1]);
  });

  it("no divide por cero ni se confunde con las que no tienen distancia", () => {
    expect(barLengths([0, 0])).toEqual([0, 0]);
    expect(barLengths([-1, -1])).toEqual([0, 0]);
    expect(barLengths([1, null])).toEqual([1, 0]);
    expect(barLengths([null, null])).toEqual([0, 0]);
    expect(barLengths([])).toEqual([]);
  });
});

describe("rankRows", () => {
  it("intercala las que faltaron según su distancia y deja al final las que no tienen", () => {
    const rows = rankRows(
      found([[1, 0.1], [2, 0.3], [3, null]], { index: "por_coseno", missing: [[9, 0.2], [8, 0.3]] }),
    );
    expect(rows.map((row) => row.key?.id)).toEqual([1, 9, 2, 8, 3]);
    expect(rows.map((row) => row.missed)).toEqual([false, true, false, true, false]);
  });

  it("en una vista no hay claves, y -0 es 0", () => {
    const [row] = rankRows({ ...found([[1, -0]]), keys: [] });
    expect(row.key).toBeNull();
    expect(Object.is(row.distance, 0)).toBe(true);
  });
});
