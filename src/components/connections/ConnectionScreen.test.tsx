import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/services/database";
import { renderApp } from "@/test/render";
import type { ConnectionProfile, ConnectionStatus } from "@/types/connection";
import { ConnectionScreen } from "./ConnectionScreen";

vi.mock("@/services/database");

const api = vi.mocked(db);

const profile = (id: string, changes: Partial<ConnectionProfile> = {}): ConnectionProfile => ({
  id,
  name: id,
  description: null,
  folder: null,
  tags: [],
  config: {
    host: `${id}.ejemplo.com`,
    port: 5432,
    database: "datos",
    username: "ana",
    sslMode: "require",
    options: "endpoint=ep-1",
    requireChannelBinding: true,
  },
  environment: "development",
  isFavorite: false,
  autoConnect: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  lastUsed: null,
  useCount: 0,
  ...changes,
});

const connected: ConnectionStatus = {
  connected: true,
  profileId: "tienda",
  profileName: "tienda",
  environment: "development",
  host: "h",
  port: 5432,
  database: "d",
  username: "u",
  inTransaction: false,
};

const tienda = profile("tienda", { environment: "production", folder: "Clientes" });
const blog = profile("blog", { lastUsed: new Date(Date.now() - 7_200_000).toISOString() });

/** Una respuesta del motor que se resuelve cuando el test quiere. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function open(profiles: ConnectionProfile[] = [], initialError?: string) {
  api.listConnections.mockResolvedValue(profiles);
  const onConnected = vi.fn();
  const view = renderApp(<ConnectionScreen onConnected={onConnected} initialError={initialError} />);
  await waitFor(() => expect(screen.queryByText("Cargando conexiones…")).not.toBeInTheDocument());
  return { onConnected, ...view };
}

const row = (name: string) => {
  const item = screen.getByText(name, { selector: "li span" }).closest("li");
  if (!item) throw new Error(`No está ${name} en la lista`);
  return within(item);
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });

type User = Awaited<ReturnType<typeof open>>["user"];

async function menu(user: User, name: string, action: RegExp) {
  await user.click(button(`Más acciones para ${name}`));
  await user.click(await screen.findByRole("menuitem", { name: action }));
}

async function fill(user: User, label: string, text: string) {
  const input = screen.getByLabelText(label);
  await user.clear(input);
  if (text) await user.type(input, text);
}

/** Como se carga de verdad: pegando. */
async function pasteUrl(user: User, text = URL) {
  await user.click(screen.getByLabelText("URL de conexión"));
  await user.paste(text);
}

const URL = "postgresql://ana:hunter2@db.ejemplo.com/tienda?sslmode=require";

beforeEach(() => {
  vi.resetAllMocks();
});

describe("conexiones guardadas", () => {
  it("muestra a dónde va cada una y su último uso", async () => {
    await open([tienda, blog]);
    expect(row("tienda").getByText("Producción")).toBeVisible();
    expect(row("tienda").getByText("ana@tienda.ejemplo.com/datos")).toBeVisible();
    expect(row("tienda").getByText(/sin usar/i)).toBeVisible();
    expect(row("blog").getByText(/hace 2 horas/)).toBeVisible();
  });

  it("se conecta con un clic, y un doble clic no lanza otra", async () => {
    const answer = deferred<ConnectionStatus>();
    api.connectSaved.mockReturnValue(answer.promise);
    const { user, onConnected } = await open([tienda, blog]);

    await user.dblClick(button("Conectar a tienda"));
    expect(row("tienda").getByText("Conectando…")).toBeVisible();
    expect(button("Conectar a blog")).toBeDisabled();
    expect(button("Guardar y conectar")).toBeDisabled();

    await act(async () => answer.resolve(connected));
    expect(api.connectSaved).toHaveBeenCalledExactlyOnceWith("tienda");
    expect(onConnected).toHaveBeenCalledExactlyOnceWith(connected);
  });

  it("dos clics antes de que React redibuje tampoco lanzan dos", async () => {
    api.connectSaved.mockReturnValue(deferred<ConnectionStatus>().promise);
    await open([tienda]);
    const connect = button("Conectar a tienda");
    act(() => {
      connect.click();
      connect.click();
    });
    expect(api.connectSaved).toHaveBeenCalledTimes(1);
  });

  it("si no conecta, lo dice en esa conexión y se puede reintentar", async () => {
    api.connectSaved.mockRejectedValueOnce("Usuario o contraseña incorrectos.");
    const { user, onConnected } = await open([tienda, blog]);
    await user.click(button("Conectar a tienda"));
    expect(await row("tienda").findByRole("alert")).toHaveTextContent("contraseña incorrectos");
    expect(row("blog").queryByRole("alert")).not.toBeInTheDocument();

    api.connectSaved.mockResolvedValueOnce(connected);
    await user.click(button("Conectar a tienda"));
    expect(onConnected).toHaveBeenCalledWith(connected);
  });

  it("descarta la respuesta si la pantalla ya no está", async () => {
    const answer = deferred<ConnectionStatus>();
    api.connectSaved.mockReturnValue(answer.promise);
    const { user, onConnected, unmount } = await open([tienda]);
    await user.click(button("Conectar a tienda"));
    unmount();
    await act(async () => answer.resolve(connected));
    expect(onConnected).not.toHaveBeenCalled();
  });

  it("busca por nombre, entorno sin tildes, carpeta y etiqueta", async () => {
    const others = ["a", "b", "c"].map((id) => profile(id, { tags: [`etiqueta-${id}`] }));
    const { user } = await open([tienda, blog, ...others, profile("d")]);
    const search = screen.getByRole("searchbox", { name: "Buscar conexiones" });
    const names = () =>
      screen.queryAllByRole("button", { name: /^Conectar a/ }).map((b) => b.getAttribute("aria-label"));

    await user.type(search, "produccion");
    expect(names()).toEqual(["Conectar a tienda"]);
    await user.clear(search);
    await user.type(search, "clientes TIENDA");
    expect(names()).toEqual(["Conectar a tienda"]);
    await user.clear(search);
    await user.type(search, "etiqueta-b");
    expect(names()).toEqual(["Conectar a b"]);
    await user.clear(search);
    await user.type(search, "nada");
    expect(screen.getByText(/ninguna conexión coincide con «nada»/i)).toBeVisible();
  });

  it("con pocas conexiones no hay buscador", async () => {
    await open([tienda, blog]);
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  });

  it("marca como favorita sin perder los demás datos", async () => {
    const { user } = await open([tienda]);
    api.saveConnection.mockResolvedValue({ ...tienda, isFavorite: true });
    api.listConnections.mockResolvedValue([{ ...tienda, isFavorite: true }]);
    await user.click(button("Favorita: tienda"));

    expect(api.saveConnection).toHaveBeenCalledWith(
      "tienda",
      expect.objectContaining({
        name: "tienda",
        folder: "Clientes",
        environment: "production",
        isFavorite: true,
      }),
      { config: tienda.config },
    );
    await waitFor(() =>
      expect(button("Favorita: tienda")).toHaveAttribute("aria-pressed", "true"),
    );
  });

  it("borrar: cancelar no borra nada y devuelve el foco", async () => {
    const { user } = await open([tienda]);
    await menu(user, "tienda", /borrar/i);
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(/contraseña guardada/);
    await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
    expect(api.deleteConnection).not.toHaveBeenCalled();
    await waitFor(() => expect(button("Más acciones para tienda")).toHaveFocus());
  });

  it("borrar: al aceptar la saca de la lista y del formulario que la editaba", async () => {
    api.deleteConnection.mockResolvedValue();
    const { user } = await open([tienda, blog]);
    await menu(user, "tienda", /editar/i);
    await menu(user, "tienda", /borrar/i);
    api.listConnections.mockResolvedValue([blog]);
    await user.click(await screen.findByRole("button", { name: "Borrar" }));

    expect(api.deleteConnection).toHaveBeenCalledExactlyOnceWith("tienda");
    await waitFor(() => expect(screen.queryByText("tienda")).not.toBeInTheDocument());
    expect(screen.getByRole("heading", { name: "Nueva conexión" })).toBeVisible();
  });

  it("si no se pudo borrar, lo dice y la conexión sigue", async () => {
    api.deleteConnection.mockRejectedValue("No se pudo borrar la contraseña guardada.");
    const { user } = await open([tienda]);
    await menu(user, "tienda", /borrar/i);
    await user.click(await screen.findByRole("button", { name: "Borrar" }));
    expect(await row("tienda").findByRole("alert")).toHaveTextContent("No se pudo borrar");
  });

  it("si la lista no carga, muestra el motivo y reintenta", async () => {
    api.listConnections.mockRejectedValueOnce("El archivo no se puede leer.");
    const { user } = renderApp(<ConnectionScreen onConnected={vi.fn()} />);
    expect(screen.getByText("Cargando conexiones…")).toBeVisible();
    expect(await screen.findByRole("alert")).toHaveTextContent("El archivo no se puede leer.");
    expect(screen.queryByText(/todavía no guardaste/i)).not.toBeInTheDocument();

    api.listConnections.mockResolvedValueOnce([tienda]);
    await user.click(button("Reintentar"));
    expect(await screen.findByText("tienda")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("sin conexiones explica cómo empezar", async () => {
    await open([]);
    expect(screen.getByText(/todavía no guardaste ninguna/i)).toBeVisible();
  });

  it("muestra el error de la conexión automática y se puede descartar", async () => {
    const { user } = await open([], "No se pudo conectar a «tienda».");
    expect(screen.getByRole("alert")).toHaveTextContent("No se pudo conectar a «tienda».");
    await user.click(button("Descartar el aviso"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("conexión nueva", () => {
  it("por URL: la guarda y se conecta con Enter", async () => {
    const saved = profile("nueva");
    api.saveConnection.mockResolvedValue(saved);
    api.connectSaved.mockResolvedValue(connected);
    const { user, onConnected } = await open();

    const url = screen.getByLabelText("URL de conexión");
    expect(url).toHaveAttribute("type", "password");
    await user.type(screen.getByLabelText("Nombre"), "Mi tienda");
    await pasteUrl(user);
    await user.keyboard("{Enter}");

    expect(api.saveConnection).toHaveBeenCalledExactlyOnceWith(
      null,
      { name: "Mi tienda", environment: "development", isFavorite: false, autoConnect: false },
      { connectionString: URL },
    );
    expect(api.connectSaved).toHaveBeenCalledExactlyOnceWith("nueva");
    expect(api.connect).not.toHaveBeenCalled();
    expect(onConnected).toHaveBeenCalledExactlyOnceWith(connected);
    expect(screen.getByLabelText("URL de conexión")).toHaveValue("");
  });

  it("la URL se puede ver, y debajo dice a dónde va sin la contraseña", async () => {
    const { user } = await open();
    await pasteUrl(user);
    expect(screen.getByText("ana@db.ejemplo.com/tienda")).toBeVisible();
    await user.click(button("Mostrar URL"));
    expect(screen.getByLabelText("URL de conexión")).toHaveAttribute("type", "text");
    await user.click(button("Ocultar URL"));
    expect(screen.getByLabelText("URL de conexión")).toHaveAttribute("type", "password");
  });

  it("por campos y sin guardar: solo se conecta", async () => {
    api.connect.mockResolvedValue({ ...connected, profileId: null });
    const { user, onConnected } = await open();
    await user.click(screen.getByRole("tab", { name: "Campos" }));
    await fill(user, "Host", "db.ejemplo.com");
    await fill(user, "Puerto", "6543");
    await fill(user, "Base de datos", "tienda");
    await fill(user, "Usuario", "ana");
    await fill(user, "Contraseña", "p@ss/w:rd#1");
    await user.click(screen.getByRole("combobox", { name: "SSL" }));
    await user.click(await screen.findByRole("option", { name: "Obligatorio" }));
    await user.click(screen.getByRole("checkbox", { name: "Guardar esta conexión" }));
    expect(screen.queryByLabelText("Nombre")).not.toBeInTheDocument();
    await user.click(button("Conectar"));

    expect(api.connect).toHaveBeenCalledExactlyOnceWith({
      config: {
        host: "db.ejemplo.com",
        port: 6543,
        database: "tienda",
        username: "ana",
        sslMode: "require",
      },
      password: "p@ss/w:rd#1",
    });
    expect(api.saveConnection).not.toHaveBeenCalled();
    expect(onConnected).toHaveBeenCalledTimes(1);
  });

  it("guarda el entorno, favorita y conexión automática elegidos", async () => {
    api.saveConnection.mockResolvedValue(profile("nueva"));
    api.connectSaved.mockResolvedValue(connected);
    const { user } = await open();
    await pasteUrl(user);
    await user.type(screen.getByLabelText("Nombre"), "Producción");
    await user.click(screen.getByRole("combobox", { name: "Entorno" }));
    await user.click(await screen.findByRole("option", { name: "Producción" }));
    await user.click(screen.getByRole("checkbox", { name: "Favorita" }));
    await user.click(screen.getByRole("checkbox", { name: "Conectar automáticamente al abrir" }));
    await user.click(button("Guardar y conectar"));
    expect(api.saveConnection).toHaveBeenCalledWith(
      null,
      { name: "Producción", environment: "production", isFavorite: true, autoConnect: true },
      { connectionString: URL },
    );
  });

  it("marca los campos que faltan al intentar, no antes", async () => {
    const { user } = await open();
    expect(screen.queryByText("Pegá la URL de conexión.")).not.toBeInTheDocument();
    await user.click(button("Guardar y conectar"));
    const url = screen.getByLabelText("URL de conexión");
    expect(url).toHaveAccessibleDescription(/pegá la url/i);
    expect(url).toHaveFocus();
    expect(screen.getByLabelText("Nombre")).toBeInvalid();

    await user.type(url, "p");
    expect(url).toBeValid();
    expect(screen.getByLabelText("Nombre")).toBeInvalid();
    expect(api.saveConnection).not.toHaveBeenCalled();
  });

  it("si no se pudo guardar, no conecta y conserva lo escrito", async () => {
    api.saveConnection.mockRejectedValue("Ya hay una conexión llamada «tienda».");
    const { user } = await open([tienda]);
    await pasteUrl(user);
    await user.type(screen.getByLabelText("Nombre"), "tienda");
    await user.click(button("Guardar y conectar"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Ya hay una conexión");
    expect(api.connectSaved).not.toHaveBeenCalled();
    expect(screen.getByLabelText("URL de conexión")).toHaveValue(URL);
  });

  it("guardada pero sin conectar: lo dice, actualiza la lista y reintentar no crea otra", async () => {
    const saved = profile("nueva");
    api.saveConnection.mockResolvedValue(saved);
    api.connectSaved.mockRejectedValueOnce("El servidor no responde.");
    const { user, onConnected } = await open();
    api.listConnections.mockResolvedValue([saved]);
    await pasteUrl(user);
    await user.type(screen.getByLabelText("Nombre"), "nueva");
    await user.click(button("Guardar y conectar"));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("«nueva» quedó guardada, pero no se pudo conectar.");
    expect(alert).toHaveTextContent("El servidor no responde.");
    expect(document.body.innerHTML).not.toContain("hunter2");
    expect(button("Conectar a nueva")).toBeEnabled();
    expect(screen.getByRole("heading", { name: "Editar «nueva»" })).toBeVisible();
    expect(screen.getByLabelText("Contraseña")).toHaveValue("");

    api.connectSaved.mockResolvedValueOnce(connected);
    await user.click(button("Guardar y conectar"));
    expect(api.saveConnection).toHaveBeenLastCalledWith(
      "nueva",
      expect.objectContaining({ name: "nueva" }),
      { config: saved.config, password: undefined },
    );
    expect(onConnected).toHaveBeenCalledExactlyOnceWith(connected);
  });

  it("no guarda la contraseña ni la URL en localStorage", async () => {
    api.saveConnection.mockResolvedValue(profile("nueva"));
    api.connectSaved.mockResolvedValue(connected);
    const { user } = await open();
    await user.type(screen.getByLabelText("Nombre"), "x");
    await pasteUrl(user);
    await user.keyboard("{Enter}");
    expect(JSON.stringify({ ...localStorage })).not.toContain("hunter2");
  });
});

describe("probar", () => {
  it("muestra la versión y la demora, y el resultado se va al cambiar los datos", async () => {
    api.testConnection.mockResolvedValue({ serverVersion: "16.2", latencyMs: 34 });
    const { user } = await open();
    await pasteUrl(user);
    await user.click(button("Probar"));
    expect(await screen.findByText(/PostgreSQL 16\.2, 34 ms/)).toBeVisible();
    expect(api.testConnection).toHaveBeenCalledExactlyOnceWith(null, { connectionString: URL });

    await user.type(screen.getByLabelText("Nombre"), "x");
    expect(screen.getByText(/PostgreSQL 16\.2/)).toBeVisible();
    await user.type(screen.getByLabelText("URL de conexión"), "&a=b");
    expect(screen.queryByText(/PostgreSQL 16\.2/)).not.toBeInTheDocument();
  });

  it("descarta la respuesta de datos que ya cambiaron", async () => {
    const answer = deferred<{ serverVersion: string; latencyMs: number }>();
    api.testConnection.mockReturnValue(answer.promise);
    const { user } = await open();
    await pasteUrl(user);
    await user.click(button("Probar"));
    expect(button("Probando…")).toBeDisabled();
    await user.type(screen.getByLabelText("URL de conexión"), "x");
    expect(button("Probar")).toBeEnabled();
    await act(async () => answer.resolve({ serverVersion: "16.2", latencyMs: 34 }));
    expect(screen.queryByText(/PostgreSQL 16\.2/)).not.toBeInTheDocument();
  });
});

describe("editar y duplicar", () => {
  it("sin escribir la contraseña conserva la guardada y lo que no se muestra", async () => {
    api.saveConnection.mockResolvedValue(tienda);
    const { user } = await open([tienda, blog]);
    await menu(user, "tienda", /editar/i);
    expect(screen.getByLabelText("Host")).toHaveFocus();
    // Al terminar de cerrarse, el menú devuelve el foco a su botón: acá no tiene que pasar.
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(screen.getByLabelText("Host")).toHaveFocus();
    expect(button("Favorita: tienda")).toBeDisabled();
    expect(screen.getByText(/se conserva la guardada/)).toBeVisible();

    await fill(user, "Nombre", "Tienda nueva");
    await fill(user, "Base de datos", "otra");
    await user.click(button("Guardar"));

    expect(api.saveConnection).toHaveBeenCalledExactlyOnceWith(
      "tienda",
      {
        name: "Tienda nueva",
        description: null,
        folder: "Clientes",
        tags: [],
        environment: "production",
        isFavorite: false,
        autoConnect: false,
      },
      { config: { ...tienda.config, database: "otra" }, password: undefined },
    );
    expect(api.connectSaved).not.toHaveBeenCalled();
    expect(await screen.findByText("Se guardó «tienda».")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Nueva conexión" })).toBeVisible();
    expect(api.listConnections).toHaveBeenCalledTimes(2);
  });

  it("al cambiar el host avisa junto a la contraseña, y muestra igual el rechazo del motor", async () => {
    api.testConnection.mockRejectedValue("Escribí de nuevo la contraseña para ese servidor.");
    const { user } = await open([tienda]);
    await menu(user, "tienda", /editar/i);
    const password = screen.getByLabelText("Contraseña");
    expect(password).not.toHaveAccessibleDescription(/de nuevo/);

    await fill(user, "Host", "otro.ejemplo.com");
    expect(password).toHaveAccessibleDescription(
      /cambiaste el host: escribí la contraseña de nuevo/i,
    );
    await user.click(button("Probar"));
    expect(api.testConnection).toHaveBeenCalledWith("tienda", expect.anything());
    expect(await screen.findByRole("alert")).toHaveTextContent("Escribí de nuevo la contraseña");

    await user.type(password, "x");
    expect(password).not.toHaveAccessibleDescription(/de nuevo/);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("Cancelar descarta lo escrito", async () => {
    const { user } = await open([tienda]);
    await menu(user, "tienda", /editar/i);
    await user.type(screen.getByLabelText("Contraseña"), "hunter2");
    await user.click(button("Cancelar"));
    expect(screen.getByRole("heading", { name: "Nueva conexión" })).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "Campos" }));
    expect(screen.getByLabelText("Contraseña")).toHaveValue("");
    expect(api.saveConnection).not.toHaveBeenCalled();
  });

  it("duplicar crea otra conexión y avisa que falta la contraseña", async () => {
    api.saveConnection.mockResolvedValue(profile("copia"));
    api.connectSaved.mockResolvedValue(connected);
    const { user } = await open([tienda]);
    await menu(user, "tienda", /duplicar/i);
    expect(screen.getByLabelText("Nombre")).toHaveValue("tienda (copia)");
    expect(screen.getByText(/no se copia/)).toBeVisible();
    await user.type(screen.getByLabelText("Contraseña"), "x");
    await user.click(button("Guardar y conectar"));
    expect(api.saveConnection).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ name: "tienda (copia)", folder: "Clientes" }),
      { config: tienda.config, password: "x" },
    );
  });
});
