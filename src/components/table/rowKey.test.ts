import { describe, expect, it } from "vitest";
import { canApply, describeFilter } from "./filters";
import { scrollToReveal, visibleColumns, visibleRange, withExtra } from "./gridLayout";
import { describeValues, isSameKey, referencesFrom, rowKey } from "./rowKey";
import { column, primaryKey } from "./testData";

describe("rowKey", () => {
  it("toma los valores tal como vienen, en claves compuestas", () => {
    const metadata = {
      columns: [column("nota", "text"), primaryKey("pedido", "int8"), primaryKey("linea")],
      foreign_keys: [],
    };
    const key = rowKey(["x", "9223372036854775807", 2], ["nota", "pedido", "linea"], metadata)!;
    expect(key).toEqual({ pedido: "9223372036854775807", linea: 2 });
    expect(isSameKey(key, { pedido: "9223372036854775807", linea: 2 })).toBe(true);
    expect(isSameKey(key, { pedido: "9223372036854775807", linea: 3 })).toBe(false);
  });

  it("sin clave primaria devuelve null", () => {
    expect(rowKey(["x"], ["nota"], { columns: [column("nota", "text")], foreign_keys: [] })).toBeNull();
  });
});

it("describeValues distingue NULL de vacío", () => {
  expect(describeValues({ id: 1, a: null, b: "" })).toBe("id = 1\na = NULL\nb = (texto vacío)");
});

describe("referencesFrom", () => {
  const foreignKey = {
    name: "fk",
    columns: ["pais", "ciudad"],
    referenced_schema: "geo",
    referenced_table: "ciudades",
    referenced_columns: ["cod_pais", "cod"],
  };

  it("arma la clave compuesta con los nombres de la otra tabla", () => {
    expect(referencesFrom("ciudad", [7, "AR"], ["ciudad", "pais"], [foreignKey])).toEqual([
      { foreignKey, values: { cod_pais: "AR", cod: 7 } },
    ]);
  });

  it("no hay relación si falta una parte de la clave o la columna no participa", () => {
    expect(referencesFrom("ciudad", [7, null], ["ciudad", "pais"], [foreignKey])).toEqual([]);
    expect(referencesFrom("otra", [7, "AR"], ["ciudad", "pais"], [foreignKey])).toEqual([]);
  });
});

it("los filtros se leen en español", () => {
  expect(describeFilter({ column: "email", operator: "CONTAINS", value: "gmail" })).toBe(
    'email contiene "gmail"',
  );
  expect(describeFilter({ column: "baja", operator: "IS NULL", value: "" })).toBe("baja es NULL");
  expect(canApply("=", "", column("n", "int4"))).toBe(false);
  expect(canApply("=", "", column("t", "text"))).toBe(true);
  expect(canApply("IS NULL", "", column("n", "int4"))).toBe(true);
});

it("ventana de columnas", () => {
  const widths = [100, 100, 100, 100, 100, 100];
  expect(visibleColumns(widths, 0, Infinity)).toEqual({ start: 0, end: 6 });
  expect(visibleColumns(widths, 0, 150)).toEqual({ start: 0, end: 3 });
  expect(visibleColumns(widths, 250, 100)).toEqual({ start: 1, end: 5 });
  expect(visibleColumns(widths, 9_999, 100)).toEqual({ start: 4, end: 6 });
  expect(visibleColumns([], 0, 100)).toEqual({ start: 0, end: 0 });
  expect(withExtra(2, 4, 0)).toEqual([0, 2, 3]);
  expect(withExtra(2, 4, 5)).toEqual([2, 3, 5]);
  expect(withExtra(2, 4, 3)).toEqual([2, 3]);
  expect(withExtra(0, 0, -1)).toEqual([]);
});

it("ventana de filas y scroll hasta una celda", () => {
  expect(visibleRange(0, 280, 5)).toEqual({ start: 0, end: 5 });
  expect(visibleRange(100, 280, 10_000)).toEqual({ start: 90, end: 120 });
  expect(visibleRange(9_999, 280, 20)).toEqual({ start: 0, end: 20 });
  expect(scrollToReveal(100, 50, 80, 10)).toBe(80);
  expect(scrollToReveal(100, 50, 160, 10)).toBe(120);
  expect(scrollToReveal(100, 50, 110, 10)).toBe(100);
  expect(scrollToReveal(100, 50, 200, 80)).toBe(200);
});
