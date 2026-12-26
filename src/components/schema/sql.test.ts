import { describe, expect, it } from "vitest";
import {
  createIndexSql,
  quoteIdent,
  selectSql,
  suggestIndexName,
  viewDefinitionSql,
} from "./sql";

describe("SQL del explorador", () => {
  it("cita los identificadores", () => {
    expect(quoteIdent('Mi "tabla"')).toBe('"Mi ""tabla"""');
    expect(selectSql({ schema: "Ventas", name: 'Pedidos "2026"' })).toBe(
      'SELECT *\nFROM "Ventas"."Pedidos ""2026"""\nLIMIT 100;',
    );
  });

  it("un salto de línea en el nombre no corta el comentario de la definición", () => {
    const view = {
      schema: "public",
      name: "a\nDROP TABLE t; --",
      definition: " SELECT 1;",
      is_materialized: false,
      size_bytes: null,
    };
    expect(viewDefinitionSql(view)).toBe(
      '-- Definición de la vista "public"."a DROP TABLE t; --"\nSELECT 1;\n',
    );
  });

  it("muestra el CREATE INDEX que se va a ejecutar", () => {
    const options = {
      name: "clientes_idx",
      table: { schema: "public", name: "clientes" },
      columns: ["apellido", "Nombre"],
      is_unique: true,
      index_type: "btree",
      where_clause: "activo",
    };
    expect(createIndexSql(options)).toBe(
      'CREATE UNIQUE INDEX "clientes_idx"\nON "public"."clientes" USING btree ("apellido", "Nombre")\nWHERE activo',
    );
    expect(createIndexSql({ ...options, is_unique: false, where_clause: null })).toBe(
      'CREATE INDEX "clientes_idx"\nON "public"."clientes" USING btree ("apellido", "Nombre")',
    );
  });

  it("sugiere un nombre que entra en el límite de Postgres", () => {
    expect(suggestIndexName("clientes", ["apellido", "nombre"])).toBe(
      "clientes_apellido_nombre_idx",
    );
    // El corte cae en el medio de la "ñ".
    expect(suggestIndexName("a".repeat(57), ["ñandú"])).toBe("a".repeat(57) + "_idx");
    expect(suggestIndexName("a".repeat(70), ["b"])).toHaveLength(63);
  });
});
