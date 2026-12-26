import { describe, expect, it } from "vitest";
import { readPasted } from "./pastedVector";

const problem = (...args: Parameters<typeof readPasted>) => {
  const pasted = readPasted(...args);
  return pasted && "problem" in pasted ? pasted.problem : null;
};

describe("readPasted", () => {
  it("acepta corchetes o no, espacios y saltos de línea", () => {
    const expected = { text: "[1,-2.5,.5]", dimensions: 3 };
    expect(readPasted("[1,-2.5,.5]", "vector", 3)).toEqual(expected);
    expect(readPasted("  [ 1,\n  -2.5,\r\n\t.5 ]\n", "vector", 3)).toEqual(expected);
    expect(readPasted("1, -2.5, .5", "vector", null)).toEqual(expected);
  });

  it("no toca los dígitos", () => {
    expect(readPasted("[1e-5, 2.5E+3, -0.12345678901234567890]", "vector", null)).toEqual({
      text: "[1e-5,2.5E+3,-0.12345678901234567890]",
      dimensions: 3,
    });
  });

  it("acepta 3.072 componentes, y si no son los de la columna dice cuántos hay", () => {
    const values = Array.from({ length: 3072 }, (_, i) => String(Math.sin(i))).join(", ");
    expect(readPasted(`[${values}]`, "vector", 3072)).toMatchObject({ dimensions: 3072 });
    expect(problem(`[${values}]`, "vector", 1536)).toMatch(/3\.072 dimensiones.*de 1\.536/);
    expect(problem("7", "vector", 3)).toMatch(/tiene 1 dimensión /);
  });

  it("sin nada escrito no hay error", () => {
    expect(readPasted("", "vector", 3)).toBeNull();
    expect(readPasted(" \n ", "vector", 3)).toBeNull();
  });

  it("dice qué está mal, también sin corchetes", () => {
    expect(problem("1, 2,", "vector", null)).toMatch(/componente 3 está vacío/);
    expect(problem("[1, 2, 3", "vector", null)).toMatch(/corchete del final/);
    expect(problem("1, 2, 3]", "vector", null)).toMatch(/corchete del principio/);
  });

  it("en un sparsevec acepta su formato o una lista común", () => {
    expect(readPasted(" { 1:0.5, 7 : 2e-3 } / 1000 ", "sparsevec", 1000)).toEqual({
      text: "{1:0.5,7:2e-3}/1000",
      dimensions: 1000,
    });
    const list = { text: "{1:0,2:0.5}/2", dimensions: 2 };
    expect(readPasted("[0, 0.5]", "sparsevec", 2)).toEqual(list);
    expect(readPasted("0, 0.5", "sparsevec", 2)).toEqual(list);
    expect(problem("{1:0.5}/10", "sparsevec", 1000)).toMatch(/tiene 10 dimensiones/);
    expect(problem("{1:0.5}/10", "vector", null)).toMatch(/formato de sparsevec/);
  });
});
