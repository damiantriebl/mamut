import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "@/test/render";
import type { CellValue } from "@/types/database";
import { DataGrid } from "./DataGrid";

const manyRows = (count: number): CellValue[][] =>
  Array.from({ length: count }, (_, i) => [i, `nombre ${i}`]);

const cell = (row: number, column: number) =>
  document.querySelector<HTMLElement>(`[data-row="${row}"][data-column="${column}"]`)!;

const dataRows = () => screen.getAllByRole("row").slice(1);

describe("DataGrid: ventana de filas", () => {
  let height = 280;
  let notifyResize = () => {};

  beforeEach(() => {
    height = 280;
    vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(() => height);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          notifyResize = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("con 10.000 filas dibuja solo las que se ven", () => {
    renderApp(<DataGrid columns={["id", "nombre"]} columnTypes={["int4", "text"]} rows={manyRows(10_000)} />);
    expect(screen.getByRole("grid")).toHaveAttribute("aria-rowcount", "10001");
    expect(dataRows().length).toBeLessThan(40);
    expect(screen.getByText("nombre 0")).toBeInTheDocument();

    fireEvent.scroll(screen.getByRole("grid"), { target: { scrollTop: 28 * 5000 } });
    expect(screen.getByText("nombre 5000")).toBeInTheDocument();
    expect(screen.queryByText("nombre 100")).not.toBeInTheDocument();
    expect(dataRows().length).toBeLessThan(40);
  });

  it("no queda en blanco si llegan menos filas que las que había", () => {
    const props = { columns: ["id", "nombre"], columnTypes: [] };
    const { rerender } = renderApp(<DataGrid {...props} rows={manyRows(10_000)} />);
    fireEvent.scroll(screen.getByRole("grid"), { target: { scrollTop: 28 * 9000 } });
    rerender(<DataGrid {...props} rows={manyRows(20)} />);
    expect(screen.getByText("nombre 19")).toBeInTheDocument();
  });

  it("al ocultarse y volver a mostrarse conserva el scroll", () => {
    renderApp(<DataGrid columns={["id", "nombre"]} columnTypes={[]} rows={manyRows(10_000)} />);
    const grid = screen.getByRole("grid");
    fireEvent.scroll(grid, { target: { scrollTop: 28 * 5000 } });

    height = 0;
    act(() => notifyResize());
    fireEvent.scroll(grid, { target: { scrollTop: 0 } });
    expect(screen.getByText("nombre 5000")).toBeInTheDocument();

    height = 280;
    act(() => notifyResize());
    expect(grid.scrollTop).toBe(28 * 5000);
    expect(screen.getByText("nombre 5000")).toBeInTheDocument();
  });

  it("la celda con foco sigue en pantalla aunque se la deje atrás", async () => {
    const { user } = renderApp(
      <DataGrid columns={["id", "nombre"]} columnTypes={[]} rows={manyRows(10_000)} />,
    );
    await user.click(screen.getByText("nombre 2"));
    fireEvent.scroll(screen.getByRole("grid"), { target: { scrollTop: 28 * 5000 } });
    expect(cell(2, 1)).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(cell(3, 1)).toHaveFocus();
  });

  it("cada fila conserva su franja al hacer scroll, aunque quede una con foco atrás", async () => {
    const { user } = renderApp(
      <DataGrid columns={["id", "nombre"]} columnTypes={[]} rows={manyRows(10_000)} />,
    );
    const row = (index: number) => cell(index, 0).closest("[role=row]");
    expect(row(0)).not.toHaveClass("bg-row-stripe");
    expect(row(1)).toHaveClass("bg-row-stripe");

    await user.click(screen.getByText("nombre 2"));
    fireEvent.scroll(screen.getByRole("grid"), { target: { scrollTop: 28 * 5000 } });
    expect(row(2)).not.toHaveClass("bg-row-stripe");
    expect(row(5000)).not.toHaveClass("bg-row-stripe");
    expect(row(5001)).toHaveClass("bg-row-stripe");
  });
});

describe("DataGrid: contenido", () => {
  it("acepta columnas repetidas", () => {
    renderApp(<DataGrid columns={["id", "id"]} columnTypes={["int4", "int4"]} rows={[[1, 2]]} />);
    expect(screen.getAllByRole("columnheader")).toHaveLength(2);
    expect(cell(0, 0)).toHaveTextContent("1");
    expect(cell(0, 1)).toHaveTextContent("2");
  });

  it("sin filas muestra el encabezado y el mensaje", () => {
    renderApp(<DataGrid columns={["id"]} columnTypes={["int4"]} rows={[]} emptyMessage="Nada por acá" />);
    expect(screen.getByRole("columnheader")).toHaveTextContent("id");
    expect(screen.getByRole("columnheader")).toHaveTextContent("int4");
    expect(screen.getByText("Nada por acá")).toBeInTheDocument();
  });

  it("distingue NULL, texto vacío y el texto «NULL»", () => {
    renderApp(<DataGrid columns={["a", "b", "c"]} columnTypes={[]} rows={[[null, "", "NULL"]]} />);
    expect(within(cell(0, 0)).getByText("NULL")).toHaveClass("italic");
    expect(cell(0, 1)).toHaveTextContent(/^$/);
    expect(within(cell(0, 2)).getByText("NULL")).not.toHaveClass("italic");
  });

  it("muestra numeric e int8 sin tocarlos y alineados a la derecha", () => {
    renderApp(
      <DataGrid
        columns={["precio", "grande"]}
        columnTypes={["numeric", "int8"]}
        rows={[["1.10", "9223372036854775807"]]}
      />,
    );
    expect(screen.getByText("1.10")).toHaveClass("text-right");
    expect(screen.getByText("9223372036854775807")).toHaveClass("text-right");
  });

  it("deja reemplazar el contenido de una celda y agrega las acciones de cada fila", () => {
    renderApp(
      <DataGrid
        columns={["a", "b"]}
        columnTypes={[]}
        rows={[["uno", "dos"]]}
        renderCell={({ column, value }) => (column === 1 ? <b>[{value}]</b> : undefined)}
        renderColumnHint={(column) => column === "a" && <span>clave</span>}
        rowActions={(row) => <button>borrar {row}</button>}
      />,
    );
    expect(screen.getByText("uno")).toBeInTheDocument();
    expect(screen.getByText("[dos]")).toBeInTheDocument();
    expect(screen.getByText("clave")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "borrar 0" })).toBeInTheDocument();
  });
});

describe("DataGrid: orden y ancho", () => {
  it("ordena al hacer clic o con Enter y lo indica en el encabezado", async () => {
    const onSort = vi.fn();
    const { user } = renderApp(
      <DataGrid
        columns={["id", "nombre"]}
        columnTypes={[]}
        rows={manyRows(2)}
        sort={{ column: "nombre", descending: true }}
        onSort={onSort}
      />,
    );
    const [id, nombre] = screen.getAllByRole("columnheader");
    expect(id).toHaveAttribute("aria-sort", "none");
    expect(nombre).toHaveAttribute("aria-sort", "descending");
    await user.click(id);
    expect(onSort).toHaveBeenLastCalledWith("id");
    await user.keyboard("{ArrowRight}{Enter}");
    expect(onSort).toHaveBeenLastCalledWith("nombre");
  });

  it("cambia el ancho arrastrando, sin ordenar", () => {
    Element.prototype.setPointerCapture = () => {};
    const onSort = vi.fn();
    renderApp(<DataGrid columns={["id"]} columnTypes={["int4"]} rows={[[1]]} onSort={onSort} />);
    const widths = () => screen.getByRole("grid").style.getPropertyValue("--grid-columns");
    const before = parseInt(widths());
    const handle = document.querySelector("[data-resize]")!;
    fireEvent.pointerDown(handle, { clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 150, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientX: 150, pointerId: 1 });
    fireEvent.click(handle);
    fireEvent.pointerMove(handle, { clientX: 300, pointerId: 1 });
    expect(parseInt(widths())).toBe(before + 50);
    expect(onSort).not.toHaveBeenCalled();
  });
});

describe("DataGrid: teclado y copia", () => {
  it("se mueve con las flechas y copia la celda con Ctrl+C", async () => {
    const { user } = renderApp(
      <DataGrid columns={["id", "nombre"]} columnTypes={[]} rows={manyRows(3)} />,
    );
    await user.click(cell(0, 0));
    await user.keyboard("{ArrowRight}{ArrowDown}{ArrowDown}{ArrowDown}{Control>}c{/Control}");
    expect(cell(2, 1)).toHaveFocus();
    expect(await navigator.clipboard.readText()).toBe("nombre 2");
  });

  it("muestra el valor completo con doble clic y lo copia exacto", async () => {
    const json = '{"precio": 1.10, "id": 9223372036854775807}';
    const { user } = renderApp(<DataGrid columns={["datos"]} columnTypes={["jsonb"]} rows={[[json]]} />);
    await user.dblClick(cell(0, 0));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent('"id": 9223372036854775807');
    await user.click(within(dialog).getByRole("button", { name: "Copiar" }));
    expect(await navigator.clipboard.readText()).toBe(json);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(cell(0, 0)).toHaveFocus());
  });

  it("avisa si no se pudo copiar", async () => {
    const { user } = renderApp(<DataGrid columns={["id"]} columnTypes={[]} rows={[[1]]} />);
    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValue(new Error("sin permiso"));
    await user.click(cell(0, 0));
    await user.keyboard("{Control>}c{/Control}");
    expect(await screen.findByText(/sin permiso/)).toBeInTheDocument();
    write.mockRestore();
  });

  it("las teclas de lo que hay adentro de una celda no mueven la grilla", async () => {
    const { user } = renderApp(
      <DataGrid
        columns={["a", "b"]}
        columnTypes={[]}
        rows={[["x", "y"]]}
        renderCell={({ column }) => (column === 0 ? <input aria-label="editor" /> : undefined)}
      />,
    );
    await user.click(screen.getByLabelText("editor"));
    await user.keyboard("hola{ArrowRight}{Enter}");
    expect(screen.getByLabelText("editor")).toHaveFocus();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("DataGrid: vectores", () => {
  const embedding = `[0.012345,-0.0341,0.002${",0.5".repeat(1533)}]`;
  const grid = (type: string, value: string) => (
    <DataGrid columns={["id", "v"]} columnTypes={["int4", type]} rows={[[1, value]]} />
  );

  it("la celda los resume en un ancho razonable, y copiar da el valor exacto", async () => {
    const { user } = renderApp(grid("vector", embedding));
    expect(cell(0, 1)).toHaveTextContent(/^1536 d · \[0,012, -0,034, 0,002, …\]$/);
    const widths = screen.getByRole("grid").style.getPropertyValue("--grid-columns");
    expect(parseInt(widths.split(" ")[1])).toBeLessThan(300);
    await user.click(cell(0, 1));
    await user.keyboard("{Control>}c{/Control}");
    expect(await navigator.clipboard.readText()).toBe(embedding);
  });

  it("de un sparsevec muestra cuántos componentes tiene", () => {
    renderApp(grid("sparsevec", "{1:0.5,3:2}/1000"));
    expect(cell(0, 1)).toHaveTextContent("2 de 1000 d · {1:0,5, 3:2}");
  });

  const facts = (dialog: HTMLElement) =>
    Object.fromEntries(
      within(dialog)
        .getAllByRole("term")
        .map((term) => [term.textContent, term.nextElementSibling?.textContent]),
    );

  it("el detalle explica el vector, lo dibuja y deja copiarlo entero", async () => {
    const { user } = renderApp(grid("vector", "[0.6,-0.8,0]"));
    await user.dblClick(cell(0, 1));
    const dialog = screen.getByRole("dialog");
    expect(facts(dialog)).toEqual({
      Dimensiones: "3",
      Norma: "1",
      Mínimo: "-0,8",
      Máximo: "0,6",
      Media: "-0,06667",
      Ceros: "1",
    });
    expect(dialog).toHaveTextContent("Está normalizado");
    expect(dialog).toHaveTextContent("Una barra por componente");
    expect(
      within(dialog).getByRole("img", { name: "Componentes del vector, entre -0,8 y 0,6" }),
    ).toBeInTheDocument();
    expect(dialog).toHaveTextContent("[0.6,-0.8,0]");
    await user.click(within(dialog).getByRole("button", { name: "Copiar" }));
    expect(await navigator.clipboard.readText()).toBe("[0.6,-0.8,0]");
  });

  it("si no entran todas las barras, dice que se agrupan y cada una dice qué junta", async () => {
    const { user } = renderApp(grid("vector", embedding));
    await user.dblClick(cell(0, 1));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Cada barra junta 6 componentes seguidos");
    expect(dialog).toHaveTextContent("No está normalizado");

    const chart = within(dialog).getByRole("img");
    vi.spyOn(chart, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 0, 256, 96));
    // jsdom no conoce los eventos de puntero con coordenadas.
    fireEvent(chart, new MouseEvent("pointermove", { bubbles: true, clientX: 100 }));
    expect(dialog).toHaveTextContent("Componentes 1 a 6: de -0,0341 a 0,5");
    fireEvent.pointerLeave(chart);
    expect(dialog).toHaveTextContent("Cada barra junta 6 componentes seguidos");
  });

  it("de un vector en cero dice qué significa, sin un dibujo vacío", async () => {
    const { user } = renderApp(grid("halfvec", "[0,0,0]"));
    await user.dblClick(cell(0, 1));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Está todo en cero");
    expect(within(dialog).queryByRole("img")).not.toBeInTheDocument();
  });

  it("un NULL o un tipo que solo se llama igual se ven como siempre", async () => {
    const { user } = renderApp(
      <DataGrid columns={["a", "b"]} columnTypes={["vector", "vector"]} rows={[[null, "(1,2)"]]} />,
    );
    expect(cell(0, 1)).toHaveTextContent("(1,2)");
    await user.dblClick(cell(0, 0));
    expect(screen.getByRole("dialog")).toHaveTextContent("NULL");
    await user.keyboard("{Escape}");
    await user.dblClick(cell(0, 1));
    expect(screen.getByRole("dialog")).toHaveTextContent("(1,2)");
    expect(screen.queryByRole("term")).not.toBeInTheDocument();
  });
});
