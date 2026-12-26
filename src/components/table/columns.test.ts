import { describe, expect, it } from "vitest";
import {
  editorKind,
  fromDateTimeInput,
  fromDraft,
  isRequired,
  isSameValue,
  isWritable,
  toDraft,
  validateDraft,
} from "./columns";
import { column } from "./testData";

describe("editorKind", () => {
  it("elige según el tipo", () => {
    expect(editorKind(column("a", "bool"), "true")).toBe("boolean");
    expect(editorKind(column("a", "estado", { enum_values: ["x"] }), "x")).toBe("enum");
    expect(editorKind(column("a", "jsonb"), "{}")).toBe("json");
    expect(editorKind(column("a", "text"), "x")).toBe("text");
    expect(editorKind(column("a", "numeric"), "1.10")).toBe("line");
    // Todo lo que admita saltos de línea, aunque ahora no tenga ninguno.
    for (const type of ["xml", "_text", "mi_dominio"]) {
      expect(editorKind(column("a", type), "<a/>")).toBe("text");
    }
  });

  it("usa el control nativo de fecha solo si no pierde nada", () => {
    const date = column("d", "date");
    expect(editorKind(date, "2024-01-31")).toBe("date");
    expect(editorKind(date, null)).toBe("date");
    expect(editorKind(date, "infinity")).toBe("line");
    expect(editorKind(date, "0044-03-15 BC")).toBe("line");

    const timestamp = column("t", "timestamp");
    expect(editorKind(timestamp, "2024-01-31 15:30:07")).toBe("datetime");
    expect(editorKind(timestamp, "2024-01-31 15:30:07.123")).toBe("datetime");
    expect(editorKind(timestamp, "2024-01-31 15:30:07.123456")).toBe("line");
    expect(editorKind(column("t", "timestamptz"), "2024-01-31 15:30:07+00")).toBe("line");
    expect(editorKind(column("t", "timestamptz"), null)).toBe("line");
  });
});

it("fromDateTimeInput escribe la fecha como Postgres", () => {
  expect(fromDateTimeInput("2024-01-31T15:30")).toBe("2024-01-31 15:30:00");
  expect(fromDateTimeInput("2024-01-31T15:30:07")).toBe("2024-01-31 15:30:07");
  expect(fromDateTimeInput("2024-01-31T15:30:00.120")).toBe("2024-01-31 15:30:00.12");
  expect(fromDateTimeInput("2024-01-31T15:30:00.000")).toBe("2024-01-31 15:30:00");
  expect(fromDateTimeInput("")).toBe("");
});

describe("isSameValue", () => {
  it("compara como texto, sin redondear", () => {
    const numeric = column("n", "numeric");
    expect(isSameValue(numeric, "1.10", "1.10")).toBe(true);
    expect(isSameValue(numeric, "1.10", "1.1")).toBe(false);
    expect(isSameValue(column("i", "int8"), "9223372036854775807", "9223372036854775806")).toBe(false);
    expect(isSameValue(column("i", "int4"), 5, "5")).toBe(true);
    expect(isSameValue(column("b", "bool"), false, "false")).toBe(true);
  });

  it("NULL no es lo mismo que vacío", () => {
    const text = column("t", "text");
    expect(isSameValue(text, null, null)).toBe(true);
    expect(isSameValue(text, null, "")).toBe(false);
    expect(isSameValue(text, "", null)).toBe(false);
  });

  it("en JSON los espacios no cuentan", () => {
    const json = column("j", "jsonb");
    expect(isSameValue(json, '{"a":1}', '{\n  "a": 1\n}')).toBe(true);
    expect(isSameValue(json, '{"a":1}', '{"a":2}')).toBe(false);
  });
});

it("el borrador de un JSON se abre indentado y sin redondear", () => {
  expect(toDraft(column("j", "jsonb"), '{"id":9223372036854775807}')).toBe(
    '{\n  "id": 9223372036854775807\n}',
  );
});

it("fromDraft restaura los saltos de línea de Windows", () => {
  expect(fromDraft("a\r\nb", "a\nc")).toBe("a\r\nc");
  expect(fromDraft("a\nb", "a\nc")).toBe("a\nc");
  expect(fromDraft("a\r\nb", null)).toBeNull();
});

it("validateDraft avisa lo que se puede saber sin la base", () => {
  expect(validateDraft(column("t", "text"), "")).toBeNull();
  expect(validateDraft(column("n", "int4"), "")).toMatch(/elegí NULL/);
  expect(validateDraft(column("n", "int4", { is_nullable: false }), null)).toMatch(/no admite NULL/);
  expect(validateDraft(column("j", "json"), "{")).toMatch(/JSON/);
  expect(validateDraft(column("j", "json"), "{}")).toBeNull();

  const vector = column("v", "vector", { data_type: "extensions.vector(3)" });
  expect(validateDraft(vector, "[1,2,3]")).toBeNull();
  expect(validateDraft(vector, "[1,2]")).toMatch(/tiene 2 dimensiones y la columna.* de 3/);
  expect(validateDraft(vector, "1,2,3")).toMatch(/No es un vector/);
  expect(validateDraft(vector, "")).toMatch(/elegí NULL/);
  expect(validateDraft(vector, null)).toBeNull();
});

it("isWritable e isRequired", () => {
  expect(isWritable(column("a", "int4", { is_identity: true, identity_always: true }))).toBe(false);
  expect(isWritable(column("a", "int4", { is_generated: true }))).toBe(false);
  expect(isWritable(column("a", "int4", { is_identity: true }))).toBe(true);
  expect(isRequired(column("a", "text", { is_nullable: false }))).toBe(true);
  expect(isRequired(column("a", "text", { is_nullable: false, default_value: "''::text" }))).toBe(false);
  expect(isRequired(column("a", "int4", { is_nullable: false, is_identity: true }))).toBe(false);
});
