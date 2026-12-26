import { describe, expect, it } from "vitest";
import type { VectorColumn, VectorIndex, VectorSearch } from "@/types/vectors";
import { describeSearch } from "./summary";
import { found, vectorColumn, vectorIndex } from "./testData";
import type { SearchOptions } from "./useVectorSearch";

const rows = (count: number) =>
  Array.from({ length: count }, (_, i): [number, number] => [i + 1, (i + 1) / 10]);

function describeIt(
  response: VectorSearch,
  {
    options,
    column,
    indexes = [vectorIndex()],
    outdated = false,
  }: {
    options?: Partial<SearchOptions>;
    column?: Partial<VectorColumn>;
    indexes?: VectorIndex[] | null;
    outdated?: boolean;
  } = {},
) {
  const search = {
    origin: { source: { kind: "row" as const, key: { id: 7 } }, label: null },
    options: { metric: "cosine" as const, limit: 10, filters: [], compare: true, ...options },
    response,
    version: 0,
  };
  return describeSearch(search, { ...vectorColumn, ...column }, indexes ?? undefined, outdated)
    .map(({ tone, text }) => `${tone}: ${text}`)
    .join("\n");
}

const filters = [{ column: "titulo", operator: "=" as const, value: "x" }];

describe("describeSearch: con índice", () => {
  it("dice cuál usó, los tiempos y que encontró todas", () => {
    const text = describeIt(found(rows(10), { index: "por_coseno", missing: [] }));
    expect(text).toContain("Usó el índice por_coseno y tardó 3 ms.");
    expect(text).toContain("Sin el índice, comparando todas las filas, tarda 1,3 s.");
    expect(text).toContain("good: El índice encontró las 10 más cercanas.");
    expect(text).not.toContain("warning");
  });

  it("si se salteó alguna, dice cuántas y qué subir según el tipo de índice", () => {
    const response = found(rows(10), { index: "por_coseno", missing: [[99, 0.25]] });
    const text = describeIt(response);
    expect(text).toContain("warning: El índice encontró 9 de las 10 más cercanas.");
    expect(text).toContain("La que faltó está marcada");
    expect(text).toContain("subí hnsw.ef_search:");
    expect(describeIt(response, { indexes: [vectorIndex({ method: "ivfflat" })] })).toContain(
      "subí ivfflat.probes:",
    );
    expect(describeIt(response, { indexes: null })).toContain(
      "hnsw.ef_search o ivfflat.probes, según el índice",
    );
  });

  it("si no encontró ninguna, no dice «0»", () => {
    const response = found([], { index: "por_coseno", missing: [] });
    response.exact = { ...response.exact!, hits: 0, expected: 10 };
    expect(describeIt(response)).toContain("no encontró ninguna de las 10 más cercanas");
  });

  it("sin comparar, avisa que puede faltar alguna", () => {
    expect(describeIt(found(rows(10), { index: "por_coseno" }))).toContain(
      "compará con la búsqueda exacta",
    );
  });

  it("si devolvió menos que las pedidas, explica por qué", () => {
    const few = describeIt(found(rows(4), { index: "por_coseno" }), { options: { filters } });
    expect(few).toContain("warning: El índice devolvió 4 filas de las 10 pedidas.");
    expect(few).toContain("recién después aplica los filtros");
    expect(describeIt(found(rows(4), { index: "por_coseno" }))).toContain(
      "no puede devolver más que esas",
    );

    // Con la comparación se sabe que no había más: no es culpa del índice.
    const all = describeIt(found(rows(4), { index: "por_coseno", missing: [] }));
    expect(all).toContain("solo hay 4 filas para comparar, sin contar la de partida");
    expect(all).not.toContain("warning");
  });
});

describe("describeSearch: sin índice", () => {
  it("dice que es exacto y qué falta para que use uno", () => {
    expect(describeIt(found(rows(10)), { indexes: [] })).toMatch(
      /Comparó todas las filas y tardó 3 ms: el resultado es exacto\.\nplain: La columna no tiene un índice/,
    );
    expect(describeIt(found(rows(10)), { options: { metric: "l2" } })).toContain(
      "No hay un índice para Euclidiana (L2): el que hay es para Coseno.",
    );
    expect(describeIt(found(rows(10)), { indexes: [vectorIndex({ valid: false })] })).toContain(
      "quedó a medio crear",
    );
    expect(describeIt(found(rows(10)))).toContain("Postgres prefirió no usarlo");
    expect(
      describeIt(found(rows(10)), { indexes: [vectorIndex({ predicate: "(activo)" })] }),
    ).toContain("abarca solo las que cumplen (activo).");
  });

  it("no explica con los índices de ahora una búsqueda de antes", () => {
    expect(describeIt(found(rows(10)), { outdated: true })).toBe(
      "plain: Comparó todas las filas y tardó 3 ms: el resultado es exacto.",
    );
  });

  it("en una vista no habla de crear índices", () => {
    const text = describeIt(found(rows(10)), { column: { relation: "view" }, indexes: [] });
    expect(text).toBe("plain: Comparó todas las filas y tardó 3 ms: el resultado es exacto.");
  });

  it("cuenta las que hay si son menos que las pedidas", () => {
    expect(describeIt(found(rows(1)), { options: { filters } })).toContain(
      "Se pidieron 10, pero con estos filtros solo hay 1 fila para comparar",
    );
    expect(describeIt(found([]))).toContain("No hay otra fila con vector para comparar.");
    expect(describeIt(found([]), { options: { filters } })).toContain(
      "Ninguna otra fila con vector cumple los filtros.",
    );
  });
});

describe("describeSearch: datos raros", () => {
  it("explica las filas sin distancia", () => {
    expect(describeIt(found([[1, 0.1], [2, null]]))).toContain("1 fila no tiene distancia");
    expect(describeIt(found([[1, 0.1], [2, null], [3, null]]))).toContain(
      "2 filas no tienen distancia",
    );
    expect(describeIt(found([[1, null], [2, null]]))).toContain("Ninguna fila tiene distancia");
  });

  it("dice con qué dimensión comparó si la columna no la fija", () => {
    expect(describeIt(found(rows(10)), { column: { dimensions: null } })).toContain(
      "solo las filas de 3 dimensiones",
    );
  });
});
