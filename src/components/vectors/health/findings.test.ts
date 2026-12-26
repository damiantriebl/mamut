import { expect, it } from "vitest";
import type { Metric, VectorQuality } from "@/types/vectors";
import { findProblems, type Diagnosis } from "./findings";
import { COLUMN, INDEX, INDEXES, QUALITY } from "./testData";

const diagnose = (part: Partial<Diagnosis> = {}) =>
  findProblems({
    column: COLUMN,
    quality: QUALITY,
    indexes: { ...INDEXES, indexes: [INDEX] },
    building: false,
    ...part,
  });
const titles = (part: Partial<Diagnosis> = {}) => diagnose(part).map((f) => f.title);

it("con datos sanos y un índice en uso no hay nada que decir", () => {
  expect(diagnose()).toEqual([]);
});

it("pide un índice cuando la tabla es grande, y es grave si es enorme", () => {
  const without = (total: number) =>
    diagnose({ indexes: INDEXES, quality: { ...QUALITY, total } }).map((f) => f.severity);
  expect(without(9_999)).toEqual([]);
  expect(without(20_000)).toEqual(["warning"]);
  expect(without(2_000_000)).toEqual(["serious"]);
});

it("mientras no se analizaron los datos usa la estimación de filas del servidor", () => {
  expect(titles({ quality: null, indexes: INDEXES })).toEqual(["No hay índice y la tabla es grande"]);
  const unknown = { ...COLUMN, row_count: null };
  expect(titles({ quality: null, indexes: INDEXES, column: unknown })).toEqual([]);
});

it("no pide un índice en una vista ni mientras se está creando", () => {
  expect(titles({ indexes: INDEXES, column: { ...COLUMN, relation: "view" } })).toEqual([]);
  expect(titles({ indexes: INDEXES, building: true })).toEqual([]);
});

it("si la tabla no admite índices, dice por qué en vez de mandar a crear uno", () => {
  const note = "Con más de 4.000 dimensiones no hay índice posible.";
  const [finding] = diagnose({ indexes: { ...INDEXES, options: [], note } });
  expect(finding.action).toBe(note);
});

it("un índice a medio crear es grave, salvo que se esté creando", () => {
  const broken = { ...INDEXES, indexes: [INDEX, { ...INDEX, name: "roto", valid: false, scans: 0 }] };
  expect(diagnose({ indexes: broken })).toMatchObject([
    { severity: "serious", title: "El índice roto quedó a medio crear" },
  ]);
  expect(diagnose({ indexes: broken, building: true })).toEqual([]);
});

it("un índice a medio crear no cuenta como índice", () => {
  const broken = { ...INDEXES, indexes: [{ ...INDEX, valid: false }] };
  expect(titles({ indexes: broken })).toContain("No hay índice y la tabla es grande");
});

it("avisa si el índice depende del tamaño y los vectores no están normalizados", () => {
  const histogram = [
    { from: 2, to: 4, rows: 10_000 },
    { from: 4, to: 6, rows: 10_000 },
  ];
  const loose = { ...QUALITY, norms: { min: 2, max: 6, mean: 4, normalized: false, histogram } };
  const using = (metric: Metric, quality: VectorQuality = loose) =>
    diagnose({ quality, indexes: { ...INDEXES, indexes: [{ ...INDEX, metric }] } }).map(
      (f) => f.severity,
    );
  expect(using("inner_product")).toEqual(["warning"]);
  expect(using("l2")).toEqual(["info"]);
  expect(using("cosine")).toEqual([]);
  expect(using("inner_product", QUALITY)).toEqual([]);
  // Todos miden 3: no están normalizados, pero ordenan igual.
  const equal = {
    ...loose,
    norms: { ...loose.norms, min: 3, max: 3, histogram: [{ from: 3, to: 3, rows: 20_000 }] },
  };
  expect(using("inner_product", equal)).toEqual([]);
});

it("ordena de más a menos grave y cuenta sobre las filas miradas", () => {
  const found = diagnose({
    quality: {
      ...QUALITY,
      total: 1_000_000,
      analyzed: 50_000,
      sampled: true,
      nulls: 500,
      zeros: 4,
      duplicates: { extra_rows: 5_000, groups: [] },
    },
    indexes: {
      ...INDEXES,
      indexes: [
        { ...INDEX, scans: 0 },
        { ...INDEX, name: "roto", valid: false },
      ],
    },
  });
  expect(found.map((f) => [f.severity, f.title.replace(/\s/g, " ")])).toEqual([
    ["serious", "El índice roto quedó a medio crear"],
    ["warning", "4 vectores en cero (menos del 0,1 % de la muestra)"],
    ["warning", "5.000 filas repiten el vector de otra (10 % de la muestra)"],
    ["info", "El índice documentos_embedding_idx nunca se usó"],
    ["info", "500 filas sin vector (1 % de la muestra)"],
  ]);
});

it("nombra las dimensiones mezcladas", () => {
  const mixed = (sizes: number[]) =>
    titles({
      quality: { ...QUALITY, dimensions: sizes.map((dimensions) => ({ dimensions, rows: 1 })) },
    });
  expect(mixed([16, 8])).toEqual(["Hay vectores de distinta dimensión: 16 y 8"]);
  expect(mixed([1, 2, 3, 4, 5])).toEqual(["Hay vectores de distinta dimensión: hay 5"]);
});

it("con la tabla vacía o sin vectores dice solo eso", () => {
  const nothing = { ...QUALITY, analyzed: 0, dimensions: [], norms: null };
  expect(titles({ quality: { ...nothing, total: 0 }, indexes: INDEXES })).toEqual([
    "La tabla está vacía",
  ]);
  const nulls = { ...nothing, total: 20_000, analyzed: 20_000, nulls: 20_000 };
  expect(titles({ quality: nulls, indexes: INDEXES })).toEqual(["Ninguna fila tiene vector"]);
});
