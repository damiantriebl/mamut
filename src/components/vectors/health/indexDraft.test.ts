import { expect, it } from "vitest";
import { change, draftName, initialDraft, parameterErrors, toRequest } from "./indexDraft";
import { COLUMN, INDEXES } from "./testData";

const draft = initialDraft(INDEXES, false);
const edit = (part: Parameters<typeof change>[1], from = draft) =>
  change(from, part, INDEXES.options);

it("empieza con lo más recomendado y los valores por defecto de pgvector", () => {
  expect(toRequest(draft, COLUMN, 384)).toMatchObject({
    name: "documentos_embedding_hnsw_cosine_idx",
    method: "hnsw",
    stored_as: "vector",
    dimensions: 384,
    metric: "cosine",
    m: 16,
    ef_construction: 64,
    lists: null,
    concurrently: false,
  });
});

it("al cambiar de método deja solo combinaciones que existen", () => {
  const half = edit({ stored_as: "halfvec", metric: "l1" });
  expect(half).toMatchObject({ stored_as: "halfvec", metric: "l1" });
  const ivfflat = edit({ method: "ivfflat" }, half);
  expect(ivfflat).toMatchObject({ stored_as: "vector", metric: "cosine" });
  expect(toRequest(ivfflat, COLUMN, 384)).toMatchObject({ m: null, ef_construction: null, lists: 20 });
});

it("el nombre sigue a lo elegido hasta que se escribe uno", () => {
  expect(draftName(edit({ metric: "l2" }), COLUMN)).toBe("documentos_embedding_hnsw_l2_idx");
  expect(draftName(edit({ metric: "l2" }, edit({ name: "mio" })), COLUMN)).toBe("mio");
});

it("explica los parámetros fuera de rango, solo los del método elegido", () => {
  expect(parameterErrors(draft)).toEqual({});
  expect(parameterErrors(edit({ m: "1.5" })).m).toContain("entre 2 y 100");
  expect(parameterErrors(edit({ m: "" })).m).toBeDefined();
  expect(parameterErrors(edit({ m: "40" })).ef_construction).toContain("al menos el doble de m: 80");
  expect(parameterErrors(edit({ method: "ivfflat", m: "" }))).toEqual({});
  expect(parameterErrors(edit({ method: "ivfflat", lists: "0" })).lists).toBeDefined();
});
