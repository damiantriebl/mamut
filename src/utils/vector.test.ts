import { describe, expect, it } from "vitest";
import {
  formatComponent,
  isVectorType,
  parseVector,
  vectorBars,
  vectorProblem,
  vectorStats,
  vectorSummary,
  type NumericVectorType,
  type ParsedVector,
} from "./vector";

const read = (text: string, type: NumericVectorType = "vector") => {
  const vector = parseVector(text, type);
  if ("problem" in vector) throw new Error(vector.problem);
  return vector;
};

it("reconoce los tipos de pgvector que son listas de números", () => {
  expect(["vector", "halfvec", "sparsevec"].every(isVectorType)).toBe(true);
  expect(["bit", "_vector", "text", undefined].some(isVectorType)).toBe(false);
});

describe("vectorSummary", () => {
  it("muestra las dimensiones y los primeros números", () => {
    const text = `[0.012345,-0.0341,0.002${",0.5".repeat(1533)}]`;
    expect(vectorSummary(text, "vector")).toBe("1536 d · [0,012, -0,034, 0,002, …]");
    expect(vectorSummary("[1,2,3]", "halfvec")).toBe("3 d · [1, 2, 3]");
    expect(vectorSummary("[1234.5678]", "vector")).toBe("1 d · [1234,568]");
    expect(vectorSummary("[-0.00001,1e-08]", "vector")).toBe("2 d · [0, 0]");
  });

  it("de un sparsevec dice cuántos componentes tiene sobre cuántas dimensiones", () => {
    expect(vectorSummary("{1:0.5,3:2}/1000", "sparsevec")).toBe("2 de 1000 d · {1:0,5, 3:2}");
    expect(vectorSummary("{1:1,2:1,3:1,9:1}/30522", "sparsevec")).toBe(
      "4 de 30522 d · {1:1, 2:1, 3:1, …}",
    );
    expect(vectorSummary("{}/5", "sparsevec")).toBe("0 de 5 d · {}");
  });

  it("no inventa un resumen de otro tipo que se llame igual", () => {
    expect(vectorSummary("(1,2)", "vector")).toBeNull();
    expect(vectorSummary("", "vector")).toBeNull();
  });
});

describe("parseVector", () => {
  it("acepta lo mismo que Postgres", () => {
    expect(read(" [1., .5 ,\n+1,-1e2] ").values).toEqual([1, 0.5, 1, -100]);
    expect(read("{ 3 : 2 , 1:-0.5 } / 5", "sparsevec")).toEqual({
      dimensions: 5,
      values: [2, -0.5],
      positions: [2, 0],
    });
    expect(read("{}/5", "sparsevec").dimensions).toBe(5);
  });

  it.each([
    ["1,2,3", /entre corchetes/],
    ["[1,2", /corchete del final/],
    ["1,2]", /corchete del principio/],
    ["[]", /al menos una dimensión/],
    ["[1,,2]", /componente 2 está vacío/],
    ["[1,2,]", /componente 3 está vacío/],
    ["[1,hola]", /componente 2 no es un número: «hola»/],
    ["[1 2]", /componente 1 no es un número/],
    ["[0x10]", /no es un número/],
    ["[1,NaN]", /componente 2 es NaN: .*finitos/],
    ["[-Infinity]", /finitos/],
    ["[1e39]", /demasiado grande/],
    ["[70000]", null],
    ["{1:2}/3", /entre corchetes/],
  ])("explica por qué %s no es un vector", (text, problem) => {
    const found = vectorProblem(text, "vector", "vector");
    if (problem) expect(found).toMatch(problem);
    else expect(found).toBeNull();
  });

  it.each([
    ["[1,2]", /entre llaves/],
    ["{1:1}", /cantidad de dimensiones/],
    ["{1:}/5", /posición 1 está vacío/],
    ["{1:a}/5", /posición 1 no es un número/],
    ["{0:1}/5", /posición 0 no existe: van de 1 a 5/],
    ["{6:1}/5", /posición 6 no existe/],
    ["{1:1,1:2}/5", /posición 1 está repetida/],
    ["{1:1,2}/5", /No se entiende «2»/],
    ["{:1}/5", /No se entiende/],
    ["{}/0", /al menos una dimensión/],
  ])("explica por qué %s no es un vector disperso", (text, problem) => {
    expect(vectorProblem(text, "sparsevec", "sparsevec")).toMatch(problem);
  });
});

it("halfvec guarda números más chicos, y un texto largo no llena la pantalla", () => {
  expect(vectorProblem("[70000]", "halfvec", "halfvec")).toMatch(/demasiado grande/);
  expect(vectorProblem("[65504]", "halfvec", "halfvec")).toBeNull();
  expect(vectorProblem(`[${"x".repeat(500)}]`, "vector", "vector")!.length).toBeLessThan(80);
});

it("vectorProblem compara con la dimensión de la columna, si la declara", () => {
  expect(vectorProblem("[1,2,3]", "vector", "vector(3)")).toBeNull();
  expect(vectorProblem("[1,2,3]", "vector", "vector")).toBeNull();
  expect(vectorProblem("[1,2]", "vector", "extensions.vector(384)")).toMatch(
    /tiene 2 dimensiones y la columna guarda vectores de 384/,
  );
  expect(vectorProblem("[1]", "halfvec", '"Mi (esquema)".halfvec(3)')).toMatch(/tiene 1 dimensión /);
  expect(vectorProblem("{1:1}/5", "sparsevec", "sparsevec(1000)")).toMatch(/vectores de 1\.000/);
});

describe("vectorStats", () => {
  it("calcula norma, extremos, media y ceros", () => {
    expect(vectorStats(read("[3,-4,0,0]"))).toEqual({
      norm: 5,
      normalized: false,
      min: -4,
      max: 3,
      mean: -0.25,
      zeros: 2,
    });
  });

  it("en un sparsevec cuenta los ceros que no están escritos", () => {
    expect(vectorStats(read("{2:3,4:4}/10", "sparsevec"))).toMatchObject({
      norm: 5,
      min: 0,
      max: 4,
      mean: 0.7,
      zeros: 8,
    });
    expect(vectorStats(read("{}/4", "sparsevec"))).toMatchObject({ min: 0, max: 0, zeros: 4 });
  });

  it("da por normalizado el que solo perdió decimales", () => {
    expect(vectorStats(read("[0.6,0.8]")).normalized).toBe(true);
    expect(vectorStats(read("[0.5774,0.5774,0.5774]")).normalized).toBe(true);
    expect(vectorStats(read("[0.6,0.81]")).normalized).toBe(false);
    expect(vectorStats(read("[0,0]")).normalized).toBe(false);
  });
});

describe("vectorBars", () => {
  it("con lugar de sobra hay una barra por componente", () => {
    expect(vectorBars(read("[1,-2]"), 10)).toEqual([
      { from: 1, to: 1, min: 1, max: 1 },
      { from: 2, to: 2, min: -2, max: -2 },
    ]);
  });

  it("si no entran, junta componentes seguidos sin perder los extremos", () => {
    expect(vectorBars(read("[1,-2,3,4,5]"), 3)).toEqual([
      { from: 1, to: 2, min: -2, max: 1 },
      { from: 3, to: 4, min: 3, max: 4 },
      { from: 5, to: 5, min: 5, max: 5 },
    ]);
  });

  it("un sparsevec enorme no reserva lugar para sus ceros", () => {
    const huge: ParsedVector = read("{1:2,1000000000:-3}/1000000000", "sparsevec");
    const bars = vectorBars(huge, 100);
    expect(bars).toHaveLength(100);
    expect(bars[0]).toMatchObject({ min: 0, max: 2 });
    expect(bars[50]).toMatchObject({ min: 0, max: 0 });
    expect(bars[99]).toMatchObject({ min: -3, max: 0, to: 1_000_000_000 });
  });
});

it("formatComponent no escribe veinte ceros", () => {
  expect(formatComponent(0.123456)).toBe("0,1235");
  expect(formatComponent(0)).toBe("0");
  expect(formatComponent(1.5e-18)).toBe("1,5E-18");
});
