import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SqlEditorProps } from "@/components/query/SqlEditor";
import { column, page, primaryKey } from "@/components/table/testData";
import type { ConnectionStatus } from "@/types/connection";
import type { BrowseRequest, CellValue, QueryResult, RowValues } from "@/types/database";
import { App } from "./App";

/**
 * Las pantallas reales juntas, con un motor de mentira debajo de `invoke`. Los
 * argumentos viajan como JSON, igual que en Tauri: ahí un `undefined` desaparece.
 */
type Handler = (args: never) => unknown;
const engine = vi.hoisted(() => ({
  calls: [] as { command: string; args: Record<string, unknown> }[],
  handlers: {} as Record<string, Handler>,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: Record<string, unknown> = {}) => {
    const wire = JSON.parse(JSON.stringify(args)) as Record<string, unknown>;
    engine.calls.push({ command, args: wire });
    const handler = engine.handlers[command];
    if (!handler) throw `falta simular ${command}`;
    return handler(wire as never);
  },
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {}, destroy: vi.fn() }),
}));

// Monaco no anda en jsdom.
vi.mock("@/components/query/SqlEditor", async () => {
  const { forwardRef, useImperativeHandle } = await import("react");
  return {
    SqlEditor: forwardRef(({ sql, onSqlChange }: SqlEditorProps, ref) => {
      useImperativeHandle(ref, () => ({ getSelectedText: () => "", append: () => {} }));
      return (
        <textarea
          aria-label="Consulta SQL"
          value={sql}
          onChange={(event) => onSqlChange(event.target.value)}
        />
      );
    }),
  };
});

const clientes = { columns: [primaryKey(), column("nombre", "text")], foreign_keys: [] };
const pedidos = {
  columns: [primaryKey(), column("cliente_id", "int4", { is_foreign_key: true })],
  foreign_keys: [
    {
      name: "pedidos_cliente_fk",
      columns: ["cliente_id"],
      referenced_schema: "public",
      referenced_table: "clientes",
      referenced_columns: ["id"],
    },
  ],
};

let status: ConnectionStatus;
let rows: CellValue[][];

const done = (query_type: string): QueryResult => ({
  columns: [],
  column_types: [],
  rows: [],
  row_count: 0,
  truncated: false,
  rows_affected: 0,
  execution_time_ms: 1,
  query_type,
  pagination: null,
});

const calls = (command: string) => engine.calls.filter((call) => call.command === command);

beforeEach(() => {
  status = {
    connected: true,
    profileId: "p1",
    profileName: "Tienda",
    environment: "development",
    host: "localhost",
    port: 5432,
    database: "app",
    username: "ana",
    inTransaction: false,
  };
  rows = [
    [5, "Ana"],
    [7, "Luis"],
  ];
  engine.calls.length = 0;
  engine.handlers = {
    get_connection_status: () => ({ ...status }),
    get_tables: () => [
      { schema: "public", name: "pedidos", row_count: 1 },
      { schema: "public", name: "clientes", row_count: 2 },
    ],
    get_views: () => [],
    get_vector_columns: () => ({ extension: null, columns: [] }),
    get_stored_procedures: () => [],
    get_database_statistics: () => ({
      database_size: 1,
      table_count: 2,
      index_count: 0,
      schema_count: 1,
    }),
    get_table_indexes: () => [],
    get_table_metadata: ({ table }: { table: { name: string } }) =>
      table.name === "pedidos" ? pedidos : clientes,
    browse_table: ({ request }: { request: BrowseRequest }) =>
      request.table.name === "pedidos"
        ? page(pedidos, [[1, 5]])
        : page(
            clientes,
            rows.filter((row) => request.filters.every((f) => String(row[0]) === f.value)),
          ),
    execute_query: ({ query }: { query: string }) => done(query.split(" ")[0]),
    list_connections: () => [],
    disconnect_database: () => null,
  };
});

async function open() {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  render(<App />);
  return user;
}

async function openTable(user: ReturnType<typeof userEvent.setup>, name: string, firstValue: string) {
  await user.click(await screen.findByRole("treeitem", { name: new RegExp(`^${name}`) }));
  await screen.findByText(firstValue);
  // La estructura llega aparte de los datos.
  await act(async () => {});
}

const activePanel = () => document.querySelector<HTMLElement>("[role=tabpanel]:not([hidden])")!;
const cell = (row: number, column: number) =>
  activePanel().querySelector<HTMLElement>(`[data-row="${row}"][data-column="${column}"]`)!;
const editor = () => within(screen.getByRole("group", { name: /^Editar/ }));
const button = (name: string) => screen.getByRole("button", { name });
const transaction = () => screen.queryByRole("group", { name: "Transacción" });

describe("transacción que se pierde al cortarse la conexión", () => {
  const LOST =
    "La conexión se cortó con una transacción abierta y sus cambios se descartaron. Ya hay conexión de nuevo.";

  beforeEach(() => {
    status.inTransaction = true;
    engine.handlers.update_row = () => {
      status.inTransaction = false;
      throw LOST;
    };
  });

  async function loseIt() {
    const user = await open();
    await openTable(user, "clientes", "Ana");
    await user.dblClick(cell(0, 1));
    await user.clear(editor().getByRole("textbox"));
    await user.type(editor().getByRole("textbox"), "Cambio{Enter}");
    await screen.findByText(new RegExp("La conexión se cortó"));
    return user;
  }

  it("el encabezado se entera aunque el corte se haya visto en una tabla", async () => {
    await loseIt();
    await waitFor(() => expect(transaction()).not.toBeInTheDocument(), { timeout: 4000 });
  });

  it("Revertir no dice que revirtió", async () => {
    const user = await loseIt();
    await user.click(button("Revertir"));
    expect(await screen.findByText("No se revirtieron los cambios")).toBeInTheDocument();
    expect(screen.queryByText("Cambios revertidos.")).not.toBeInTheDocument();
    expect(calls("execute_query")).toHaveLength(0);
  });
});

it("si confirmar falla, las tablas dejan de mostrar los cambios descartados", async () => {
  status.inTransaction = true;
  engine.handlers.execute_query = ({ query }: { query: string }) => {
    if (query !== "COMMIT") return done(query);
    status.inTransaction = false;
    rows = [[5, "Ana, sin el cambio"]];
    throw "viola una restricción diferida";
  };
  const user = await open();
  await openTable(user, "clientes", "Ana");
  await user.click(button("Confirmar"));
  expect(await screen.findByText(/viola una restricción/)).toBeInTheDocument();
  expect(await screen.findByText("Ana, sin el cambio")).toBeInTheDocument();
});

it("seguir una clave foránea muestra esa fila aunque la otra pestaña haya cambiado de filtro", async () => {
  const user = await open();
  await openTable(user, "pedidos", "5");
  await user.click(await screen.findByRole("button", { name: "Ir a public.clientes" }));
  await screen.findByText("Ana");
  await user.click(within(activePanel()).getByRole("button", { name: /Quitar filtro/ }));
  await screen.findByText("Luis");

  await user.click(screen.getByRole("tab", { name: "pedidos" }));
  await user.click(within(activePanel()).getByRole("button", { name: "Ir a public.clientes" }));
  expect(await within(activePanel()).findByText("Ana")).toBeInTheDocument();
  expect(within(activePanel()).queryByText("Luis")).not.toBeInTheDocument();
});

describe("cerrar la pestaña de una consulta en curso", () => {
  async function closeWhileRunning() {
    localStorage.setItem(
      "tabs:p1",
      JSON.stringify([{ id: "q", kind: "query", title: "Consulta 1", sql: "UPDATE t SET a = 1 WHERE b = 2" }]),
    );
    let finish!: { resolve: (result: QueryResult) => void; reject: (reason: string) => void };
    engine.handlers.validate_query = () => ({
      query_type: "UPDATE",
      is_write: true,
      is_destructive: false,
      warnings: [],
    });
    engine.handlers.execute_query = () =>
      new Promise((resolve, reject) => (finish = { resolve, reject }));
    engine.handlers.cancel_query = () => null;

    const user = await open();
    await user.click(await screen.findByRole("button", { name: "Ejecutar" }));
    await screen.findByRole("button", { name: "Cancelar" });
    await user.keyboard("{Control>}w{/Control}");
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText(/se cancela/)).toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "Cerrar consulta" }));
    await waitFor(() => expect(screen.queryByRole("tab")).not.toBeInTheDocument());
    return finish;
  }

  it("la cancela, para no dejar esperando a las demás", async () => {
    const running = await closeWhileRunning();
    expect(calls("cancel_query")).toHaveLength(1);
    expect(calls("cancel_query")[0].args.runId).toBe(calls("execute_query")[0].args.runId);
    await act(async () => running.reject("Consulta cancelada."));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("avisa si igual llegó a escribir", async () => {
    const running = await closeWhileRunning();
    await act(async () => running.resolve({ ...done("UPDATE"), rows_affected: 3 }));
    expect(await screen.findByText(/3 filas afectadas/)).toBeInTheDocument();
  });

  it("muestra el error aunque ya no haya panel", async () => {
    const running = await closeWhileRunning();
    await act(async () => running.reject("viola la restricción fk"));
    expect(await screen.findByRole("alert")).toHaveTextContent("viola la restricción fk");
  });
});

describe("conexión sin guardar", () => {
  beforeEach(() => {
    status = { ...status, profileId: null, profileName: null, environment: null };
    engine.handlers.update_row = ({ changes }: { changes: RowValues }) => [5, changes.nombre];
  });

  it("pregunta antes de escribir: no se sabe si es producción", async () => {
    const user = await open();
    await openTable(user, "clientes", "Ana");
    await user.dblClick(cell(0, 1));
    await user.type(editor().getByRole("textbox"), "x{Enter}");
    const dialog = within(await screen.findByRole("dialog"));
    expect(calls("update_row")).toHaveLength(0);
    await user.click(dialog.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(calls("update_row")).toHaveLength(1));
  });

  it("otro puerto es otro servidor: título, pestañas e historial aparte", async () => {
    localStorage.setItem(
      "tabs:ana@localhost/app",
      JSON.stringify([{ id: "q", kind: "query", title: "De 5432", sql: "DELETE FROM t" }]),
    );
    status.port = 5433;
    await open();
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(
      "ana@localhost:5433/app",
    );
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  });
});
