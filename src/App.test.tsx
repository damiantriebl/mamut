import { StrictMode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionScreenProps } from "@/components/connections/ConnectionScreen";
import type { QueryPanelProps } from "@/components/query/QueryPanel";
import type { SchemaExplorerProps } from "@/components/schema/SchemaExplorer";
import type { TableViewProps } from "@/components/table/TableView";
import { db } from "@/services/database";
import type { ConnectionStatus } from "@/types/connection";
import type { QueryResult } from "@/types/database";
import { App } from "./App";

const { tienda, ventas, closeWindow } = vi.hoisted(() => ({
  tienda: {
    connected: true,
    profileId: "id-tienda",
    profileName: "Tienda",
    environment: "development",
    host: "localhost",
    port: 5432,
    database: "tienda",
    username: "ana",
    inTransaction: false,
  } as ConnectionStatus,
  ventas: {
    connected: true,
    profileId: null,
    profileName: null,
    environment: null,
    host: "servidor",
    port: 5432,
    database: "ventas",
    username: "ana",
    inTransaction: false,
  } as ConnectionStatus,
  closeWindow: {
    request: undefined as undefined | ((event: { preventDefault: () => void }) => unknown),
    stop: vi.fn(),
    destroy: vi.fn(),
  },
}));

vi.mock("@/services/database");

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onCloseRequested: async (handler: typeof closeWindow.request) => {
      closeWindow.request = handler;
      return closeWindow.stop;
    },
    destroy: closeWindow.destroy,
  }),
}));

vi.mock("@/components/connections/ConnectionScreen", () => ({
  ConnectionScreen: ({ onConnected, initialError }: ConnectionScreenProps) => (
    <main>
      <h1>Conexiones</h1>
      {initialError && <p role="alert">{initialError}</p>}
      <button onClick={() => onConnected(tienda)}>entrar a tienda</button>
      <button onClick={() => onConnected(ventas)}>entrar a ventas</button>
    </main>
  ),
}));

vi.mock("@/components/schema/SchemaExplorer", () => ({
  SchemaExplorer: (props: SchemaExplorerProps) => (
    <nav aria-label="Explorador">
      <input aria-label="Buscar" />
      <p>estructura {props.refreshKey}</p>
      <p>clave {props.connectionKey}</p>
      {["clientes", "pedidos", "rota"].map((name) => (
        <button
          key={name}
          onClick={() => props.onOpenTable({ schema: "public", name }, { isView: false })}
        >
          abrir {name}
        </button>
      ))}
      <button onClick={() => props.onOpenTable({ schema: "public", name: "resumen" }, { isView: true })}>
        abrir vista
      </button>
      <button onClick={() => props.onOpenQuery("SELECT 1", "Plantilla")}>abrir plantilla</button>
      <button onClick={props.onImported}>importar</button>
    </nav>
  ),
}));

const broken = vi.hoisted(() => ({ current: false }));

vi.mock("@/components/table/TableView", () => ({
  TableView: ({ table, isView, initialFilters, refreshKey, onOpenTable }: TableViewProps) => {
    if (table.name === "rota" && broken.current) throw new Error("valor secreto 1234");
    return (
      <div>
        <p>
          {isView ? "vista" : "tabla"} {table.name} {JSON.stringify(initialFilters)}
        </p>
        <p>
          datos de {table.name}: {refreshKey}
        </p>
        <input aria-label={`borrador de ${table.name}`} />
        <button
          onClick={() =>
            onOpenTable({ schema: "public", name: "clientes" }, [
              { column: "id", operator: "=", value: "7" },
            ])
          }
        >
          seguir clave de {table.name}
        </button>
      </div>
    );
  },
}));

const result = (query_type: string, column_types: string[] = []): QueryResult => ({
  columns: column_types.map((_, i) => `c${i}`),
  column_types,
  rows: [],
  row_count: 0,
  truncated: false,
  rows_affected: 0,
  execution_time_ms: 1,
  query_type,
  pagination: null,
});

vi.mock("@/components/query/QueryPanel", () => ({
  QueryPanel: ({ sql, onSqlChange, onExecuted }: QueryPanelProps) => (
    <div>
      <textarea aria-label="SQL" value={sql} onChange={(e) => onSqlChange(e.target.value)} />
      <button onClick={() => onExecuted(result("SELECT", ["int4"]))}>ejecutar SELECT</button>
      <button onClick={() => onExecuted(result("CREATE"))}>ejecutar CREATE</button>
      <button onClick={() => onExecuted(result("SELECT"))}>ejecutar varias</button>
      <button onClick={() => onExecuted(null)}>ejecutar con error</button>
    </div>
  ),
}));

const disconnected: ConnectionStatus = {
  connected: false,
  profileId: null,
  profileName: null,
  environment: null,
  host: null,
  port: null,
  database: null,
  username: null,
  inTransaction: false,
};

beforeEach(() => {
  broken.current = false;
  closeWindow.request = undefined;
  closeWindow.destroy.mockResolvedValue(undefined);
  vi.mocked(db.status).mockResolvedValue(disconnected);
  vi.mocked(db.autoConnect).mockResolvedValue(null);
  vi.mocked(db.disconnect).mockResolvedValue(undefined);
  vi.mocked(db.execute).mockResolvedValue(result(""));
  vi.mocked(db.connectSaved).mockResolvedValue(tienda);
});

/** Abre la aplicación ya conectada. */
async function openWorkspace(status: ConnectionStatus = tienda) {
  vi.mocked(db.status).mockResolvedValue(status);
  const user = userEvent.setup();
  render(<App />);
  await screen.findByRole("navigation", { name: "Explorador" });
  return user;
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const tab = (name: string) => screen.getByRole("tab", { name });
const tabNames = () => screen.queryAllByRole("tab").map((t) => t.textContent);

describe("al abrir", () => {
  it("con conexión automática va directo al área de trabajo", async () => {
    let finish!: (status: ConnectionStatus) => void;
    vi.mocked(db.autoConnect).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    render(<App />);
    expect(screen.getByRole("status")).toHaveTextContent("Conectando");
    await waitFor(() => expect(db.autoConnect).toHaveBeenCalled());
    finish(tienda);
    expect(await screen.findByText("Tienda")).toBeInTheDocument();
    expect(screen.queryByText("Conexiones")).not.toBeInTheDocument();
  });

  it("sin conexión automática va a la pantalla de conexiones, sin error", async () => {
    render(<App />);
    expect(await screen.findByText("Conexiones")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("si falla, muestra el motivo en la pantalla de conexiones", async () => {
    vi.mocked(db.autoConnect).mockRejectedValue("No se pudo conectar a «Tienda».");
    render(<App />);
    expect(await screen.findByRole("alert")).toHaveTextContent("No se pudo conectar a «Tienda».");
    expect(screen.getByText("Conexiones")).toBeInTheDocument();
  });

  it("si la conexión sigue viva no vuelve a conectar", async () => {
    await openWorkspace();
    expect(db.autoConnect).not.toHaveBeenCalled();
  });

  it("conecta una sola vez en StrictMode", async () => {
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    await screen.findByText("Conexiones");
    expect(db.autoConnect).toHaveBeenCalledTimes(1);
  });
});

describe("pestañas", () => {
  it("abre una tabla desde el explorador y no la repite", async () => {
    const user = await openWorkspace();
    await user.click(button("abrir clientes"));
    await user.click(button("abrir vista"));
    await user.click(button("abrir clientes"));
    expect(tabNames()).toEqual(["clientes", "resumen"]);
    expect(tab("clientes")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("vista resumen []")).toBeInTheDocument();
  });

  it("sigue una clave foránea en otra pestaña, ya filtrada", async () => {
    const user = await openWorkspace();
    await user.click(button("abrir pedidos"));
    await user.click(button("seguir clave de pedidos"));
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(
      screen.getByText('tabla clientes [{"column":"id","operator":"=","value":"7"}]'),
    ).toBeVisible();
  });

  it("deja montadas las inactivas y conserva lo que tenían", async () => {
    const user = await openWorkspace();
    await user.click(button("abrir clientes"));
    await user.type(screen.getByLabelText("borrador de clientes"), "hola");
    await user.click(button("abrir pedidos"));
    expect(screen.getByLabelText("borrador de clientes")).not.toBeVisible();
    await user.click(tab("clientes"));
    expect(screen.getByLabelText("borrador de clientes")).toBeVisible();
    expect(screen.getByLabelText("borrador de clientes")).toHaveValue("hola");
  });

  it("se recorren con las flechas", async () => {
    const user = await openWorkspace();
    await user.click(button("abrir clientes"));
    await user.click(button("abrir pedidos"));
    await user.click(tab("pedidos"));
    await user.keyboard("{ArrowRight}");
    expect(tab("clientes")).toHaveFocus();
    expect(tab("clientes")).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{End}");
    expect(tab("pedidos")).toHaveFocus();
  });

  it("se cierran con el botón, el clic del medio y Suprimir", async () => {
    const user = await openWorkspace();
    await user.click(button("abrir clientes"));
    await user.click(button("abrir pedidos"));
    await user.click(button("abrir vista"));
    await user.click(button("Cerrar clientes"));
    await user.pointer({ keys: "[MouseMiddle]", target: tab("pedidos") });
    expect(tabNames()).toEqual(["resumen"]);
    await user.click(tab("resumen"));
    await user.keyboard("{Delete}");
    expect(tabNames()).toEqual([]);
  });

  it("cerrar una consulta con texto pide confirmación", async () => {
    const user = await openWorkspace();
    await user.click(button("abrir plantilla"));
    await user.click(button("Cerrar Plantilla"));
    expect(screen.getByRole("dialog")).toHaveTextContent("SELECT 1");
    await user.click(button("Cancelar"));
    expect(tabNames()).toEqual(["Plantilla"]);
    expect(screen.getByLabelText("SQL")).toHaveValue("SELECT 1");

    await user.click(button("Cerrar Plantilla"));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cerrar consulta" }));
    await waitFor(() => expect(tabNames()).toEqual([]));
  });

  it("cerrar una consulta vacía no pregunta", async () => {
    const user = await openWorkspace();
    await user.click(screen.getAllByRole("button", { name: "Nueva consulta" })[0]);
    await user.click(button("Cerrar Consulta 1"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(tabNames()).toEqual([]);
  });

  it("sin pestañas ofrece elegir una tabla o escribir una consulta", async () => {
    const user = await openWorkspace();
    await user.click(button("Ocultar el explorador"));
    await user.click(button("Elegir una tabla"));
    expect(screen.getByLabelText("Buscar")).toHaveFocus();
  });

  it("un panel que falla no afecta a los demás y se puede reintentar", async () => {
    // React y jsdom informan el error por su cuenta; acá solo molesta.
    vi.spyOn(console, "error").mockImplementation(() => {});
    const quiet = (event: ErrorEvent) => event.preventDefault();
    window.addEventListener("error", quiet);
    broken.current = true;
    const user = await openWorkspace();
    await user.click(button("abrir clientes"));
    await user.click(button("abrir rota"));
    const error = screen.getByRole("alert");
    expect(error).toHaveTextContent("rota tuvo un problema");
    expect(error).not.toHaveTextContent("secreto");
    await user.click(tab("clientes"));
    expect(screen.getByLabelText("borrador de clientes")).toBeVisible();

    broken.current = false;
    await user.click(tab("rota"));
    await user.click(button("Reintentar"));
    expect(screen.getByLabelText("borrador de rota")).toBeVisible();
    window.removeEventListener("error", quiet);
    vi.mocked(console.error).mockRestore();
  });
});

describe("atajos", () => {
  it("abren, cambian y cierran pestañas", async () => {
    const user = await openWorkspace();
    await user.keyboard("{Control>}t{/Control}");
    await user.keyboard("{Control>}t{/Control}");
    expect(tabNames()).toEqual(["Consulta 1", "Consulta 2"]);
    await user.keyboard("{Control>}{Tab}{/Control}");
    expect(tab("Consulta 1")).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Control>}{Shift>}{Tab}{/Shift}{/Control}");
    expect(tab("Consulta 2")).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Control>}w{/Control}");
    expect(tabNames()).toEqual(["Consulta 1"]);
  });

  it("Ctrl+B oculta el explorador y se recuerda", async () => {
    const user = await openWorkspace();
    await user.keyboard("{Control>}b{/Control}");
    expect(screen.getByText("clave id-tienda")).not.toBeVisible();
    expect(button("Mostrar el explorador")).toHaveAttribute("aria-expanded", "false");
    await user.click(button("Desconectar"));
    await user.click(await screen.findByText("entrar a tienda"));
    expect(screen.getByText("clave id-tienda")).not.toBeVisible();
  });

  it("no actúan con un diálogo abierto", async () => {
    const user = await openWorkspace();
    await user.keyboard("{F1}");
    expect(screen.getByRole("dialog")).toHaveTextContent("Ctrl");
    await user.keyboard("{Control>}t{/Control}{Control>}b{/Control}");
    expect(tabNames()).toEqual([]);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByText("clave id-tienda")).toBeVisible();
    await user.keyboard("{Control>}t{/Control}");
    expect(tabNames()).toEqual(["Consulta 1"]);
  });

  it("Ctrl+Enter no hace nada en el armazón", async () => {
    const user = await openWorkspace();
    await user.click(button("abrir plantilla"));
    await user.click(screen.getByLabelText("SQL"));
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(db.execute).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true })).toBe(true);
  });
});

describe("estado de la conexión", () => {
  it("avisa en producción con palabras, no solo con color", async () => {
    await openWorkspace({ ...tienda, environment: "production" });
    expect(screen.getByRole("note")).toHaveTextContent("PRODUCCIÓN");
  });

  it("fuera de producción no hay aviso", async () => {
    await openWorkspace();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });

  it("sin guardar muestra usuario, servidor y base", async () => {
    await openWorkspace(ventas);
    expect(screen.getByText("ana@servidor/ventas")).toBeInTheDocument();
    expect(screen.getByText("clave ana@servidor/ventas")).toBeInTheDocument();
  });

  it("vuelve a leer la estructura solo si pudo cambiar", async () => {
    const user = await openWorkspace();
    await user.click(button("abrir plantilla"));
    await user.click(button("ejecutar SELECT"));
    expect(screen.getByText("estructura 0")).toBeInTheDocument();
    await user.click(button("ejecutar CREATE"));
    expect(await screen.findByText("estructura 1")).toBeInTheDocument();
    await user.click(button("ejecutar varias"));
    expect(await screen.findByText("estructura 2")).toBeInTheDocument();
    await user.click(button("ejecutar con error"));
    expect(await screen.findByText("estructura 3")).toBeInTheDocument();
    // Una vez al abrir y una por cada ejecución.
    expect(db.status).toHaveBeenCalledTimes(5);
  });

  it("si se perdió la conexión se puede reconectar sin perder las pestañas", async () => {
    const user = await openWorkspace();
    await user.click(button("abrir clientes"));
    await user.click(button("abrir plantilla"));
    vi.mocked(db.status).mockResolvedValue(disconnected);
    await user.click(button("ejecutar con error"));
    expect(await screen.findByRole("alert")).toHaveTextContent("No hay conexión");

    vi.mocked(db.connectSaved).mockRejectedValueOnce("El servidor no responde.");
    await user.click(button("Reconectar"));
    expect(await screen.findByText(/El servidor no responde/)).toBeInTheDocument();
    await user.click(button("Reconectar"));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(db.connectSaved).toHaveBeenLastCalledWith("id-tienda");
    expect(tabNames()).toEqual(["clientes", "Plantilla"]);
  });

  it("si la conexión perdida no estaba guardada, lleva a elegir otra", async () => {
    const user = await openWorkspace(ventas);
    await user.click(button("abrir plantilla"));
    vi.mocked(db.status).mockResolvedValue(disconnected);
    await user.click(button("ejecutar con error"));
    await user.click(await screen.findByRole("button", { name: "Elegir conexión" }));
    await user.click(await screen.findByText("entrar a ventas"));
    expect(tabNames()).toEqual(["Plantilla"]);
  });

  it("si no se puede leer el estado, lo dice", async () => {
    const user = await openWorkspace();
    await user.click(button("abrir plantilla"));
    vi.mocked(db.status).mockRejectedValue("motor caído");
    await user.click(button("ejecutar SELECT"));
    expect(await screen.findByRole("alert")).toHaveTextContent("motor caído");
  });

  it("al cambiar de conexión no se mezclan las pestañas", async () => {
    const user = await openWorkspace();
    await user.click(button("abrir clientes"));
    await user.click(button("abrir plantilla"));
    await user.click(button("Desconectar"));
    expect(db.disconnect).toHaveBeenCalledTimes(1);
    await user.click(await screen.findByText("entrar a ventas"));
    expect(tabNames()).toEqual([]);

    await user.click(button("Desconectar"));
    await user.click(await screen.findByText("entrar a tienda"));
    expect(tabNames()).toEqual(["Plantilla"]);
  });

  it("si no se puede desconectar, avisa y se queda", async () => {
    const user = await openWorkspace();
    vi.mocked(db.disconnect).mockRejectedValue("ocupado");
    await user.click(button("Desconectar"));
    expect(await screen.findByRole("alert")).toHaveTextContent("ocupado");
    expect(screen.getByText("Tienda")).toBeInTheDocument();
  });

  it("al desconectar se van los avisos de esa conexión, que taparían el formulario", async () => {
    const user = await openWorkspace();
    vi.mocked(db.disconnect).mockRejectedValueOnce("ocupado");
    await user.click(button("Desconectar"));
    await screen.findByRole("alert");
    await user.click(button("Desconectar"));
    expect(await screen.findByText("Conexiones")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("datos de las tablas abiertas", () => {
  it("se releen después de importar y de una escritura, las ocultas recién al mostrarse", async () => {
    const user = await openWorkspace();
    await user.click(button("abrir clientes"));
    await user.click(button("abrir pedidos"));
    await user.click(button("importar"));
    expect(await screen.findByText("datos de pedidos: 1")).toBeVisible();
    expect(screen.getByText("datos de clientes: 0")).not.toBeVisible();
    expect(screen.getByText("estructura 1")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /clientes/ }));
    expect(screen.getByText("datos de clientes: 1")).toBeVisible();
  });

  it("importar relee el estado: el archivo pudo dejar una transacción abierta", async () => {
    const user = await openWorkspace();
    vi.mocked(db.status).mockResolvedValue({ ...tienda, inTransaction: true });
    await user.click(button("importar"));
    expect(await screen.findByText("Transacción abierta")).toBeInTheDocument();
  });

  it("se releen después de revertir", async () => {
    const user = await openWorkspace({ ...tienda, inTransaction: true });
    await user.click(button("abrir clientes"));
    await user.click(button("Revertir"));
    expect(await screen.findByText("datos de clientes: 1")).toBeVisible();
  });
});

describe("transacción abierta", () => {
  const open: ConnectionStatus = { ...tienda, inTransaction: true };
  const executed = () => vi.mocked(db.execute).mock.calls.map(([sql]) => sql);

  it("aparece cuando el estado lo dice, y Confirmar hace COMMIT", async () => {
    const user = await openWorkspace();
    await user.click(button("abrir plantilla"));
    expect(screen.queryByText("Transacción abierta")).not.toBeInTheDocument();
    vi.mocked(db.status).mockResolvedValue(open);
    await user.click(button("ejecutar CREATE"));
    expect(await screen.findByText("Transacción abierta")).toBeInTheDocument();

    vi.mocked(db.execute).mockImplementation(async (sql) => {
      if (sql === "COMMIT") vi.mocked(db.status).mockResolvedValue(tienda);
      return result(sql);
    });
    await user.click(button("Confirmar"));
    await waitFor(() => expect(screen.queryByText("Transacción abierta")).not.toBeInTheDocument());
    expect(executed()).toContain("COMMIT");
    expect(screen.getByText("Cambios confirmados.")).toBeInTheDocument();
  });

  it("Revertir hace ROLLBACK y vuelve a leer la estructura", async () => {
    const user = await openWorkspace(open);
    vi.mocked(db.execute).mockImplementation(async (sql) => {
      vi.mocked(db.status).mockResolvedValue(tienda);
      return result(sql);
    });
    await user.click(button("Revertir"));
    await waitFor(() => expect(screen.queryByText("Transacción abierta")).not.toBeInTheDocument());
    expect(executed()).toEqual(["ROLLBACK"]);
    expect(screen.getByText("estructura 1")).toBeInTheDocument();
  });

  it("si un error aborta la transacción, espera a revertir para leer la estructura", async () => {
    const user = await openWorkspace(open);
    await user.click(button("abrir plantilla"));
    await user.click(button("ejecutar con error"));
    await waitFor(() => expect(db.status).toHaveBeenCalledTimes(2));
    expect(screen.getByText("estructura 0")).toBeInTheDocument();
    await user.click(button("Revertir"));
    expect(await screen.findByText("estructura 1")).toBeInTheDocument();
  });

  it("no da por confirmada una transacción que quedó con error", async () => {
    // PostgreSQL responde a COMMIT con un ROLLBACK silencioso.
    const user = await openWorkspace(open);
    vi.mocked(db.execute).mockRejectedValue("current transaction is aborted");
    await user.click(button("Confirmar"));
    expect(await screen.findByRole("alert")).toHaveTextContent("No se confirmaron los cambios");
    expect(screen.getByRole("alert")).toHaveTextContent("solo queda revertir");
    expect(executed()).not.toContain("COMMIT");
    expect(screen.getByText("Transacción abierta")).toBeInTheDocument();
  });

  it("no da por confirmada una transacción que ya no existe", async () => {
    const user = await openWorkspace(open);
    vi.mocked(db.status).mockResolvedValue(tienda);
    await user.click(button("Confirmar"));
    expect(await screen.findByRole("alert")).toHaveTextContent("ya no estaba abierta");
    expect(db.execute).not.toHaveBeenCalled();
    expect(screen.queryByText("Transacción abierta")).not.toBeInTheDocument();
  });

  it("en producción pregunta antes de confirmar", async () => {
    const user = await openWorkspace({ ...open, environment: "production" });
    await user.click(button("Confirmar"));
    expect(screen.getByRole("dialog")).toHaveTextContent("PRODUCCIÓN");
    await user.click(button("Cancelar"));
    expect(db.execute).not.toHaveBeenCalled();
  });

  it("desconectar avisa que se pierden los cambios", async () => {
    const user = await openWorkspace(open);
    await user.click(button("Desconectar"));
    expect(screen.getByRole("dialog")).toHaveTextContent("se pierden");
    await user.click(button("Cancelar"));
    expect(db.disconnect).not.toHaveBeenCalled();

    await user.click(button("Desconectar"));
    await user.click(button("Desconectar igual"));
    expect(await screen.findByText("Conexiones")).toBeInTheDocument();
  });

  it("cerrar la ventana avisa que se pierden los cambios", async () => {
    const user = await openWorkspace(open);
    await waitFor(() => expect(closeWindow.request).toBeDefined());
    const event = { preventDefault: vi.fn() };
    closeWindow.request!(event);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(await screen.findByRole("dialog")).toHaveTextContent("se pierden");
    await user.click(button("Cancelar"));
    expect(closeWindow.destroy).not.toHaveBeenCalled();

    closeWindow.request!(event);
    await user.click(await screen.findByRole("button", { name: "Cerrar igual" }));
    expect(closeWindow.destroy).toHaveBeenCalledTimes(1);
  });

  it("al terminar la transacción la ventana se cierra sin preguntar", async () => {
    const user = await openWorkspace(open);
    await waitFor(() => expect(closeWindow.request).toBeDefined());
    vi.mocked(db.status).mockResolvedValue(tienda);
    await user.click(button("Revertir"));
    await waitFor(() => expect(screen.queryByText("Transacción abierta")).not.toBeInTheDocument());
    closeWindow.request!({ preventDefault: vi.fn() });
    await waitFor(() => expect(closeWindow.destroy).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("si la ventana no se puede cerrar, lo dice", async () => {
    const user = await openWorkspace(open);
    await waitFor(() => expect(closeWindow.request).toBeDefined());
    closeWindow.destroy.mockRejectedValue("window.destroy not allowed");
    closeWindow.request!({ preventDefault: vi.fn() });
    await user.click(await screen.findByRole("button", { name: "Cerrar igual" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("No se pudo cerrar la ventana");
  });

  // Si se recarga la página, Tauri conserva al que escuchaba antes y deja de cerrar
  // la ventana por su cuenta: tiene que haber siempre alguien que la cierre.
  it.each([
    ["en el área de trabajo", () => openWorkspace()],
    ["en la pantalla de conexiones", () => render(<App />)],
  ])("sin transacción la ventana se cierra sin preguntar, %s", async (_, start) => {
    await start();
    await waitFor(() => expect(closeWindow.request).toBeDefined());
    closeWindow.request!({ preventDefault: vi.fn() });
    await waitFor(() => expect(closeWindow.destroy).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("al desconectar con una transacción abierta la ventana ya no pregunta", async () => {
    const user = await openWorkspace(open);
    await user.click(button("Desconectar"));
    await user.click(button("Desconectar igual"));
    await screen.findByText("Conexiones");
    closeWindow.request!({ preventDefault: vi.fn() });
    await waitFor(() => expect(closeWindow.destroy).toHaveBeenCalledTimes(1));
  });
});
