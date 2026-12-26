import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/services/database";
import { renderApp } from "@/test/render";
import type {
  ColumnInfo,
  IndexInfo,
  StoredProcedureInfo,
  TableInfo,
  TableMetadata,
  ViewInfo,
} from "@/types/database";
import type { VectorColumn } from "@/types/vectors";
import { SchemaExplorer, type SchemaExplorerProps } from "./SchemaExplorer";

vi.mock("@/services/database");

const table = (schema: string, name: string, row_count: number | null = 10): TableInfo => ({
  schema,
  name,
  row_count,
});

const column = (name: string, extra: Partial<ColumnInfo> = {}): ColumnInfo => ({
  name,
  data_type: "text",
  udt_name: "text",
  is_nullable: true,
  default_value: null,
  is_identity: false,
  identity_always: false,
  is_generated: false,
  is_primary_key: false,
  is_foreign_key: false,
  enum_values: null,
  ...extra,
});

const index = (name: string, extra: Partial<IndexInfo> = {}): IndexInfo => ({
  name,
  table_name: "clientes",
  schema_name: "public",
  columns: ["id"],
  is_unique: false,
  is_primary: false,
  index_type: "btree",
  definition: `CREATE INDEX ${name} ON public.clientes USING btree (id)`,
  size_bytes: 8192,
  ...extra,
});

const CLIENTES: TableMetadata = {
  columns: [
    column("id", { data_type: "integer", is_nullable: false, is_primary_key: true }),
    column("nombre"),
    column("apellido"),
    column("zona_id", { data_type: "integer", is_foreign_key: true }),
  ],
  foreign_keys: [
    {
      name: "clientes_zona_id_fkey",
      columns: ["zona_id"],
      referenced_schema: "geo",
      referenced_table: "zonas",
      referenced_columns: ["id"],
    },
  ],
};

const VIEWS: ViewInfo[] = [
  {
    schema: "public",
    name: "clientes_activos",
    definition: " SELECT id\n   FROM clientes;",
    is_materialized: false,
    size_bytes: null,
  },
  {
    schema: "public",
    name: "resumen",
    definition: " SELECT 1;",
    is_materialized: true,
    size_bytes: 16384,
  },
];

const procedure = (args: string): StoredProcedureInfo => ({
  schema: "public",
  name: "saldo",
  language: "plpgsql",
  is_procedure: false,
  return_type: "numeric",
  arguments: args,
  definition: `CREATE OR REPLACE FUNCTION public.saldo(${args}) ...`,
});

beforeEach(() => {
  vi.mocked(db.tables).mockResolvedValue([
    table("public", "clientes", 1200),
    table("public", "pedidos"),
  ]);
  vi.mocked(db.views).mockResolvedValue(VIEWS);
  vi.mocked(db.procedures).mockResolvedValue([procedure("cliente integer"), procedure("")]);
  vi.mocked(db.statistics).mockResolvedValue({
    database_size: 5 * 1024 * 1024,
    table_count: 2,
    index_count: 3,
    schema_count: 1,
  });
  vi.mocked(db.vectorColumns).mockResolvedValue({ extension: null, columns: [] });
  vi.mocked(db.tableMetadata).mockResolvedValue(CLIENTES);
  vi.mocked(db.tableIndexes).mockResolvedValue([
    index("clientes_pkey", { is_primary: true, is_unique: true }),
    index("clientes_nombre_idx", { columns: ["nombre"] }),
  ]);
  vi.mocked(db.createIndex).mockResolvedValue();
  vi.mocked(db.dropIndex).mockResolvedValue();
});

function open(extra: Partial<SchemaExplorerProps> = {}) {
  const props: SchemaExplorerProps = {
    connectionKey: "local",
    environment: "development",
    refreshKey: 0,
    onOpenTable: vi.fn(),
    onOpenQuery: vi.fn(),
    onOpenVectors: vi.fn(),
    onImported: vi.fn(),
    ...extra,
  };
  const view = renderApp(<SchemaExplorer {...props} />);
  const change = (next: Partial<SchemaExplorerProps>) =>
    view.rerender(<SchemaExplorer {...props} {...next} />);
  return { ...view, props, change };
}

const item = (name: string | RegExp) => screen.findByRole("treeitem", { name });
const queryItem = (name: string | RegExp) => screen.queryByRole("treeitem", { name });
const rowNames = () =>
  screen.getAllByRole("treeitem").map((row) => row.getAttribute("aria-label"));

type User = ReturnType<typeof renderApp>["user"];

async function expand(user: User, name: string | RegExp) {
  await user.click(within(await item(name)).getByRole("button", { name: "Desplegar" }));
}

async function choose(user: User, menu: string, action: string) {
  await user.click(await screen.findByRole("button", { name: menu }));
  await user.click(await screen.findByRole("menuitem", { name: action }));
}

describe("Tablas", () => {
  it("con un solo esquema no agrega un nivel, y no muestra 0 si nunca se analizó", async () => {
    vi.mocked(db.tables).mockResolvedValue([
      table("public", "clientes", 1200),
      table("public", "nuevas", null),
      table("public", "vacias", 0),
    ]);
    open();
    expect(await item(/^clientes/)).toHaveTextContent("~1.200");
    expect(await item("nuevas")).toHaveTextContent("—");
    expect(await item("nuevas")).not.toHaveTextContent("0");
    expect(await item(/^vacias/)).toHaveTextContent("~0");
    expect(queryItem(/^Esquema/)).not.toBeInTheDocument();
  });

  it("agrupa por esquema y abre el principal", async () => {
    vi.mocked(db.tables).mockResolvedValue([
      table("auth", "users"),
      table("public", "clientes"),
      table("public", "pedidos"),
    ]);
    const { user } = open();
    expect(await item("Esquema auth, 1")).toHaveAttribute("aria-expanded", "false");
    expect(await item("Esquema public, 2")).toHaveAttribute("aria-expanded", "true");
    expect(await item(/^clientes/)).toBeInTheDocument();
    expect(queryItem(/^users/)).not.toBeInTheDocument();

    await user.click(await item("Esquema auth, 1"));
    expect(await item(/^users/)).toBeInTheDocument();
  });

  it("clic y Enter abren la tabla; desplegar no", async () => {
    const { user, props } = open();
    await expand(user, /^clientes/);
    expect(props.onOpenTable).not.toHaveBeenCalled();
    await user.click(await item(/^clientes,/));
    expect(props.onOpenTable).toHaveBeenCalledWith(
      { schema: "public", name: "clientes" },
      { isView: false },
    );
    await user.keyboard("{Enter}");
    expect(props.onOpenTable).toHaveBeenCalledTimes(2);
  });

  it("al desplegar muestra columnas, relaciones e índices, y los recuerda", async () => {
    const { user, props } = open();
    await expand(user, /^clientes/);
    expect(db.tableMetadata).toHaveBeenCalledWith({ schema: "public", name: "clientes" });
    expect(await item("id, integer, clave primaria, obligatoria")).toBeInTheDocument();
    expect(await item("zona_id, integer, clave foránea")).toBeInTheDocument();
    expect(await item(/^Índice clientes_pkey en id, btree, clave primaria/)).toBeInTheDocument();

    await user.click(await item("Relación de zona_id con geo.zonas (id)"));
    expect(props.onOpenTable).toHaveBeenCalledWith(
      { schema: "geo", name: "zonas" },
      { isView: false },
    );

    await user.click(within(await item(/^clientes,/)).getByRole("button", { name: "Plegar" }));
    expect(queryItem("nombre, text")).not.toBeInTheDocument();
    await expand(user, /^clientes,/);
    expect(await item("nombre, text")).toBeInTheDocument();
    expect(db.tableMetadata).toHaveBeenCalledOnce();
    expect(db.tableIndexes).toHaveBeenCalledOnce();
  });

  it("si fallan los índices, las columnas se ven igual y se puede reintentar", async () => {
    vi.mocked(db.tableIndexes).mockRejectedValueOnce("permiso denegado");
    const { user } = open();
    await expand(user, /^clientes/);
    expect(await item("nombre, text")).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent("permiso denegado");
    await user.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(await item(/^Índice clientes_pkey/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("arma el SELECT citando comillas y mayúsculas", async () => {
    vi.mocked(db.tables).mockResolvedValue([table("Ventas", 'Pedidos "2026"')]);
    const { user, props } = open();
    await choose(user, 'Acciones de Pedidos "2026"', "Nueva consulta");
    expect(props.onOpenQuery).toHaveBeenCalledWith(
      'SELECT *\nFROM "Ventas"."Pedidos ""2026"""\nLIMIT 100;',
      'Pedidos "2026"',
    );
    expect(props.onOpenTable).not.toHaveBeenCalled();
  });

  it("copia el nombre y abre la exportación", async () => {
    const { user } = open();
    await choose(user, "Acciones de clientes", "Copiar nombre");
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe("clientes"));
    await choose(user, "Acciones de clientes", "Exportar…");
    expect(await screen.findByRole("dialog")).toHaveTextContent("Tabla public.clientes");
  });
});

describe("Favoritas", () => {
  it("van primero, se guardan por conexión y se olvidan al quitarlas", async () => {
    const { user, change } = open();
    await choose(user, "Acciones de pedidos", "Marcar como favorita");
    expect(rowNames().slice(1, 3)).toEqual(["pedidos, unas 10 filas", "clientes, unas 1.200 filas"]);

    change({ connectionKey: "otra" });
    await item(/^clientes/);
    expect(rowNames()[1]).toMatch(/^clientes/);

    change({ connectionKey: "local" });
    await item(/^clientes/);
    expect(rowNames()[1]).toMatch(/^pedidos/);

    await choose(user, "Acciones de pedidos", "Quitar de favoritas");
    expect(rowNames()[1]).toMatch(/^clientes/);
  });

  it("con varios esquemas tienen su grupo, sin las que ya no existen", async () => {
    localStorage.setItem(
      "favorites:local",
      JSON.stringify(['["auth","users"]', '["public","borrada"]']),
    );
    vi.mocked(db.tables).mockResolvedValue([table("auth", "users"), table("public", "clientes")]);
    open();
    expect(await item("Favoritas, 1")).toBeInTheDocument();
    expect(await item(/^auth\.users/)).toBeInTheDocument();
    expect(screen.queryByText("borrada")).not.toBeInTheDocument();
  });

  it("un valor guardado que no sirve no rompe la pantalla", async () => {
    localStorage.setItem("favorites:local", '{"a":1}');
    open();
    expect(await item(/^clientes/)).toBeInTheDocument();
  });
});

describe("Buscador", () => {
  it("filtra y despliega todas las secciones, y al borrarlo vuelve lo anterior", async () => {
    vi.mocked(db.tables).mockResolvedValue([
      table("auth", "clientes_externos"),
      table("public", "clientes"),
      table("public", "pedidos"),
    ]);
    const { user } = open();
    await item(/^clientes/);
    const search = screen.getByRole("searchbox", { name: "Buscar en la estructura" });
    await user.type(search, "CLIÉN");
    expect(await item(/^clientes,/)).toBeInTheDocument();
    expect(await item(/^clientes_externos/)).toBeInTheDocument();
    expect(await item("clientes_activos, vista")).toBeInTheDocument();
    expect(queryItem(/^pedidos/)).not.toBeInTheDocument();
    expect(queryItem(/^Funciones/)).not.toBeInTheDocument();

    // Plegar durante la búsqueda funciona.
    await user.click(await item("Esquema auth, 1"));
    expect(queryItem(/^clientes_externos/)).not.toBeInTheDocument();

    await user.clear(search);
    expect(await item(/^pedidos/)).toBeInTheDocument();
    expect(await item("Esquema auth, 1")).toHaveAttribute("aria-expanded", "false");
    expect(queryItem("clientes_activos, vista")).not.toBeInTheDocument();
  });

  it("avisa cuando nada coincide", async () => {
    const { user } = open();
    await item(/^clientes/);
    await user.type(screen.getByRole("searchbox"), "xyz");
    expect(await screen.findByText("Nada coincide con «xyz».")).toBeInTheDocument();
  });
});

describe("Vistas, funciones y base", () => {
  it("abre una vista como vista y muestra su definición", async () => {
    const { user, props } = open();
    await user.click(await item("Vistas, 2"));
    await user.click(await item("clientes_activos, vista"));
    expect(props.onOpenTable).toHaveBeenCalledWith(
      { schema: "public", name: "clientes_activos" },
      { isView: true },
    );
    expect(await item("resumen, vista materializada")).toHaveTextContent("16 KB");
    await choose(user, "Acciones de clientes_activos", "Ver definición");
    expect(props.onOpenQuery).toHaveBeenCalledWith(
      '-- Definición de la vista "public"."clientes_activos"\nSELECT id\n   FROM clientes;\n',
      "clientes_activos",
    );
  });

  it("distingue funciones con el mismo nombre y abre su definición", async () => {
    const { user, props } = open();
    await user.click(await item("Funciones, 2"));
    expect(await item("saldo(), función, plpgsql")).toBeInTheDocument();
    await user.click(await item("saldo(cliente integer), función, plpgsql"));
    expect(props.onOpenQuery).toHaveBeenCalledWith(
      "CREATE OR REPLACE FUNCTION public.saldo(cliente integer) ...",
      "saldo",
    );
  });

  it("muestra las estadísticas", async () => {
    open();
    expect(await screen.findByText("5 MB · 2 tablas · 3 índices · 1 esquema")).toBeInTheDocument();
  });

  it("si una sección falla, las otras se ven y esa se reintenta", async () => {
    vi.mocked(db.views).mockRejectedValueOnce("se agotó el tiempo");
    const { user } = open();
    expect(await item(/^clientes/)).toBeInTheDocument();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("No se pudieron leer las vistas.");
    expect(alert).toHaveTextContent("se agotó el tiempo");
    await user.click(within(alert).getByRole("button", { name: "Reintentar" }));
    expect(await item("Vistas, 2")).toBeInTheDocument();
    expect(db.tables).toHaveBeenCalledOnce();
  });
});

describe("Actualizar", () => {
  it("al cambiar refreshKey relee todo sin colapsar lo desplegado", async () => {
    const { user, change } = open();
    await expand(user, /^clientes/);
    await user.click(await item("Vistas, 2"));
    await item("nombre, text");

    vi.mocked(db.tables).mockResolvedValue([
      table("public", "clientes", 1300),
      table("public", "nueva"),
    ]);
    vi.mocked(db.tableMetadata).mockResolvedValue({
      columns: [column("nombre"), column("alta")],
      foreign_keys: [],
    });
    change({ refreshKey: 1 });
    // Mientras relee, lo anterior sigue a la vista.
    expect(queryItem("nombre, text")).toBeInTheDocument();
    expect(await item("alta, text")).toBeInTheDocument();
    expect(await item(/^nueva/)).toBeInTheDocument();
    expect(await item("clientes_activos, vista")).toBeInTheDocument();
    expect(queryItem(/^pedidos/)).not.toBeInTheDocument();
  });

  it("descarta una respuesta que llega después de una más nueva", async () => {
    let answerOld!: (tables: TableInfo[]) => void;
    vi.mocked(db.tables).mockReturnValueOnce(new Promise((resolve) => (answerOld = resolve)));
    const { change } = open();
    change({ refreshKey: 1 });
    expect(await item(/^clientes/)).toBeInTheDocument();
    answerOld([table("public", "vieja")]);
    await Promise.resolve();
    expect(queryItem(/^vieja/)).not.toBeInTheDocument();
    expect(queryItem(/^clientes/)).toBeInTheDocument();
  });

  it("si falla al releer, conserva lo que ya mostraba", async () => {
    const { user } = open();
    await item(/^clientes/);
    vi.mocked(db.tables).mockRejectedValue("sin conexión");
    await user.click(screen.getByRole("button", { name: "Actualizar la estructura" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("sin conexión");
    expect(queryItem(/^clientes/)).toBeInTheDocument();
  });
});

describe("Índices", () => {
  const openForm = async (extra: Partial<SchemaExplorerProps> = {}) => {
    const view = open(extra);
    await choose(view.user, "Acciones de clientes", "Crear índice…");
    await screen.findByLabelText("nombre");
    return view;
  };

  it("crea el índice con las columnas en el orden elegido y refresca", async () => {
    const { user } = await openForm();
    const create = screen.getByRole("button", { name: "Crear índice" });
    expect(create).toBeDisabled();
    await user.click(screen.getByLabelText("nombre"));
    await user.click(screen.getByLabelText("apellido"));
    await user.click(screen.getByLabelText("nombre"));
    await user.click(screen.getByLabelText("nombre"));
    expect(screen.getByLabelText("Nombre")).toHaveValue("clientes_apellido_nombre_idx");
    await user.click(screen.getByLabelText(/^Único/));
    await user.type(screen.getByLabelText(/^Condición WHERE/), " zona_id > 1 ");
    await user.click(create);

    expect(db.createIndex).toHaveBeenCalledWith({
      name: "clientes_apellido_nombre_idx",
      table: { schema: "public", name: "clientes" },
      columns: ["apellido", "nombre"],
      is_unique: true,
      index_type: "btree",
      where_clause: "zona_id > 1",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(db.tables).toHaveBeenCalledTimes(2);
  });

  it("deja de sugerir el nombre si se escribe otro, y solo btree puede ser único", async () => {
    const { user } = await openForm();
    await user.click(screen.getByLabelText(/^Único/));
    const name = screen.getByLabelText("Nombre");
    await user.clear(name);
    await user.type(name, "mi_indice");
    await user.click(screen.getByLabelText("nombre"));
    expect(name).toHaveValue("mi_indice");

    await user.click(screen.getByLabelText("Tipo"));
    await user.click(await screen.findByRole("option", { name: /^gin/ }));
    expect(screen.getByLabelText(/^Único/)).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Crear índice" }));
    expect(vi.mocked(db.createIndex).mock.lastCall?.[0]).toMatchObject({
      name: "mi_indice",
      index_type: "gin",
      is_unique: false,
      where_clause: null,
    });
  });

  it("el error queda en el formulario con lo que se había cargado", async () => {
    vi.mocked(db.createIndex).mockRejectedValueOnce('la relación "x" ya existe');
    const { user } = await openForm();
    await user.click(screen.getByLabelText("nombre"));
    await user.click(screen.getByRole("button", { name: "Crear índice" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("ya existe");
    expect(screen.getByLabelText("nombre")).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Crear índice" }));
    expect(db.createIndex).toHaveBeenCalledTimes(2);
  });

  it("en producción muestra el SQL y cancelar no escribe", async () => {
    const { user } = await openForm({ environment: "production" });
    await user.click(screen.getByLabelText("nombre"));
    await user.click(screen.getByRole("button", { name: "Crear índice" }));
    const confirm = await screen.findByRole("dialog", { name: /^Crear el índice/ });
    expect(confirm).toHaveTextContent("PRODUCCIÓN");
    expect(confirm).toHaveTextContent('CREATE INDEX "clientes_nombre_idx"');
    await user.click(within(confirm).getByRole("button", { name: "Cancelar" }));
    expect(db.createIndex).not.toHaveBeenCalled();
    expect(screen.getByLabelText("nombre")).toBeChecked();
  });

  it("borrar pregunta en cualquier entorno, y cancelar no borra", async () => {
    const { user } = open();
    await expand(user, /^clientes/);
    await choose(user, "Acciones del índice clientes_nombre_idx", "Borrar índice…");
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("CREATE INDEX clientes_nombre_idx");
    await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
    expect(db.dropIndex).not.toHaveBeenCalled();

    await choose(user, "Acciones del índice clientes_nombre_idx", "Borrar índice…");
    vi.mocked(db.tableIndexes).mockResolvedValue([]);
    await user.click(await screen.findByRole("button", { name: "Borrar índice" }));
    expect(db.dropIndex).toHaveBeenCalledWith("public", "clientes_nombre_idx");
    expect(await screen.findByText("Sin índices")).toBeInTheDocument();
  });

  it("muestra el error del servidor al borrar", async () => {
    vi.mocked(db.dropIndex).mockRejectedValue("lo necesita la restricción clientes_email_key");
    const { user } = open();
    await expand(user, /^clientes/);
    await choose(user, "Acciones del índice clientes_nombre_idx", "Borrar índice…");
    await user.click(await screen.findByRole("button", { name: "Borrar índice" }));
    expect(await screen.findByText(/lo necesita la restricción/)).toBeInTheDocument();
  });

  it("no ofrece borrar la clave primaria", async () => {
    const { user } = open();
    await expand(user, /^clientes/);
    await user.click(
      await screen.findByRole("button", { name: "Acciones del índice clientes_pkey" }),
    );
    expect(await screen.findByRole("menuitem", { name: "Ver definición" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Borrar índice…" })).not.toBeInTheDocument();
  });
});

describe("Vectores", () => {
  const vector = (table: string, name: string, extra: Partial<VectorColumn> = {}): VectorColumn => ({
    table: { schema: "public", name: table },
    column: name,
    type: "vector",
    dimensions: 384,
    relation: "table",
    row_count: 1200,
    indexed: false,
    ...extra,
  });
  const found = (...columns: VectorColumn[]) => ({
    extension: { version: "1.0.0", schema: "public" },
    columns,
  });
  const EMBEDDING = column("embedding", { data_type: "vector(384)", udt_name: "vector" });

  it("marca las tablas y vistas que tienen, y abre el análisis desde su menú", async () => {
    vi.mocked(db.vectorColumns).mockResolvedValue(
      found(vector("clientes", "embedding"), vector("resumen", "v", { relation: "view" })),
    );
    const { user, props } = open();
    expect(await item("clientes, unas 1.200 filas, con vectores")).toBeInTheDocument();
    expect(await item("pedidos, unas 10 filas")).toBeInTheDocument();
    await choose(user, "Acciones de clientes", "Analizar vectores");
    expect(props.onOpenVectors).toHaveBeenLastCalledWith(
      { schema: "public", name: "clientes" },
      "embedding",
    );

    await user.click(await item("Vistas, 2"));
    expect(await item("resumen, vista materializada, con vectores")).toBeInTheDocument();
    expect(await item("clientes_activos, vista")).toBeInTheDocument();
    await choose(user, "Acciones de resumen", "Analizar vectores");
    expect(props.onOpenVectors).toHaveBeenLastCalledWith({ schema: "public", name: "resumen" }, "v");
  });

  it("con varias columnas ofrece cada una", async () => {
    vi.mocked(db.vectorColumns).mockResolvedValue(
      found(vector("clientes", "titulo_v"), vector("clientes", "texto_v")),
    );
    const { user, props } = open();
    await item(/con vectores$/);
    await choose(user, "Acciones de clientes", "Analizar vectores de texto_v");
    expect(props.onOpenVectors).toHaveBeenCalledWith(
      { schema: "public", name: "clientes" },
      "texto_v",
    );
  });

  it("en el detalle, la columna se abre con clic y sus índices dicen de qué tipo son", async () => {
    vi.mocked(db.vectorColumns).mockResolvedValue(found(vector("clientes", "embedding")));
    vi.mocked(db.tableMetadata).mockResolvedValue({
      columns: [column("nombre"), EMBEDDING],
      foreign_keys: [],
    });
    vi.mocked(db.tableIndexes).mockResolvedValue([
      index("por_nombre", { columns: ["nombre"] }),
      index("por_sentido", { columns: ["embedding"], index_type: "hnsw" }),
    ]);
    const { user, props } = open();
    await item(/con vectores$/);
    await expand(user, /^clientes/);
    await user.click(await item("nombre, text"));
    expect(props.onOpenVectors).not.toHaveBeenCalled();
    await user.click(await item("embedding, vector(384)"));
    await user.keyboard("{Enter}");
    expect(vi.mocked(props.onOpenVectors).mock.calls).toEqual([
      [{ schema: "public", name: "clientes" }, "embedding"],
      [{ schema: "public", name: "clientes" }, "embedding"],
    ]);
    expect(await item(/^Índice por_sentido/)).toHaveTextContent("hnsw");
    expect(await item(/^Índice por_nombre/)).not.toHaveTextContent("btree");
  });

  it("se lee una vez por versión, y si falla lo demás sigue andando", async () => {
    vi.mocked(db.vectorColumns).mockRejectedValueOnce("sin permiso");
    const { user, props, change } = open();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("No se pudo saber qué tablas tienen vectores");
    expect(alert).toHaveTextContent("sin permiso");
    await user.click(await item(/^clientes/));
    expect(props.onOpenTable).toHaveBeenCalled();
    expect(db.vectorColumns).toHaveBeenCalledTimes(1);

    vi.mocked(db.vectorColumns).mockResolvedValue(found(vector("clientes", "embedding")));
    await user.click(within(alert).getByRole("button", { name: "Reintentar" }));
    expect(await item(/^clientes.*con vectores$/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    change({ refreshKey: 1 });
    await waitFor(() => expect(db.vectorColumns).toHaveBeenCalledTimes(3));
  });

  it("el índice común no deja elegir una columna vectorial y dice dónde se crea el suyo", async () => {
    vi.mocked(db.tableMetadata).mockResolvedValue({
      columns: [column("nombre"), EMBEDDING],
      foreign_keys: [],
    });
    const { user } = open();
    await choose(user, "Acciones de clientes", "Crear índice…");
    const embedding = await screen.findByLabelText("embedding");
    expect(embedding).toBeDisabled();
    expect(embedding).toHaveAccessibleDescription("Su índice se crea en la pestaña de vectores.");
    expect(screen.getByLabelText("nombre")).toBeEnabled();
    expect(screen.getByLabelText("nombre")).not.toHaveAccessibleDescription();
  });
});

describe("Menú general", () => {
  it("abre una consulta vacía", async () => {
    const { user, props } = open();
    await choose(user, "Más acciones", "Nueva consulta");
    expect(props.onOpenQuery).toHaveBeenCalledWith("");
  });

  it("después de importar avisa, para que se relea todo lo abierto", async () => {
    vi.mocked(db.pickImportFile).mockResolvedValue("C:\\a.sql");
    vi.mocked(db.importSql).mockResolvedValue({
      statements: 1,
      rows_affected: 0,
      execution_time_ms: 1,
    });
    const { user, props } = open();
    await item(/^clientes/);
    await choose(user, "Más acciones", "Importar SQL…");
    await user.click(await screen.findByRole("button", { name: "Importar" }));
    expect(await screen.findByText("Importación terminada")).toBeInTheDocument();
    expect(props.onImported).toHaveBeenCalledTimes(1);
  });
});

describe("Teclado", () => {
  const focused = () => document.activeElement?.getAttribute("aria-label");

  it("se recorre como un árbol", async () => {
    const { user } = open();
    await item("Funciones, 2");
    screen.getByRole("button", { name: "Más acciones" }).focus();
    await user.tab();
    expect(focused()).toBe("Tablas, 2");
    await user.keyboard("{ArrowRight}");
    expect(focused()).toBe("clientes, unas 1.200 filas");

    await user.keyboard("{ArrowRight}");
    expect(await item("nombre, text")).toBeInTheDocument();
    await user.keyboard("{ArrowRight}");
    expect(focused()).toBe("id, integer, clave primaria, obligatoria");
    await user.keyboard("{ArrowDown}{ArrowLeft}");
    expect(focused()).toBe("clientes, unas 1.200 filas");
    await user.keyboard("{ArrowLeft}");
    expect(queryItem("nombre, text")).not.toBeInTheDocument();
    await user.keyboard("{End}");
    expect(focused()).toBe("Funciones, 2");
    await user.keyboard("{Enter}{ArrowDown}");
    expect(focused()).toBe("saldo(cliente integer), función, plpgsql");
    await user.keyboard("{Home}");
    expect(focused()).toBe("Tablas, 2");
  });

  it("Mayús+Tab sale del árbol y Tab vuelve a la misma fila", async () => {
    const { user } = open();
    await user.click(await item(/^pedidos/));
    await user.tab({ shift: true });
    expect(focused()).toBe("Más acciones");
    await user.tab();
    expect(focused()).toBe("pedidos, unas 10 filas");
  });

  it("el clic derecho o la tecla Menú abren las acciones, y Escape vuelve a la fila", async () => {
    const { user, props } = open();
    const row = await item(/^pedidos/);
    fireEvent.contextMenu(row);
    expect(await screen.findByRole("menuitem", { name: "Abrir" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(row).toHaveFocus());
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(props.onOpenTable).not.toHaveBeenCalled();
  });

  it("al cerrar un diálogo abierto desde el menú, el foco vuelve a la fila", async () => {
    const { user } = open();
    await choose(user, "Acciones de pedidos", "Exportar…");
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(focused()).toBe("pedidos, unas 10 filas"));
  });
});
