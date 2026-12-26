import { expect, it } from "vitest";
import { ticks } from "./scale";
import { formatMs, formatPercent } from "./words";

it("elige marcas redondas dentro del rango", () => {
  expect(ticks(0, 6000, 3)).toEqual([0, 2000, 4000, 6000]);
  expect(ticks(0.9, 1, 4)).toEqual([0.9, 0.95, 1]);
  expect(ticks(0, 0.7, 4)).toEqual([0, 0.2, 0.4, 0.6]);
  expect(ticks(0, 0, 3)).toEqual([0]);
});

it("no dice que son todos cuando falta alguno, ni que no hay cuando hay", () => {
  const percent = (ratio: number) => formatPercent(ratio).replace(/\s/g, " ");
  expect(percent(1)).toBe("100 %");
  expect(percent(0.9999)).toBe("99,9 %");
  expect(percent(0.0156)).toBe("1,6 %");
  expect(percent(0.00002)).toBe("menos del 0,1 %");
  expect(percent(0)).toBe("0 %");
});

it("muestra los tiempos con la precisión que se puede leer", () => {
  expect([0.0342, 5.84, 48.3, 1500].map(formatMs)).toEqual(["0,034 ms", "5,8 ms", "48 ms", "1,5 s"]);
});
