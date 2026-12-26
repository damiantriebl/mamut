import { describe, expect, it } from "vitest";
import { colorColumns, labelColumns, optionsFor } from "./options";
import { info, metadata } from "./testData";

const defaults = (...columns: ReturnType<typeof info>[]) => {
  const { color, label } = optionsFor(columns, null);
  return { color, label };
};

describe("valores iniciales", () => {
  it("elige un título y una categoría", () => {
    expect(optionsFor(metadata.columns, null)).toEqual({
      label: "titulo",
      color: "categoria",
      sample: 2000,
      method: "groups",
    });
  });

  it("prefiere el título al contenido y reconoce nombres compuestos", () => {
    expect(
      defaults(info("texto_completo", "text"), info("Título", "text"), info("docType", "varchar")),
    ).toEqual({ label: "Título", color: "docType" });
  });

  it("no usa la columna del color como texto", () => {
    expect(defaults(info("tipo_documento", "text"), info("cuerpo", "text"))).toEqual({
      label: "cuerpo",
      color: "tipo_documento",
    });
  });

  it("usa un enum o un booleano, y si no hay nada parecido queda sin color", () => {
    const active = info("activo", "bool");
    expect(defaults(active).color).toBe("activo");
    expect(defaults(active, info("nivel", "nivel", { enum_values: ["a"] })).color).toBe("nivel");
    expect(defaults(info("id", "int4"), info("notas", "text"))).toEqual({
      label: "notas",
      color: null,
    });
  });
});

it("no ofrece vectores ni, para el color, columnas que pueden ser enormes", () => {
  const columns = [
    ...metadata.columns,
    info("otro", "halfvec"),
    info("archivo", "bytea"),
    info("datos", "jsonb"),
    info("etiquetas", "_text"),
  ];
  const names = (list: typeof columns) => list.map((c) => c.name);
  expect(names(labelColumns(columns))).toEqual([
    "id", "titulo", "categoria", "puntaje", "datos", "etiquetas",
  ]);
  expect(names(colorColumns(columns))).toEqual(["id", "titulo", "categoria", "puntaje"]);
});

it("respeta lo guardado y descarta lo que ya no vale", () => {
  const saved = { label: null, color: "puntaje", sample: 5000, method: "linear" as const };
  expect(optionsFor(metadata.columns, saved)).toEqual(saved);
  const old = { label: "borrada", color: "embedding", sample: 7, method: "otro" as "linear" };
  expect(optionsFor(metadata.columns, old)).toEqual(optionsFor(metadata.columns, null));
});
