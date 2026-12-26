import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useQueryHistory } from "./useQueryHistory";
import { useTabManager } from "./useTabManager";

const SECRETS = [
  "ALTER ROLE ana PASSWORD 'clave-secreta'",
  "alter role ana password E'clave-secreta'",
  "ALTER ROLE ana PASSWORD $$clave-secreta$$",
  "CREATE USER MAPPING FOR ana SERVER s OPTIONS (user 'ana', password 'clave-secreta')",
  "CREATE SUBSCRIPTION s CONNECTION 'host=x password=clave-secreta' PUBLICATION p",
  "INSERT INTO usuarios (email, password) VALUES ('a@b.c', 'clave-secreta')",
  "UPDATE usuarios SET user_password = 'clave-secreta'",
  "SELECT dblink_connect('postgresql://ana:clave-secreta@host/base')",
  `UPDATE usuarios SET "password" = 'clave-secreta'`,
  `UPDATE usuarios SET (email, "password") = ('a@b.c', 'clave-secreta')`,
  "ALTER ROLE ana PASSWORD /* nueva */ 'clave-secreta'",
  "ALTER ROLE ana PASSWORD -- nueva\n 'clave-secreta'",
  "ALTER ROLE ana PASSWORD '--clave-secreta'",
  `UPDATE servicios SET datos = '{"password": "clave-secreta"}'`,
  "INSERT INTO usuarios (email /* (único) */, password) VALUES ('a@b.c', 'clave-secreta')",
  "UPDATE usuarios SET contraseña = 'clave-secreta'",
  "UPDATE usuarios SET clave = 'clave-secreta'",
  "UPDATE servicios SET api_key = 'clave-secreta', token = 'x'",
];

describe("lo que queda guardado en disco", () => {
  beforeEach(() => localStorage.clear());

  it("recuerda las consultas al volver a abrir", () => {
    const first = renderHook(() => useTabManager("ana@host/base"));
    act(() => first.result.current.openQuery("SELECT 1"));
    first.unmount();

    const second = renderHook(() => useTabManager("ana@host/base"));
    expect(second.result.current.tabs).toMatchObject([{ kind: "query", sql: "SELECT 1" }]);
  });

  it.each(SECRETS)("no guarda la pestaña mientras tenga una contraseña: %s", (sql) => {
    const { result } = renderHook(() => useTabManager("ana@host/base"));
    act(() => result.current.openQuery("SELECT 1"));
    act(() => result.current.openQuery(sql));

    expect(JSON.stringify(localStorage)).not.toContain("clave-secreta");
    expect(localStorage.getItem("tabs:ana@host/base")).toContain("SELECT 1");
    expect(result.current.tabs).toHaveLength(2);
  });

  it.each(SECRETS)("no la guarda en el historial: %s", (sql) => {
    const { result } = renderHook(() => useQueryHistory("ana@host/base"));
    act(() => result.current.save(sql));
    expect(JSON.stringify(localStorage)).not.toContain("clave-secreta");
  });

  it.each([
    "SELECT password FROM usuarios",
    `SELECT id, "password" FROM usuarios WHERE email = 'a@b.c'`,
    "SELECT length(password)::int, clave_externa FROM usuarios",
    "SELECT 1 -- sin contraseñas\n WHERE 'a' = 'a'",
  ])("una consulta que solo nombra la columna se guarda igual: %s", (sql) => {
    const { result } = renderHook(() => useQueryHistory("ana@host/base"));
    act(() => result.current.save(sql));
    expect(result.current.entries).toHaveLength(1);
  });
});

it("abre una sola pestaña de vectores por columna y no la recuerda entre sesiones", () => {
  const { result, unmount } = renderHook(() => useTabManager("vectores"));
  const table = { schema: "public", name: "documentos" };
  act(() => result.current.openVectors(table, "embedding"));
  act(() => result.current.openVectors(table, "resumen"));
  act(() => result.current.openVectors(table, "embedding"));
  expect(result.current.tabs.map((t) => t.title)).toEqual([
    "documentos.embedding",
    "documentos.resumen",
  ]);
  expect(result.current.activeId).toBe(result.current.tabs[0].id);
  unmount();
  expect(renderHook(() => useTabManager("vectores")).result.current.tabs).toEqual([]);
});
