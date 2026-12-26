import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/services/database";
import { renderApp } from "@/test/render";
import type { CellValue, QueryResult, TableMetadata } from "@/types/database";
import { TableView, type TableViewProps } from "./TableView";
import { column, page, primaryKey } from "./testData";

vi.mock("@/services/database");
vi.mock("@/components/files/ExportDialog", () => ({
  ExportDialog: ({ open, source }: { open: boolean; source: unknown }) =>
    open ? <p>exportar {JSON.stringify(source)}</p> : null,
}));

const clientes = { schema: "ventas", name: "clientes" };

const metadata: TableMetadata = {
  columns: [
    primaryKey("id", "int8"),
    column("nombre", "text"),
    column("saldo", "numeric"),
    column("activo", "bool", { is_nullable: false }),
    column("estado", "estado", { enum_values: ["alta", "baja"] }),
    column("datos", "jsonb"),
    column("total", "numeric", { is_generated: true }),
  ],
  foreign_keys: [],
};

const BIG_ID = "9223372036854775807";
const ana: CellValue[] = [BIG_ID, "Ana", "1.10", true, "alta", '{"a": 1}', "5.00"];
const luis: CellValue[] = [2, null, "2.50", false, "baja", null, "6.00"];

const cell = (row: number, col: number) =>
  document.querySelector<HTMLElement>(`[data-row="${row}"][data-column="${col}"]`)!;
const editor = () => screen.getByRole("group", { name: /^Editar/ });
const lastBrowse = () => vi.mocked(db.browse).mock.lastCall![0];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

async function open(props: Partial<TableViewProps> = {}) {
  const onOpenTable = vi.fn();
  const all: TableViewProps = {
    table: clientes,
    isView: false,
    initialFilters: [],
    environment: "development",
    active: true,
    refreshKey: 0,
    onOpenTable,
    onOpenVectors: vi.fn(),
    ...props,
  };
  const view = renderApp(<TableView {...all} />);
  await screen.findByRole("grid");
  await waitFor(() => expect(db.tableMetadata).toHaveBeenCalled());
  return {
    ...view,
    onOpenTable,
    update: (next: Partial<TableViewProps>) => view.rerender(<TableView {...all} {...next} />),
  };
}

beforeEach(() => {
  vi.mocked(db.tableMetadata).mockReset().mockResolvedValue(metadata);
  vi.mocked(db.browse).mockReset().mockResolvedValue(page(metadata, [ana, luis]));
  vi.mocked(db.updateRow).mockReset();
  vi.mocked(db.insertRow).mockReset();
  vi.mocked(db.deleteRow).mockReset();
  vi.mocked(db.cancel).mockReset().mockResolvedValue();
});

describe("TableView: datos", () => {
  it("pide la primera página y muestra el total", async () => {
    vi.mocked(db.browse).mockResolvedValue(page(metadata, [ana, luis], { total: 1234 }));
    await open();
    expect(lastBrowse()).toEqual({
      table: clientes,
      filters: [],
      order_by: null,
      descending: false,
      page: 1,
      page_size: 50,
    });
    expect(screen.getByText("1.234 filas")).toBeInTheDocument();
    expect(screen.getByText(BIG_ID)).toBeInTheDocument();
    expect(screen.getByText("Filas 1 a 2 de 1.234")).toBeInTheDocument();
  });

  it("pagina, y al ordenar vuelve a la página 1", async () => {
    vi.mocked(db.browse).mockResolvedValue(page(metadata, [ana, luis], { total: 120 }));
    const { user } = await open();
    await user.click(screen.getByRole("button", { name: "Página siguiente" }));
    await waitFor(() => expect(lastBrowse().page).toBe(2));
    await user.click(screen.getByRole("button", { name: "Última página" }));
    await waitFor(() => expect(lastBrowse().page).toBe(3));
    expect(screen.getByRole("button", { name: "Página siguiente" })).toBeDisabled();

    const saldo = screen.getByRole("columnheader", { name: /saldo/ });
    await user.click(saldo);
    expect(lastBrowse()).toMatchObject({ page: 1, order_by: "saldo", descending: false });
    await user.click(saldo);
    expect(lastBrowse()).toMatchObject({ order_by: "saldo", descending: true });
    await user.click(saldo);
    expect(lastBrowse()).toMatchObject({ order_by: null });
  });

  it("recuerda el tamaño de página, y con «Todas» avisa si hay más", async () => {
    vi.mocked(db.browse).mockResolvedValue(page(metadata, [ana], { total: 25_000 }));
    const { user, unmount } = await open();
    await user.click(screen.getByRole("combobox", { name: "Filas por página" }));
    await user.click(screen.getByRole("option", { name: "Todas" }));
    await waitFor(() => expect(lastBrowse()).toMatchObject({ page: 1, page_size: 10_000 }));
    expect(screen.getByText(/van de a 10\.000 por página/)).toBeInTheDocument();

    unmount();
    await open();
    expect(lastBrowse().page_size).toBe(10_000);
  });

  it("descarta la respuesta de un pedido viejo", async () => {
    const { user } = await open();
    const slow = deferred<QueryResult>();
    const fast = deferred<QueryResult>();
    vi.mocked(db.browse).mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);
    const nombre = screen.getByRole("columnheader", { name: /nombre/ });
    await user.click(nombre);
    await user.click(nombre);
    fast.resolve(page(metadata, [[1, "nueva", null, true, null, null, null]]));
    expect(await screen.findByText("nueva")).toBeInTheDocument();
    await act(async () =>
      slow.resolve(page(metadata, [[1, "vieja", null, true, null, null, null]])),
    );
    expect(screen.getByText("nueva")).toBeInTheDocument();
    expect(screen.queryByText("vieja")).not.toBeInTheDocument();
  });

  it("al pasar a otra tabla descarta lo que falte de la anterior", async () => {
    const slow = deferred<QueryResult>();
    const { user, update } = await open();
    vi.mocked(db.browse).mockReturnValueOnce(slow.promise);
    await user.click(screen.getByRole("button", { name: "Actualizar" }));
    vi.mocked(db.browse).mockResolvedValue(
      page(metadata, [[1, "de pedidos", null, true, null, null, null]]),
    );
    update({ table: { schema: "ventas", name: "pedidos" } });
    expect(await screen.findByText("de pedidos")).toBeInTheDocument();
    await act(async () => slow.resolve(page(metadata, [ana])));
    expect(screen.queryByText("Ana")).not.toBeInTheDocument();
  });

  it("al recargar deja los datos a la vista, y si falla muestra el error", async () => {
    const { user } = await open();
    const reload = deferred<QueryResult>();
    vi.mocked(db.browse).mockReturnValueOnce(reload.promise);
    await user.click(screen.getByRole("button", { name: "Actualizar" }));
    expect(screen.getByText("Ana")).toBeInTheDocument();
    reload.reject("se cortó la conexión");
    expect(await screen.findByRole("alert")).toHaveTextContent("se cortó la conexión");
    expect(screen.getByText("Ana")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Reintentar" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("si la base no contesta, ofrece cancelar", async () => {
    const { user } = await open();
    const slow = deferred<QueryResult>();
    vi.mocked(db.browse).mockReturnValueOnce(slow.promise);
    vi.mocked(db.cancel).mockRejectedValueOnce("sin red").mockResolvedValueOnce();
    await user.click(screen.getByRole("button", { name: "Actualizar" }));
    expect(screen.queryByRole("button", { name: "Cancelar la carga" })).not.toBeInTheDocument();
    const cancel = await screen.findByRole("button", { name: "Cancelar la carga" }, { timeout: 4000 });
    await user.click(cancel);
    expect(await screen.findByText("sin red")).toBeInTheDocument();
    await user.click(cancel);
    const id = vi.mocked(db.browse).mock.lastCall![1];
    expect(vi.mocked(db.cancel).mock.calls).toEqual([[id], [id]]);
    await act(async () => slow.reject("Consulta cancelada."));
    expect(screen.getByText("Consulta cancelada.")).toBeInTheDocument();
    expect(cancel).not.toBeInTheDocument();
    expect(screen.getByText("Ana")).toBeInTheDocument();
  });

  it("corta lo que ya nadie va a ver, para no hacer esperar a lo demás", async () => {
    const { user, unmount } = await open();
    vi.mocked(db.browse).mockReturnValue(new Promise(() => {}));
    await user.click(screen.getByRole("button", { name: "Actualizar" }));
    expect(db.cancel).not.toHaveBeenCalled();
    const first = vi.mocked(db.browse).mock.lastCall![1];
    await user.click(screen.getByRole("columnheader", { name: /nombre/ }));
    expect(vi.mocked(db.cancel).mock.calls).toEqual([[first]]);
    const second = vi.mocked(db.browse).mock.lastCall![1];
    unmount();
    expect(vi.mocked(db.cancel).mock.calls).toEqual([[first], [second]]);
  });

  it("oculta no ocupa la conexión, y al mostrarse retoma lo que faltaba", async () => {
    const { user, update } = await open();
    update({ active: false });
    update({ active: true });
    expect(db.browse).toHaveBeenCalledTimes(1);
    expect(db.cancel).not.toHaveBeenCalled();

    vi.mocked(db.browse).mockReturnValueOnce(new Promise(() => {}));
    await user.click(screen.getByRole("button", { name: "Actualizar" }));
    update({ active: false });
    expect(vi.mocked(db.cancel).mock.calls).toEqual([[vi.mocked(db.browse).mock.lastCall![1]]]);
    expect(db.browse).toHaveBeenCalledTimes(2);

    vi.mocked(db.browse).mockResolvedValue(
      page(metadata, [[1, "nueva", null, true, null, null, null]]),
    );
    update({ active: true });
    expect(await screen.findByText("nueva")).toBeInTheDocument();
    expect(db.browse).toHaveBeenCalledTimes(3);
  });

  it("exporta con los filtros aplicados", async () => {
    const filters = [{ column: "nombre", operator: "=" as const, value: "Ana" }];
    const { user } = await open({ initialFilters: filters });
    await user.click(screen.getByRole("button", { name: "Exportar" }));
    expect(screen.getByText(/^exportar/)).toHaveTextContent(
      JSON.stringify({ kind: "table", table: clientes, filters, isView: false }),
    );
  });
});

describe("TableView: filtros", () => {
  it("arranca con los filtros iniciales y se quitan de a uno", async () => {
    const { user } = await open({
      initialFilters: [
        { column: "id", operator: "=", value: BIG_ID },
        { column: "nombre", operator: "IS NULL", value: "" },
      ],
    });
    expect(lastBrowse().filters).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: `Quitar filtro: id es igual a "${BIG_ID}"` }));
    expect(lastBrowse().filters).toEqual([{ column: "nombre", operator: "IS NULL", value: "" }]);
    expect(screen.getByText("nombre es NULL")).toBeInTheDocument();
  });

  it("agrega un filtro y vuelve a la página 1", async () => {
    vi.mocked(db.browse).mockResolvedValue(page(metadata, [ana, luis], { total: 120 }));
    const { user } = await open();
    await user.click(screen.getByRole("button", { name: "Página siguiente" }));
    await waitFor(() => expect(lastBrowse().page).toBe(2));

    await user.click(screen.getByRole("button", { name: "Filtrar" }));
    await user.click(screen.getByRole("combobox", { name: "Columna" }));
    await user.click(screen.getByRole("option", { name: "nombre" }));
    await user.click(screen.getByRole("combobox", { name: "Condición" }));
    await user.click(screen.getByRole("option", { name: "contiene" }));
    await user.type(screen.getByLabelText("Valor"), "an{Enter}");
    expect(lastBrowse()).toMatchObject({
      page: 1,
      filters: [{ column: "nombre", operator: "CONTAINS", value: "an" }],
    });
  });

  it("«es NULL» no pide valor", async () => {
    const { user } = await open();
    await user.click(screen.getByRole("button", { name: "Filtrar" }));
    expect(screen.getByRole("button", { name: "Agregar filtro" })).toBeDisabled();
    await user.click(screen.getByRole("combobox", { name: "Condición" }));
    await user.click(screen.getByRole("option", { name: "es NULL" }));
    expect(screen.queryByLabelText("Valor")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Agregar filtro" }));
    expect(lastBrowse().filters).toEqual([{ column: "id", operator: "IS NULL", value: "" }]);
  });
});

describe("TableView: editar", () => {
  it("guarda con la clave original y muestra la fila que devuelve la base", async () => {
    vi.mocked(db.updateRow).mockResolvedValue([BIG_ID, "ANITA", ...ana.slice(2)]);
    const { user } = await open();
    await user.dblClick(screen.getByText("Ana"));
    const input = within(editor()).getByLabelText("Valor de nombre");
    expect(input).toHaveFocus();
    await user.keyboard("Anita{Enter}");
    expect(db.updateRow).toHaveBeenCalledWith(clientes, { id: BIG_ID }, { nombre: "Anita" });
    expect(await screen.findByText("ANITA")).toBeInTheDocument();
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
    expect(cell(0, 1)).toHaveFocus();
    expect(db.browse).toHaveBeenCalledTimes(1);
  });

  it("al cambiar la clave primaria ubica la fila por el valor anterior", async () => {
    vi.mocked(db.updateRow).mockResolvedValue([3, ...luis.slice(1)]);
    const { user } = await open();
    await user.dblClick(cell(1, 0));
    await user.clear(within(editor()).getByLabelText("Valor de id"));
    await user.keyboard("3{Enter}");
    expect(db.updateRow).toHaveBeenCalledWith(clientes, { id: 2 }, { id: "3" });
    await waitFor(() => expect(cell(1, 0)).toHaveTextContent("3"));
  });

  it("abre con Enter y cancela con Escape sin escribir", async () => {
    const { user } = await open();
    await user.click(screen.getByText("Ana"));
    await user.keyboard("{Enter}");
    await user.keyboard("zzz{Escape}");
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
    expect(screen.getByText("Ana")).toBeInTheDocument();
    expect(cell(0, 1)).toHaveFocus();
    expect(db.updateRow).not.toHaveBeenCalled();
  });

  it("si no hubo cambio no escribe, tampoco si solo cambió el formato del JSON", async () => {
    const { user } = await open();
    await user.dblClick(screen.getByText("1.10"));
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("group")).not.toBeInTheDocument();

    await user.dblClick(cell(0, 5));
    const json = within(editor()).getByLabelText<HTMLTextAreaElement>("Valor de datos");
    expect(json.value).toBe('{\n  "a": 1\n}');
    await user.type(json, "  ");
    await user.click(within(editor()).getByRole("button", { name: "Guardar" }));
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
    expect(db.updateRow).not.toHaveBeenCalled();
  });

  it("manda numeric como texto, sin tocarlo", async () => {
    vi.mocked(db.updateRow).mockResolvedValue(ana);
    const { user } = await open();
    await user.dblClick(screen.getByText("1.10"));
    await user.clear(within(editor()).getByLabelText("Valor de saldo"));
    await user.keyboard("12345678901234567890.10{Enter}");
    expect(db.updateRow).toHaveBeenCalledWith(
      clientes,
      { id: BIG_ID },
      { saldo: "12345678901234567890.10" },
    );
  });

  it("si falla conserva lo escrito y deja reintentar", async () => {
    vi.mocked(db.updateRow).mockRejectedValueOnce("valor inválido").mockResolvedValue(ana);
    const { user } = await open();
    await user.dblClick(screen.getByText("1.10"));
    const input = within(editor()).getByLabelText("Valor de saldo");
    await user.type(input, "x{Enter}");
    expect(await within(editor()).findByRole("alert")).toHaveTextContent("valor inválido");
    expect(input).toHaveValue("1.10x");
    await waitFor(() => expect(input).toHaveFocus());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(db.updateRow).toHaveBeenCalledTimes(2));
  });

  it("si la fila ya no existe avisa y recarga", async () => {
    vi.mocked(db.updateRow).mockResolvedValue(null);
    const { user } = await open();
    await user.dblClick(screen.getByText("Ana"));
    await user.keyboard("x{Enter}");
    expect(await screen.findByText(/La fila ya no existe/)).toBeInTheDocument();
    expect(db.browse).toHaveBeenCalledTimes(2);
  });

  it("NULL y texto vacío son dos valores distintos", async () => {
    vi.mocked(db.updateRow).mockResolvedValue(ana);
    const { user } = await open();
    await user.dblClick(screen.getByText("Ana"));
    await user.click(within(editor()).getByRole("button", { name: "NULL" }));
    expect(within(editor()).getByLabelText("Valor de nombre")).toHaveAttribute("placeholder", "NULL");
    await user.click(within(editor()).getByRole("button", { name: "Guardar" }));
    expect(db.updateRow).toHaveBeenLastCalledWith(clientes, { id: BIG_ID }, { nombre: null });

    await waitFor(() => expect(screen.queryByRole("group")).not.toBeInTheDocument());
    await user.dblClick(screen.getByText("Ana"));
    await user.clear(within(editor()).getByLabelText("Valor de nombre"));
    await user.keyboard("{Enter}");
    expect(db.updateRow).toHaveBeenLastCalledWith(clientes, { id: BIG_ID }, { nombre: "" });
  });

  it("booleano y enum se eligen de una lista", async () => {
    vi.mocked(db.updateRow).mockResolvedValue(ana);
    const { user } = await open();
    await user.dblClick(cell(0, 3));
    expect(within(editor()).queryByRole("button", { name: "NULL" })).not.toBeInTheDocument();
    await user.click(within(editor()).getByRole("combobox"));
    await user.click(screen.getByRole("option", { name: "false" }));
    await user.click(within(editor()).getByRole("button", { name: "Guardar" }));
    expect(db.updateRow).toHaveBeenLastCalledWith(clientes, { id: BIG_ID }, { activo: "false" });

    await waitFor(() => expect(screen.queryByRole("group")).not.toBeInTheDocument());
    await user.dblClick(cell(0, 4));
    await user.click(within(editor()).getByRole("combobox"));
    await user.click(screen.getByRole("option", { name: "baja" }));
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(db.updateRow).toHaveBeenLastCalledWith(clientes, { id: BIG_ID }, { estado: "baja" });
  });

  it("no guarda un JSON inválido", async () => {
    const { user } = await open();
    await user.dblClick(cell(0, 5));
    await user.type(within(editor()).getByLabelText("Valor de datos"), ",{Control>}{Enter}{/Control}");
    expect(within(editor()).getByRole("alert")).toHaveTextContent("El JSON no es válido");
    expect(db.updateRow).not.toHaveBeenCalled();
  });

  it("lo escrito sobrevive si la celda sale de pantalla", async () => {
    const height = vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(280);
    const rows = Array.from({ length: 200 }, (_, i) => [i, `fila ${i}`, ...ana.slice(2)]);
    vi.mocked(db.browse).mockResolvedValue(page(metadata, rows));
    const { user } = await open();
    await user.dblClick(screen.getByText("fila 1"));
    await user.keyboard("a medio escribir");
    await user.click(screen.getByText("fila 3"));
    const scrollTo = (scrollTop: number) =>
      fireEvent.scroll(screen.getByRole("grid"), { target: { scrollTop } });
    scrollTo(28 * 100);
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
    scrollTo(0);
    expect(within(editor()).getByLabelText("Valor de nombre")).toHaveValue("a medio escribir");
    height.mockRestore();
  });

  it("una columna calculada no se edita: muestra su valor", async () => {
    const { user } = await open();
    await user.dblClick(screen.getByText("5.00"));
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveTextContent("5.00");
  });

  it("en producción confirma; si se cancela no escribe ni pierde lo escrito", async () => {
    vi.mocked(db.updateRow).mockResolvedValue(ana);
    const { user } = await open({ environment: "production" });
    await user.dblClick(screen.getByText("Ana"));
    await user.keyboard("Anita{Enter}");
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("PRODUCCIÓN");
    expect(dialog).toHaveTextContent("Anita");
    await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
    expect(db.updateRow).not.toHaveBeenCalled();
    const input = screen.getByLabelText("Valor de nombre");
    expect(input).toHaveValue("Anita");
    await waitFor(() => expect(input).toHaveFocus());

    await user.keyboard("{Enter}");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Guardar" }));
    expect(db.updateRow).toHaveBeenCalledWith(clientes, { id: BIG_ID }, { nombre: "Anita" });
  });
});

describe("TableView: borrar", () => {
  const pressDelete = async (user: Awaited<ReturnType<typeof open>>["user"], row = 0) => {
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Borrar fila" })[row]).toBeDefined());
    await user.click(screen.getAllByRole("button", { name: "Borrar fila" })[row]);
  };

  it("pregunta mostrando la clave, y cancelar no borra", async () => {
    const { user } = await open();
    await pressDelete(user, 1);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("id = 2");
    await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
    expect(db.deleteRow).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Borrar fila" })[1]).toHaveFocus(),
    );
  });

  it("al aceptar borra por la clave y recarga", async () => {
    vi.mocked(db.deleteRow).mockResolvedValue(1);
    const { user } = await open();
    await pressDelete(user);
    vi.mocked(db.browse).mockResolvedValue(page(metadata, [luis]));
    await user.click(screen.getByRole("button", { name: "Borrar" }));
    expect(db.deleteRow).toHaveBeenCalledWith(clientes, { id: BIG_ID });
    await waitFor(() => expect(screen.queryByText("Ana")).not.toBeInTheDocument());
  });

  it("si era la última, el foco pasa a la fila que queda", async () => {
    vi.mocked(db.deleteRow).mockResolvedValue(1);
    const { user } = await open();
    await pressDelete(user, 1);
    vi.mocked(db.browse).mockResolvedValue(page(metadata, [ana]));
    await user.click(screen.getByRole("button", { name: "Borrar" }));
    await waitFor(() => expect(cell(1, 0)).toBeNull());
    await waitFor(() => expect(cell(0, 0)).toHaveFocus());
  });

  it("si falla muestra el error en el panel", async () => {
    vi.mocked(db.deleteRow).mockRejectedValue("viola la clave foránea de pedidos");
    const { user } = await open();
    await pressDelete(user);
    await user.click(screen.getByRole("button", { name: "Borrar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("viola la clave foránea de pedidos");
    await user.click(screen.getByRole("button", { name: "Descartar" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("al borrar la última fila de la última página retrocede una", async () => {
    vi.mocked(db.deleteRow).mockResolvedValue(1);
    let total = 51;
    vi.mocked(db.browse).mockImplementation(async ({ page: number }) =>
      page(metadata, number === 1 ? [ana] : total === 51 ? [luis] : [], { page: number, total }),
    );
    const { user } = await open();
    await user.click(screen.getByRole("button", { name: "Última página" }));
    expect(await screen.findByText("2.50")).toBeInTheDocument();
    total = 50;
    await pressDelete(user);
    await user.click(screen.getByRole("button", { name: "Borrar" }));
    expect(await screen.findByText("Ana")).toBeInTheDocument();
    expect(screen.getByText("Página 1 de 1")).toBeInTheDocument();
    expect(lastBrowse().page).toBe(1);
  });
});

describe("TableView: solo lectura", () => {
  const expectReadOnly = async (user: Awaited<ReturnType<typeof open>>["user"]) => {
    expect(screen.queryByRole("button", { name: "Insertar" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Borrar fila" })).not.toBeInTheDocument();
    await user.dblClick(screen.getByText("Ana"));
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveTextContent("Ana");
  };

  it("sin clave primaria", async () => {
    vi.mocked(db.tableMetadata).mockResolvedValue({
      ...metadata,
      columns: metadata.columns.map((c) => ({ ...c, is_primary_key: false })),
    });
    const { user } = await open();
    expect(await screen.findByText(/no tiene clave primaria/)).toBeInTheDocument();
    await expectReadOnly(user);
  });

  it("en una vista", async () => {
    const { user } = await open({ isView: true });
    expect(screen.getByText(/es una vista/)).toBeInTheDocument();
    await expectReadOnly(user);
  });

  it("si no se pudo leer la estructura, lo dice y no deja editar", async () => {
    vi.mocked(db.tableMetadata).mockRejectedValue("sin permiso");
    const { user } = await open();
    expect(await screen.findByRole("alert")).toHaveTextContent("sin permiso");
    await expectReadOnly(user);
  });
});

describe("TableView: refreshKey", () => {
  it("no pide dos veces al montar, y al cambiar relee datos y estructura sin perder el lugar", async () => {
    vi.mocked(db.browse).mockResolvedValue(page(metadata, [ana, luis], { total: 120 }));
    const { user, update } = await open({
      initialFilters: [{ column: "id", operator: ">", value: "0" }],
    });
    expect(db.browse).toHaveBeenCalledTimes(1);
    expect(db.tableMetadata).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("columnheader", { name: /saldo/ }));
    await user.click(screen.getByRole("button", { name: "Página siguiente" }));
    await screen.findByText("Página 2 de 3");
    const before = lastBrowse();
    screen.getByRole("grid").scrollTop = 500;

    vi.mocked(db.browse).mockClear();
    vi.mocked(db.browse).mockResolvedValue(
      page(metadata, [[BIG_ID, "Ana María", ...ana.slice(2)]], { total: 120 }),
    );
    update({
      refreshKey: 1,
      initialFilters: [{ column: "id", operator: ">", value: "0" }],
    });
    expect(await screen.findByText("Ana María")).toBeInTheDocument();
    expect(db.browse).toHaveBeenCalledTimes(1);
    expect(lastBrowse()).toEqual(before);
    expect(db.tableMetadata).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("grid").scrollTop).toBe(500);
  });

  it("conserva lo que se está escribiendo en una celda, aunque la fila cambie de lugar", async () => {
    vi.mocked(db.updateRow).mockResolvedValue(ana);
    const { user, update } = await open();
    await user.dblClick(screen.getByText("Ana"));
    await user.keyboard("a medio escribir");
    vi.mocked(db.browse).mockResolvedValue(
      page(metadata, [[7, "otra", null, true, null, null, null], ana, luis]),
    );
    update({ refreshKey: 1 });
    await screen.findByText("otra");
    const input = within(cell(1, 1)).getByLabelText("Valor de nombre");
    expect(input).toHaveValue("a medio escribir");
    await user.click(within(editor()).getByRole("button", { name: "Guardar" }));
    expect(db.updateRow).toHaveBeenCalledWith(
      clientes,
      { id: BIG_ID },
      { nombre: "a medio escribir" },
    );
  });

  it("conserva el diálogo de insertar, aunque aparezca una columna nueva", async () => {
    const { user, update } = await open();
    await user.click(screen.getByRole("button", { name: "Insertar" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/^nombre/), "Mate");
    vi.mocked(db.tableMetadata).mockResolvedValue({
      ...metadata,
      columns: [...metadata.columns, column("nueva", "text")],
    });
    update({ refreshKey: 1 });
    expect(await within(dialog).findByLabelText(/^nueva/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/^nombre/)).toHaveValue("Mate");
  });
});

describe("TableView: claves foráneas", () => {
  const pedidos: TableMetadata = {
    columns: [
      primaryKey(),
      column("pais", "text", { is_foreign_key: true }),
      column("ciudad", "int8", { is_foreign_key: true }),
    ],
    foreign_keys: [
      {
        name: "fk",
        columns: ["pais", "ciudad"],
        referenced_schema: "geo",
        referenced_table: "ciudades",
        referenced_columns: ["cod_pais", "cod"],
      },
    ],
  };

  it("lleva a la fila relacionada con la clave compuesta y el esquema real", async () => {
    vi.mocked(db.tableMetadata).mockResolvedValue(pedidos);
    vi.mocked(db.browse).mockResolvedValue(page(pedidos, [[1, "AR", BIG_ID], [2, "UY", null]]));
    const { user, onOpenTable } = await open();
    const links = await screen.findAllByRole("button", { name: "Ir a geo.ciudades" });
    // Las dos columnas de la primera fila; en la segunda falta una parte de la clave.
    expect(links).toHaveLength(2);
    await user.click(links[1]);
    expect(onOpenTable).toHaveBeenCalledWith({ schema: "geo", name: "ciudades" }, [
      { column: "cod_pais", operator: "=", value: "AR" },
      { column: "cod", operator: "=", value: BIG_ID },
    ]);

    await user.dblClick(screen.getByText("AR"));
    expect(editor()).toBeInTheDocument();
  });
});

describe("TableView: insertar", () => {
  const productos: TableMetadata = {
    columns: [
      column("id", "int8", {
        is_primary_key: true,
        is_nullable: false,
        default_value: "nextval('productos_id_seq'::regclass)",
      }),
      column("codigo", "int4", { is_nullable: false, is_identity: true, identity_always: true }),
      column("nombre", "text", { is_nullable: false }),
      column("nota", "text"),
      column("precio", "numeric", { is_nullable: false, default_value: "0" }),
      column("doble", "numeric", { is_generated: true }),
    ],
    foreign_keys: [],
  };

  const openInsert = async (props: Partial<TableViewProps> = {}) => {
    vi.mocked(db.tableMetadata).mockResolvedValue(productos);
    vi.mocked(db.browse).mockResolvedValue(page(productos, []));
    const view = await open(props);
    await view.user.click(await screen.findByRole("button", { name: "Insertar" }));
    return { ...view, dialog: screen.getByRole("dialog") };
  };
  const submit = (dialog: HTMLElement) => within(dialog).getByRole("button", { name: "Insertar" });

  it("en una tabla vacía manda solo lo que no queda por defecto", async () => {
    vi.mocked(db.insertRow).mockResolvedValue([1, 1, "Mate", null, "0", "0"]);
    const { user, dialog } = await openInsert();
    expect(screen.getByText("La tabla está vacía.")).toBeInTheDocument();
    expect(within(dialog).queryByLabelText(/^codigo/)).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText(/^doble/)).not.toBeInTheDocument();
    expect(within(dialog).getByText(/Se completan solas: codigo, doble/)).toBeInTheDocument();

    await user.type(within(dialog).getByLabelText(/^nombre/), "Mate");
    await user.click(submit(dialog));
    expect(db.insertRow).toHaveBeenCalledWith(clientes, { nombre: "Mate", nota: null });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(db.browse).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.getByRole("button", { name: "Insertar" })).toHaveFocus());
  });

  it("marca lo obligatorio sin completar y no escribe", async () => {
    const { user, dialog } = await openInsert();
    await user.click(submit(dialog));
    expect(within(dialog).getByText("Falta completar este campo.")).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/^nombre/)).toHaveFocus();
    expect(db.insertRow).not.toHaveBeenCalled();
  });

  it("distingue NULL, texto vacío y un numeric escrito", async () => {
    vi.mocked(db.insertRow).mockResolvedValue([1, 1, "", "", "1.10", "0"]);
    const { user, dialog } = await openInsert();
    const choose = async (name: string, option: string) => {
      await user.click(within(dialog).getByRole("combobox", { name: `Qué guardar en ${name}` }));
      await user.click(screen.getByRole("option", { name: option }));
    };
    await choose("nombre", "Valor");
    await choose("nota", "Valor");
    await user.type(within(dialog).getByLabelText(/^precio/), "1.10");
    await user.click(submit(dialog));
    expect(db.insertRow).toHaveBeenCalledWith(clientes, { nombre: "", nota: "", precio: "1.10" });
  });

  it("si falla muestra el error y conserva lo escrito", async () => {
    vi.mocked(db.insertRow).mockRejectedValue("clave duplicada");
    const { user, dialog } = await openInsert();
    await user.type(within(dialog).getByLabelText(/^nombre/), "Mate");
    await user.click(submit(dialog));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("clave duplicada");
    expect(within(dialog).getByLabelText(/^nombre/)).toHaveValue("Mate");
  });

  it("en producción confirma antes de insertar", async () => {
    vi.mocked(db.insertRow).mockResolvedValue([1, 1, "Mate", null, "0", "0"]);
    const { user, dialog } = await openInsert({ environment: "production" });
    await user.type(within(dialog).getByLabelText(/^nombre/), "Mate");
    await user.click(submit(dialog));
    const confirm = await screen.findByRole("dialog", { name: "Insertar 1 fila en clientes" });
    expect(confirm).toHaveTextContent("PRODUCCIÓN");
    expect(db.insertRow).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole("button", { name: "Insertar" }));
    await waitFor(() => expect(db.insertRow).toHaveBeenCalled());
  });
});

describe("TableView: vectores", () => {
  const embedding = column("embedding", "vector", { data_type: "vector(3)" });
  const documentos: TableMetadata = {
    columns: [primaryKey(), column("titulo", "text"), embedding],
    foreign_keys: [],
  };
  const rows = [[1, "uno", "[1,2,3]"]];
  const openDocuments = async (total = 20_000, props: Partial<TableViewProps> = {}) => {
    vi.mocked(db.tableMetadata).mockResolvedValue(documentos);
    vi.mocked(db.browse).mockResolvedValue(page(documentos, rows, { total }));
    return open(props);
  };

  it("un botón lleva al análisis, y sin vectores no está", async () => {
    const onOpenVectors = vi.fn();
    const { user, unmount } = await openDocuments(1, { onOpenVectors });
    await user.click(await screen.findByRole("button", { name: "Vectores" }));
    expect(onOpenVectors).toHaveBeenCalledWith(clientes, "embedding");
    unmount();

    vi.mocked(db.tableMetadata).mockResolvedValue(metadata);
    vi.mocked(db.browse).mockResolvedValue(page(metadata, [ana]));
    await open();
    expect(await screen.findByRole("button", { name: "Insertar" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Vectores" })).not.toBeInTheDocument();
  });

  it("con varias columnas deja elegir cuál", async () => {
    const onOpenVectors = vi.fn();
    vi.mocked(db.tableMetadata).mockResolvedValue({
      ...documentos,
      columns: [...documentos.columns, column("resumen", "halfvec")],
    });
    const { user } = await open({ onOpenVectors });
    await user.click(await screen.findByRole("button", { name: "Vectores" }));
    await user.click(await screen.findByRole("menuitem", { name: "resumen" }));
    expect(onOpenVectors).toHaveBeenCalledWith(clientes, "resumen");
  });

  it("no pide «Todas» aunque sea lo guardado, lo dice, y en otra tabla vuelve a valer", async () => {
    localStorage.setItem("table:pageSize", "10000");
    const structure = deferred<TableMetadata>();
    vi.mocked(db.browse).mockResolvedValue(page(documentos, rows, { total: 20_000, size: 1000 }));
    vi.mocked(db.tableMetadata).mockReturnValue(structure.promise);
    const { user, unmount } = renderApp(
      <TableView
        table={clientes}
        isView={false}
        initialFilters={[]}
        environment="development"
        active
        refreshKey={0}
        onOpenTable={vi.fn()}
        onOpenVectors={vi.fn()}
      />,
    );
    // Hasta saber si hay vectores no se piden diez mil filas.
    await act(async () => {});
    expect(db.browse).not.toHaveBeenCalled();
    await act(async () => structure.resolve(documentos));
    expect(vi.mocked(db.browse).mock.calls.map(([request]) => request.page_size)).toEqual([1000]);
    expect(
      await screen.findByText("Con vectores se ven hasta 1.000 filas por página."),
    ).toBeInTheDocument();
    expect(screen.getByText("Página 1 de 20")).toBeInTheDocument();

    await user.click(screen.getByRole("combobox", { name: "Filas por página" }));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "50",
      "100",
      "250",
      "1.000",
    ]);
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Página siguiente" }));
    expect(lastBrowse()).toMatchObject({ page: 2, page_size: 1000 });
    expect(localStorage.getItem("table:pageSize")).toBe("10000");
    unmount();

    vi.mocked(db.tableMetadata).mockResolvedValue(metadata);
    await open();
    expect(lastBrowse().page_size).toBe(10_000);
  });

  it("si no se pudo leer la estructura, tampoco pide «Todas»", async () => {
    localStorage.setItem("table:pageSize", "10000");
    vi.mocked(db.browse).mockResolvedValue(page(metadata, [ana], { total: 20_000 }));
    vi.mocked(db.tableMetadata).mockRejectedValue("sin permiso");
    await open();
    expect(lastBrowse().page_size).toBe(1000);
    expect(screen.getByText(/Sin leer la estructura se ven hasta 1\.000/)).toBeInTheDocument();
  });

  it("con pocas filas no habla del límite", async () => {
    await openDocuments(800);
    await screen.findByRole("button", { name: "Vectores" });
    expect(screen.queryByText(/se ven hasta/)).not.toBeInTheDocument();
  });

  it("al editar avisa antes de guardar si las dimensiones no coinciden", async () => {
    vi.mocked(db.updateRow).mockResolvedValue([1, "uno", "[4,5,6]"]);
    const { user } = await openDocuments();
    await screen.findByRole("button", { name: "Borrar fila" });
    await user.dblClick(cell(0, 2));
    const input = within(editor()).getByLabelText("Valor de embedding");
    expect(input).toHaveValue("[1,2,3]");
    fireEvent.change(input, { target: { value: "[4,5]" } });
    await user.click(within(editor()).getByRole("button", { name: "Guardar" }));
    expect(within(editor()).getByRole("alert")).toHaveTextContent(
      "Este vector tiene 2 dimensiones y la columna guarda vectores de 3.",
    );
    expect(db.updateRow).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "[4,5,6]" } });
    await user.click(within(editor()).getByRole("button", { name: "Guardar" }));
    expect(db.updateRow).toHaveBeenCalledWith(clientes, { id: 1 }, { embedding: "[4,5,6]" });
    await waitFor(() => expect(cell(0, 2)).toHaveTextContent("3 d · [4, 5, 6]"));
  });

  it("al insertar marca el campo que no es un vector", async () => {
    const { user } = await openDocuments();
    await user.click(await screen.findByRole("button", { name: "Insertar" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/^id/), "2");
    fireEvent.change(within(dialog).getByLabelText(/^embedding/), { target: { value: "1,2,3" } });
    await user.click(within(dialog).getByRole("button", { name: "Insertar" }));
    expect(within(dialog).getByText(/No es un vector/)).toBeInTheDocument();
    expect(db.insertRow).not.toHaveBeenCalled();
  });
});

describe("TableView: lo que no se puede perder", () => {
  const before: TableMetadata = {
    columns: [primaryKey("tenant"), primaryKey("id"), column("nombre", "text")],
    foreign_keys: [],
  };

  it("si la clave cambió y los datos son viejos, no escribe con una clave incompleta", async () => {
    vi.mocked(db.tableMetadata).mockResolvedValue(before);
    vi.mocked(db.browse).mockResolvedValue(page(before, [[1, 10, "Ana"]]));
    const { user, update } = await open();
    expect(await screen.findByRole("button", { name: "Borrar fila" })).toBeInTheDocument();

    // La estructura nueva llega enseguida; las filas, que cuentan toda la tabla, tardan.
    vi.mocked(db.tableMetadata).mockResolvedValue({
      ...before,
      columns: [primaryKey("tenant"), primaryKey("item_id"), column("nombre", "text")],
    });
    vi.mocked(db.browse).mockReturnValue(new Promise(() => {}));
    update({ refreshKey: 1 });

    expect(await screen.findByText(/cambió la clave primaria/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Borrar fila" })).not.toBeInTheDocument();
    await user.dblClick(cell(0, 2));
    expect(screen.queryByRole("group", { name: /^Editar/ })).not.toBeInTheDocument();
  });

  it("doble clic en otra celda no descarta lo que se estaba escribiendo", async () => {
    const { user } = await open();
    await screen.findAllByRole("button", { name: "Borrar fila" });
    await user.dblClick(cell(0, 1));
    await user.clear(within(editor()).getByRole("textbox"));
    await user.type(within(editor()).getByRole("textbox"), "texto largo");
    await user.dblClick(cell(1, 1));
    expect(within(editor()).getByRole("textbox")).toHaveValue("texto largo");
    expect(within(editor()).getByRole("alert")).toHaveTextContent("Guardá o cancelá");
  });

  it("si el guardado falla con la fila fuera de la vista, el error se ve igual", async () => {
    vi.mocked(db.browse).mockImplementation(async (request) =>
      request.page === 1
        ? page(metadata, [ana], { total: 60 })
        : page(metadata, [luis], { page: 2, total: 60 }),
    );
    const saving = deferred<CellValue[] | null>();
    vi.mocked(db.updateRow).mockReturnValue(saving.promise);
    const { user } = await open();
    await screen.findByRole("button", { name: "Borrar fila" });
    await user.dblClick(cell(0, 1));
    await user.type(within(editor()).getByRole("textbox"), "nuevo{Enter}");
    await user.click(screen.getByRole("button", { name: "Página siguiente" }));
    await waitFor(() => expect(cell(0, 2)).toHaveTextContent("2.50"));
    await act(async () => saving.reject("viola una restricción"));

    expect(screen.getByRole("alert")).toHaveTextContent("viola una restricción");
    expect(screen.getByRole("alert")).toHaveTextContent(`id = ${BIG_ID}`);
    await user.click(screen.getByRole("button", { name: "Descartar el cambio" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("un clic afuera no cierra el diálogo de insertar", async () => {
    const { user } = await open();
    await screen.findAllByRole("button", { name: "Borrar fila" });
    await user.click(screen.getByRole("button", { name: "Insertar" }));
    await screen.findByRole("dialog");
    fireEvent.pointerDown(document.body);
    fireEvent.click(document.body);
    await act(async () => {});
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
