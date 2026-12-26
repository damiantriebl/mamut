import { describe, expect, it } from "vitest";
import type { CellValue } from "@/types/database";
import { colorPoints } from "./coloring";
import { CATEGORY_COLORS, NULL_COLOR, OTHER_COLOR, SCALE_COLORS, scaleColor } from "./palette";
import { info } from "./testData";

const NONE = new Map<string, number>();
const HIGHEST = SCALE_COLORS[SCALE_COLORS.length - 1];
const repeat = (value: CellValue, times: number) => new Array<CellValue>(times).fill(value);
const summary = (coloring: ReturnType<typeof colorPoints>) =>
  coloring.groups.map(({ label, count }) => [label, count]);

describe("categorías", () => {
  it("nombra las ocho más frecuentes, junta el resto y distingue NULL", () => {
    const values = [
      ...Array.from({ length: 10 }, (_, i) => repeat(`c${i}`, 20 - i)).flat(),
      null,
      null,
    ];
    const coloring = colorPoints(values, info("tipo", "text"), NONE);
    expect(summary(coloring)).toEqual([
      ["c0", 20], ["c1", 19], ["c2", 18], ["c3", 17], ["c4", 16], ["c5", 15], ["c6", 14], ["c7", 13],
      ["Otras", 12 + 11],
      ["NULL", 2],
    ]);
    expect(new Set(coloring.groups.map(({ color }) => color)).size).toBe(10);
    expect(coloring.groups[8].title).toBe("2 valores menos frecuentes");
    expect(coloring.colors[values.indexOf("c9")]).toBe(OTHER_COLOR);
    expect(coloring.colors[values.length - 1]).toBe(NULL_COLOR);
  });

  it("al filtrar, los valores que siguen conservan su color", () => {
    const all = colorPoints(["a", "a", "a", "b", "b", "c"], info("tipo", "text"), NONE);
    const fewer = colorPoints(["c", "c", "b", "nuevo"], info("tipo", "text"), all.slots);
    const color = (coloring: typeof all, label: string) =>
      coloring.groups.find((group) => group.label === label)!.color;
    expect(color(fewer, "b")).toBe(color(all, "b"));
    expect(color(fewer, "c")).toBe(color(all, "c"));
    expect(color(fewer, "nuevo")).toBe(CATEGORY_COLORS[0]);
  });

  it("no confunde un valor con NULL, con Otras ni con el texto vacío", () => {
    const coloring = colorPoints(["null", null, "other", ""], info("tipo", "text"), NONE);
    expect(summary(coloring)).toEqual([
      ["(texto vacío)", 1], ["null", 1], ["other", 1], ["NULL", 1],
    ]);
    expect(coloring.groupOf).toEqual([1, 3, 2, 0]);
  });

  it("trata como categorías un booleano, un número con pocos valores y una clave foránea", () => {
    expect(summary(colorPoints([true, false, true], info("activo", "bool"), NONE))).toEqual([
      ["true", 2], ["false", 1],
    ]);
    expect(colorPoints([1, 2, 3, 1], info("nivel", "int4"), NONE).scale).toBeNull();
    const ids = Array.from({ length: 30 }, (_, i) => i);
    const foreign = info("autor_id", "int4", { is_foreign_key: true });
    expect(colorPoints(ids, foreign, NONE).scale).toBeNull();
  });
});

describe("escala", () => {
  it("ordena los números aunque lleguen como texto", () => {
    const values = ["9007199254740993", "10", 9, "2.5", 100, 1, 3, 4, 5, 6, null];
    const { scale, colors, groups, groupOf } = colorPoints(values, info("n", "numeric"), NONE);
    expect(scale).toEqual({ from: "1", to: "9.007.199.254.740.992" });
    expect(colors[0]).toBe(HIGHEST);
    expect(colors[5]).toBe(SCALE_COLORS[0]);
    expect(groupOf.slice(0, 10)).toEqual(new Array(10).fill(-1));
    expect(groups.map(({ kind, count }) => [kind, count])).toEqual([["null", 1]]);
  });

  it("no deja que un valor extremo aplaste a los demás", () => {
    const values = [...Array.from({ length: 100 }, (_, i) => i), 1_000_000];
    const { scale, colors } = colorPoints(values, info("n", "int8"), NONE);
    expect(scale).toEqual({ from: "≤ 2", to: "≥ 98" });
    expect(colors[50]).toBe(scaleColor(0.5));
    expect(colors[100]).toBe(HIGHEST);
  });

  it("aparta lo que no tiene lugar en la escala", () => {
    const values = ["NaN", "Infinity", 1, 2, 3, 4, 5, 6, 7, 8];
    const { groups, colors } = colorPoints(values, info("n", "float8"), NONE);
    expect(groups).toMatchObject([{ label: "Fuera de la escala", count: 2 }]);
    expect(colors.slice(0, 2)).toEqual([OTHER_COLOR, OTHER_COLOR]);
  });

  it("ordena las fechas, con zona horaria o sin ella", () => {
    const values = Array.from({ length: 9 }, (_, i) => `2026-0${i + 1}-15 10:00:00.5-03`);
    const { scale, colors } = colorPoints(values, info("creado", "timestamptz"), NONE);
    expect(scale).toEqual({ from: "2026-01-15", to: "2026-09-15" });
    expect(colors[0]).toBe(SCALE_COLORS[0]);
    expect(colors[8]).toBe(HIGHEST);
    const days = Array.from({ length: 9 }, (_, i) => `2026-01-0${i + 1}`);
    expect(colorPoints(days, info("dia", "date"), NONE).scale?.to).toBe("2026-01-09");
  });

  it("los extremos nunca se leen iguales", () => {
    const scaleOf = (values: CellValue[], type: string) =>
      colorPoints(values, info("n", type), NONE).scale;
    const nine = Array.from({ length: 9 }, (_, i) => i + 1);
    expect(scaleOf(nine.map((i) => i / 100_000), "float8")).toEqual({ from: "0,00001", to: "0,00009" });
    expect(scaleOf(nine.map((i) => 0.5 + i / 10_000), "float8")).toEqual({ from: "0,5001", to: "0,5009" });
    expect(scaleOf(nine.map((i) => `2026-01-15 1${i}:00:00.5-03`), "timestamptz")).toEqual({
      from: "2026-01-15 11:00",
      to: "2026-01-15 19:00",
    });
    expect(scaleOf(nine.map((i) => `2026-01-15 10:00:0${i}`), "timestamp")).toEqual({
      from: "2026-01-15 10:00:01",
      to: "2026-01-15 10:00:09",
    });
  });
});
