import { describe, expect, it } from "vitest";
import type { ConnectionConfig, ConnectionProfile } from "@/types/connection";
import {
  accessChanges,
  detailsOf,
  draftFrom,
  emptyDraft,
  parseConnectionUrl,
  toDetails,
  toInput,
  validateAccess,
  type ConnectionDraft,
} from "./connectionDraft";

const config: ConnectionConfig = {
  host: "db.ejemplo.com",
  port: 5432,
  database: "tienda",
  username: "ana",
  sslMode: "require",
  options: "endpoint=ep-1",
  requireChannelBinding: true,
};

const profile: ConnectionProfile = {
  id: "p1",
  name: "Tienda",
  description: "La de siempre",
  folder: "Clientes",
  tags: ["web"],
  config,
  environment: "production",
  isFavorite: true,
  autoConnect: true,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  lastUsed: null,
  useCount: 0,
};

const edited = (changes: Partial<ConnectionDraft>) => ({ ...draftFrom(profile), ...changes });

describe("parseConnectionUrl", () => {
  it("separa los datos y dice si trae contraseña", () => {
    expect(
      parseConnectionUrl(
        " postgresql://ana:s3cr%40to@db.ejemplo.com:6543/tienda?sslmode=verify-full&channel_binding=require ",
      ),
    ).toEqual({
      host: "db.ejemplo.com",
      port: 6543,
      username: "ana",
      database: "tienda",
      sslMode: "require",
      requireChannelBinding: true,
      hasPassword: true,
    });
  });

  it("usa los mismos valores por defecto que el motor", () => {
    expect(parseConnectionUrl("postgres://ana@localhost")).toEqual({
      host: "localhost",
      port: 5432,
      username: "ana",
      database: "ana",
      sslMode: "prefer",
      requireChannelBinding: false,
      hasPassword: false,
    });
    expect(parseConnectionUrl("postgres://ana:x@[::1]:5433/d")).toMatchObject({
      host: "::1",
      port: 5433,
    });
  });

  it.each([
    "",
    "mysql://ana:x@h/d",
    "postgres://",
    "postgres://ana@",
    "postgres://localhost/d",
    "postgres://ana@h1,h2/d",
    "postgres://ana@h:puerto/d",
    "postgres://ana:%zz@h/d%zz",
  ])("no adivina con «%s»", (url) => {
    expect(parseConnectionUrl(url)).toBeNull();
  });
});

describe("validateAccess", () => {
  const url = (value: string) => validateAccess({ ...emptyDraft(), url: value }).url;

  it("pide una URL de PostgreSQL", () => {
    expect(url("  ")).toMatch(/pegá la url/i);
    expect(url("mysql://a:b@h/d")).toMatch(/postgresql:\/\//);
    expect(url("postgresql://ana:clave@h/d")).toBeUndefined();
  });

  it("frena una contraseña con @ sin codificar, sin repetirla", () => {
    // El motor la leería como parte del host y terminaría a la vista en la lista.
    const message = url("postgresql://ana:hun@ter2@h/d");
    expect(message).toMatch(/%40/);
    expect(message).not.toContain("ter2");
  });

  it("marca cada campo que falta", () => {
    const errors = validateAccess({ ...emptyDraft(), mode: "fields", host: " ", port: "70000" });
    expect(Object.keys(errors).sort()).toEqual(["database", "host", "port", "username"]);
    expect(validateAccess({ ...emptyDraft(), mode: "fields", port: "54.5" }).port).toBeDefined();
  });

  it("no exige contraseña: el servidor puede no pedirla", () => {
    expect(validateAccess(edited({ password: "" }))).toEqual({});
  });
});

describe("accessChanges", () => {
  it("no avisa si la contraseña guardada sirve igual", () => {
    expect(accessChanges(config, edited({}))).toEqual([]);
    expect(accessChanges(config, edited({ host: " DB.ejemplo.com ", database: "otra" }))).toEqual(
      [],
    );
    const relaxed = { ...config, sslMode: "disable" as const, requireChannelBinding: false };
    expect(accessChanges(relaxed, edited({ sslMode: "require" }))).toEqual([]);
  });

  it("avisa por host, puerto, usuario y SSL más débil", () => {
    expect(accessChanges(config, edited({ host: "otro" }))).toEqual(["el host"]);
    expect(
      accessChanges(config, edited({ port: "6543", username: "eva", sslMode: "prefer" })),
    ).toEqual(["el puerto", "el usuario", "la seguridad SSL"]);
  });

  it("no avisa si ya se escribió la contraseña", () => {
    expect(accessChanges(config, edited({ host: "otro", password: "x" }))).toEqual([]);
  });

  it("también mira la URL", () => {
    const url = (value: string) => accessChanges(config, edited({ mode: "url", url: value }));
    expect(url("postgres://ana@otro/tienda?sslmode=require&channel_binding=require")).toEqual([
      "el host",
    ]);
    expect(url("postgres://ana@db.ejemplo.com/tienda?sslmode=require")).toEqual([
      "la seguridad SSL",
    ]);
    expect(url("postgres://ana:x@otro/tienda")).toEqual([]);
    expect(url("postg")).toEqual([]);
  });
});

describe("lo que recibe el motor", () => {
  it("conserva al editar lo que el formulario no muestra", () => {
    const draft = edited({ host: " nuevo ", name: " Tienda 2 ", isFavorite: false });
    expect(toInput(draft, config)).toEqual({
      config: { ...config, host: "nuevo" },
      password: undefined,
    });
    expect(toDetails(draft, profile)).toEqual({
      name: "Tienda 2",
      description: "La de siempre",
      folder: "Clientes",
      tags: ["web"],
      environment: "production",
      isFavorite: false,
      autoConnect: true,
    });
  });

  it("manda la contraseña tal cual, con espacios", () => {
    expect(toInput(edited({ password: " a b " }), config).password).toBe(" a b ");
  });

  it("con una URL manda solo la URL", () => {
    const draft = { ...emptyDraft(), url: " postgres://ana:x@h/d ", password: "vieja" };
    expect(toInput(draft, null)).toEqual({ connectionString: "postgres://ana:x@h/d" });
  });

  it("los datos de un perfil no incluyen su configuración", () => {
    expect(detailsOf(profile)).not.toHaveProperty("config");
    expect(detailsOf(profile)).not.toHaveProperty("id");
  });
});
