import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/services/database";
import { renderApp } from "@/test/render";
import type { ColumnInfo, TableMetadata } from "@/types/database";
import type { VectorIndex, VectorSearch } from "@/types/vectors";
import { SearchView, type SearchViewProps } from "./SearchView";
import { found, vectorColumn, vectorIndex } from "./testData";

vi.mock("@/services/database");

const info = (name: string, udt_name: string, is_primary_key = false): ColumnInfo => ({
  name,
  data_type: udt_name,
  udt_name,
  is_nullable: !is_primary_key,
  default_value: null,
  is_identity: false,
  identity_always: false,
  is_generated: false,
  is_primary_key,
  is_foreign_key: false,
  enum_values: null,
});
const metadata: TableMetadata = {
  columns: [info("id", "int4", true), info("titulo", "text"), info("embedding", "vector")],
  foreign_keys: [],
};
const withoutKey: TableMetadata = { columns: metadata.columns.slice(1), foreign_keys: [] };

const mockIndexes = (indexes: VectorIndex[]) =>
  vi
    .mocked(db.vectorIndexes)
    .mockResolvedValue({ indexes, options: [], note: null, dimensions: 384, suggested_lists: 1 });
const lastRequest = () => vi.mocked(db.searchVectors).mock.lastCall![0];
const lastRunId = () => vi.mocked(db.searchVectors).mock.lastCall![1];
const cancelled = () => vi.mocked(db.cancel).mock.calls.map(([runId]) => runId);
const searchButton = () => screen.getByRole("button", { name: "Buscar" });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function open(props: Partial<SearchViewProps> = {}) {
  const all: SearchViewProps = {
    column: vectorColumn,
    refreshKey: 0,
    start: null,
    onOpenRow: vi.fn(),
    onOpenQuery: vi.fn(),
    ...props,
  };
  const view = renderApp(<SearchView {...all} />);
  return {
    ...view,
    onOpenRow: all.onOpenRow,
    onOpenQuery: all.onOpenQuery,
    update: (next: Partial<SearchViewProps>) =>
      view.rerender(<SearchView {...all} {...next} />),
  };
}

/** Busca desde la fila 7 y espera los resultados. */
async function searchSeven(props: Partial<SearchViewProps> = {}) {
  const view = open(props);
  await view.user.type(await screen.findByLabelText("id"), "7");
  await waitFor(() => expect(searchButton()).toBeEnabled());
  await view.user.click(searchButton());
  await screen.findByText("título 1");
  return view;
}

beforeEach(() => {
  vi.mocked(db.tableMetadata).mockReset().mockResolvedValue(metadata);
  mockIndexes([vectorIndex()]);
  vi.mocked(db.cancel).mockReset().mockResolvedValue();
  vi.mocked(db.searchVectors)
    .mockReset()
    .mockResolvedValue(found([[1, 0.1], [2, 0.2]], { index: "por_coseno", missing: [] }));
});

describe("SearchView: punto de partida", () => {
  it("sin buscar explica cómo empezar, y busca desde la clave escrita", async () => {
    const { user } = open();
    expect(screen.getByText(/Escribí la clave de una fila/)).toBeInTheDocument();
    expect(searchButton()).toBeDisabled();
    await user.type(await screen.findByLabelText("id"), "7{Enter}");
    expect(await screen.findByText("título 2")).toBeInTheDocument();
    expect(lastRequest()).toEqual({
      target: { table: vectorColumn.table, column: "embedding" },
      source: { kind: "row", key: { id: "7" } },
      metric: "cosine",
      limit: 10,
      filters: [],
      compare: true,
    });
    expect(screen.getByText("id 7")).toBeInTheDocument();
  });

  it("pide todas las columnas de la clave", async () => {
    vi.mocked(db.tableMetadata).mockResolvedValue({
      columns: [info("pedido", "int4", true), info("línea", "int4", true)],
      foreign_keys: [],
    });
    const { user } = open();
    await user.type(await screen.findByLabelText("pedido"), "7");
    expect(searchButton()).toBeDisabled();
    await user.type(screen.getByLabelText("línea"), "2");
    await user.click(searchButton());
    expect(lastRequest().source).toEqual({ kind: "row", key: { pedido: "7", línea: "2" } });
  });

  it("la fila del mapa se busca sola, con la distancia del primer índice que sirve", async () => {
    const indexes = deferred<Awaited<ReturnType<typeof db.vectorIndexes>>>();
    vi.mocked(db.vectorIndexes).mockReturnValueOnce(indexes.promise);
    const { update } = open({ start: { key: { id: 7 }, label: "siete" } });
    expect(screen.getByText("Buscando…")).toBeInTheDocument();
    expect(db.searchVectors).not.toHaveBeenCalled();
    await act(async () =>
      indexes.resolve({
        indexes: [
          vectorIndex({ metric: "l1", valid: false }),
          vectorIndex({ metric: "hamming", stored_as: "bit" }),
          vectorIndex({ metric: "l2" }),
        ],
        options: [],
        note: null,
        dimensions: 384,
        suggested_lists: 1,
      }),
    );
    expect(await screen.findByText("título 1")).toBeInTheDocument();
    expect(lastRequest()).toMatchObject({ source: { key: { id: 7 } }, metric: "l2" });
    expect(screen.getByLabelText("id")).toHaveValue("7");
    expect(screen.getByText(/siete/)).toBeInTheDocument();
    expect(db.searchVectors).toHaveBeenCalledTimes(1);

    update({ start: { key: { id: 8 }, label: null } });
    await waitFor(() => expect(lastRequest().source).toEqual({ kind: "row", key: { id: 8 } }));
  });

  it("avisa antes de enviar un vector que no sirve", async () => {
    const { user } = open();
    await user.click(await screen.findByRole("button", { name: "Un vector" }));
    const field = screen.getByLabelText("Vector");
    fireEvent.change(field, { target: { value: "[1, 2]" } });
    expect(field).toHaveAccessibleDescription(/tiene 2 dimensiones y la columna guarda vectores de 3/);
    expect(field).toBeInvalid();
    expect(searchButton()).toBeDisabled();
    fireEvent.change(field, { target: { value: "1,\n2, 3e-1" } });
    expect(field).toHaveAccessibleDescription("3 dimensiones");
    await waitFor(() => expect(searchButton()).toBeEnabled());
    await user.click(searchButton());
    expect(lastRequest().source).toEqual({ kind: "vector", text: "[1,2,3e-1]" });
    expect(await screen.findByText("el vector pegado")).toBeInTheDocument();
  });

  it("en una vista solo se pega un vector, y las filas no tienen acciones", async () => {
    vi.mocked(db.searchVectors).mockResolvedValue({ ...found([[1, 0.1]]), keys: [] });
    const { user } = open({ column: { ...vectorColumn, relation: "view", indexed: false } });
    expect(screen.getByText(/Esto es una vista/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Una fila" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Vector"), { target: { value: "1,2,3" } });
    await waitFor(() => expect(searchButton()).toBeEnabled());
    await user.click(searchButton());
    expect(await screen.findByText("título 1")).toBeInTheDocument();
    expect(lastRequest().compare).toBe(false);
    expect(screen.queryByRole("button", { name: "Buscar desde esta" })).not.toBeInTheDocument();
  });

  it("sin clave primaria se parte de la fila del mapa y no se ofrece abrirla", async () => {
    vi.mocked(db.tableMetadata).mockResolvedValue(withoutKey);
    const key = { tableoid: 1, ctid: "(0,3)" };
    vi.mocked(db.searchVectors).mockResolvedValue({ ...found([[1, 0.1]]), keys: [key] });
    const { user, update } = open();
    expect(await screen.findByText(/no tiene clave primaria/)).toBeInTheDocument();
    expect(screen.getByLabelText("Vector")).toBeInTheDocument();

    update({ start: { key: { tableoid: 1, ctid: "(0,1)" }, label: null } });
    expect(await screen.findByText("título 1")).toBeInTheDocument();
    expect(lastRequest().source).toEqual({ kind: "row", key: { tableoid: 1, ctid: "(0,1)" } });
    expect(screen.queryByRole("button", { name: "Abrir fila" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Buscar desde esta" }));
    await waitFor(() => expect(lastRequest().source).toEqual({ kind: "row", key }));
  });
});

describe("SearchView: opciones", () => {
  it("cambiar una vuelve a buscar lo mismo, sin sumarse al recorrido", async () => {
    const { user } = await searchSeven();
    await user.click(screen.getByRole("combobox", { name: "Distancia" }));
    await user.click(screen.getByRole("option", { name: "Producto interno" }));
    expect(lastRequest()).toMatchObject({ metric: "inner_product", source: { key: { id: "7" } } });
    expect(screen.getByText(/Es negativa: cuanto menor, más parecido/)).toBeInTheDocument();
    await user.click(screen.getByRole("combobox", { name: "Cantidad" }));
    await user.click(screen.getByRole("option", { name: "50" }));
    expect(lastRequest()).toMatchObject({ metric: "inner_product", limit: 50, compare: true });
    await user.click(screen.getByRole("checkbox", { name: /Comparar/ }));
    expect(lastRequest()).toMatchObject({ limit: 50, compare: false });
    expect(screen.queryByRole("button", { name: /Volver/ })).not.toBeInTheDocument();
  });

  it("filtra por las columnas que no son vectores", async () => {
    const { user } = await searchSeven();
    await user.click(screen.getByRole("button", { name: "Filtrar" }));
    await user.click(screen.getByRole("combobox", { name: "Columna" }));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "id",
      "titulo",
    ]);
    await user.click(screen.getByRole("option", { name: "titulo" }));
    await user.type(screen.getByRole("textbox", { name: "Valor" }), "x{Enter}");
    expect(lastRequest().filters).toEqual([{ column: "titulo", operator: "=", value: "x" }]);
  });

  it("si no se pueden leer los índices, lo dice y busca con coseno", async () => {
    vi.mocked(db.vectorIndexes).mockRejectedValue("sin permiso");
    await searchSeven();
    expect(screen.getByText("sin permiso")).toBeInTheDocument();
    expect(lastRequest().metric).toBe("cosine");
  });
});

describe("SearchView: resultados", () => {
  it("muestra la distancia, el resumen y las que se salteó el índice en su lugar", async () => {
    vi.mocked(db.searchVectors).mockResolvedValue(
      found([[1, 0.1], [2, 0.3], [3, null]], { index: "por_coseno", missing: [[9, 0.2]] }),
    );
    await searchSeven();
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("0,1"),
      expect.stringMatching(/faltó.*0,2.*título 9/),
      expect.stringContaining("0,3"),
      expect.stringContaining("sin distancia"),
    ]);
    expect(screen.getByText(/El índice encontró 2 de las 3 más cercanas/)).toBeInTheDocument();
  });

  it("abre la fila y el SQL", async () => {
    const { user, onOpenRow, onOpenQuery } = await searchSeven();
    await user.click(screen.getAllByRole("button", { name: "Abrir fila" })[1]);
    expect(onOpenRow).toHaveBeenCalledWith({ id: 2 });
    await user.click(screen.getByRole("button", { name: "Ver SQL" }));
    expect(onOpenQuery).toHaveBeenCalledWith("SELECT 1", "Parecidas a id 7");
  });

  it("salta de fila en fila y vuelve sin buscar de nuevo", async () => {
    const { user } = await searchSeven();
    vi.mocked(db.searchVectors).mockResolvedValue(found([[5, 0.4]]));
    await user.click(screen.getAllByRole("button", { name: "Buscar desde esta" })[1]);
    expect(await screen.findByText("título 5")).toBeInTheDocument();
    expect(lastRequest().source).toEqual({ kind: "row", key: { id: 2 } });
    expect(screen.getByLabelText("id")).toHaveValue("2");

    await user.click(screen.getByRole("combobox", { name: "Distancia" }));
    await user.click(screen.getByRole("option", { name: "Euclidiana (L2)" }));
    await waitFor(() => expect(screen.queryByText("Buscando…")).not.toBeInTheDocument());
    const searches = vi.mocked(db.searchVectors).mock.calls.length;

    await user.click(screen.getByRole("button", { name: "Volver a id 7" }));
    expect(screen.getByText("título 1")).toBeInTheDocument();
    expect(screen.queryByText("título 5")).not.toBeInTheDocument();
    expect(screen.getByLabelText("id")).toHaveValue("7");
    expect(screen.getByRole("combobox", { name: "Distancia" })).toHaveTextContent("Coseno");
    expect(db.searchVectors).toHaveBeenCalledTimes(searches);
    expect(screen.queryByRole("button", { name: /Volver/ })).not.toBeInTheDocument();
    expect(screen.getByRole("grid")).toContainElement(document.activeElement as HTMLElement);
  });
});

describe("SearchView: esperas y errores", () => {
  it("mientras busca se sigue viendo lo anterior, y descarta lo que llega tarde", async () => {
    const { user } = await searchSeven();
    const slow = deferred<VectorSearch>();
    const fast = deferred<VectorSearch>();
    vi.mocked(db.searchVectors)
      .mockReturnValueOnce(slow.promise)
      .mockReturnValueOnce(fast.promise);
    const buttons = screen.getAllByRole("button", { name: "Buscar desde esta" });
    await user.click(buttons[0]);
    expect(screen.getByText("Buscando…")).toBeInTheDocument();
    expect(screen.getByText("título 1")).toBeInTheDocument();
    await user.click(buttons[1]);
    await act(async () => fast.resolve(found([[20, 0.1]])));
    expect(screen.getByText("título 20")).toBeInTheDocument();
    await act(async () => slow.resolve(found([[10, 0.1]])));
    expect(screen.getByText("título 20")).toBeInTheDocument();
    expect(screen.queryByText("título 10")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Volver a id 7" })).toBeInTheDocument();
  });

  it("muestra el error sin perder los resultados, y reintenta lo que falló", async () => {
    const { user } = await searchSeven();
    vi.mocked(db.searchVectors).mockRejectedValueOnce("Esa fila no tiene vector.");
    await user.click(screen.getAllByRole("button", { name: "Buscar desde esta" })[1]);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Esa fila no tiene vector.");
    expect(alert).toHaveTextContent("Se siguen viendo los resultados anteriores");
    expect(screen.getByText("título 1")).toBeInTheDocument();
    await user.click(within(alert).getByRole("button", { name: "Reintentar" }));
    expect(lastRequest().source).toEqual({ kind: "row", key: { id: 2 } });
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Volver a id 7" })).toBeInTheDocument();
  });

  it("si los datos pudieron cambiar avisa, y busca de nuevo solo si se lo piden", async () => {
    const { user, update } = await searchSeven();
    update({ refreshKey: 1 });
    expect(await screen.findByText(/Los datos pudieron cambiar/)).toBeInTheDocument();
    expect(db.searchVectors).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Buscar de nuevo" }));
    await waitFor(() =>
      expect(screen.queryByText(/Los datos pudieron cambiar/)).not.toBeInTheDocument(),
    );
    expect(db.searchVectors).toHaveBeenCalledTimes(2);
  });

  it("al crear un índice empieza a comparar, pero no cambia la distancia a la vista", async () => {
    mockIndexes([]);
    const { user, update } = await searchSeven({ column: { ...vectorColumn, indexed: false } });
    expect(lastRequest()).toMatchObject({ metric: "cosine", compare: false });
    mockIndexes([vectorIndex({ metric: "l2" })]);
    update({ refreshKey: 1, column: vectorColumn });
    await user.click(await screen.findByRole("button", { name: "Buscar de nuevo" }));
    expect(lastRequest()).toMatchObject({ metric: "cosine", compare: true });
  });
});

describe("SearchView: cancelar", () => {
  /** Deja en curso una búsqueda desde la fila 2, con los resultados de la 7 a la vista. */
  async function searchingFromTwo() {
    const view = await searchSeven();
    const running = deferred<VectorSearch>();
    vi.mocked(db.searchVectors).mockReturnValueOnce(running.promise);
    await view.user.click(screen.getAllByRole("button", { name: "Buscar desde esta" })[1]);
    return { ...view, running, runId: lastRunId()! };
  }
  const cancelButton = () => screen.getByRole("button", { name: "Cancelar" });

  it("corta la búsqueda, no lo muestra como falla y deja lo anterior a la vista", async () => {
    const { user, running, runId } = await searchingFromTwo();
    await user.click(cancelButton());
    expect(cancelled()).toEqual([runId]);
    expect(cancelButton()).toBeDisabled();
    expect(screen.getByText("Cancelando…")).toBeInTheDocument();

    await act(async () => running.reject("Consulta cancelada."));
    expect(screen.queryByRole("button", { name: "Cancelar" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText(/Búsqueda cancelada\. Se siguen viendo/)).toBeInTheDocument();
    expect(screen.getByText("título 1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Buscar de nuevo" })).toHaveFocus();

    // Lo cancelado se retoma con otras opciones, como una comparación que tardaba mucho.
    await user.click(screen.getByRole("checkbox", { name: /Comparar/ }));
    expect(lastRequest()).toMatchObject({ source: { key: { id: 2 } }, compare: false });
    expect(await screen.findByRole("button", { name: "Volver a id 7" })).toBeInTheDocument();
    expect(screen.queryByText(/Búsqueda cancelada/)).not.toBeInTheDocument();
    expect(cancelled()).toEqual([runId]);
  });

  it("la primera búsqueda también se puede cancelar", async () => {
    const running = deferred<VectorSearch>();
    vi.mocked(db.searchVectors).mockReturnValueOnce(running.promise);
    const { user } = open({ start: { key: { id: 7 }, label: null } });
    await user.click(await screen.findByRole("button", { name: "Cancelar" }));
    await act(async () => running.reject("Consulta cancelada antes de empezar."));
    expect(screen.getByText("Búsqueda cancelada.")).toBeInTheDocument();
    expect(screen.getByText(/Escribí la clave de una fila/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Buscar de nuevo" }));
    expect(await screen.findByText("título 1")).toBeInTheDocument();
    expect(lastRequest().source).toEqual({ kind: "row", key: { id: 7 } });
  });

  it("si terminó justo antes del corte, muestra el resultado", async () => {
    const { user, running } = await searchingFromTwo();
    await user.click(cancelButton());
    await act(async () => running.resolve(found([[30, 0.1]])));
    expect(screen.getByText("título 30")).toBeInTheDocument();
    expect(screen.queryByText(/cancel/i)).not.toBeInTheDocument();
  });

  it("si no se pudo cancelar lo dice, y deja intentarlo de nuevo", async () => {
    const { user, runId } = await searchingFromTwo();
    vi.mocked(db.cancel).mockRejectedValueOnce("sin red");
    await user.click(cancelButton());
    expect(await screen.findByText("No se pudo cancelar la búsqueda")).toBeInTheDocument();
    expect(screen.getByText("sin red")).toBeInTheDocument();
    expect(screen.getByText("Buscando…")).toBeInTheDocument();
    await user.click(cancelButton());
    expect(cancelled()).toEqual([runId, runId]);
  });

  it("otra búsqueda corta la que estaba en curso antes de pedir la nueva", async () => {
    const { user, runId } = await searchingFromTwo();
    await user.click(screen.getByRole("combobox", { name: "Cantidad" }));
    await user.click(screen.getByRole("option", { name: "25" }));
    expect(cancelled()).toEqual([runId]);
    expect(lastRequest()).toMatchObject({ source: { key: { id: 2 } }, limit: 25 });
    expect(lastRunId()).not.toBe(runId);
    expect(vi.mocked(db.cancel).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(db.searchVectors).mock.invocationCallOrder[2],
    );
  });

  it("volver atrás la corta y no espera su respuesta", async () => {
    const { user, running } = await searchingFromTwo();
    await act(async () => running.resolve(found([[20, 0.1]])));
    const next = deferred<VectorSearch>();
    vi.mocked(db.searchVectors).mockReturnValueOnce(next.promise);
    await user.click(screen.getByRole("button", { name: "Buscar desde esta" }));
    await user.click(screen.getByRole("button", { name: "Volver a id 7" }));
    expect(cancelled()).toEqual([lastRunId()]);
    await act(async () => next.reject("Consulta cancelada."));
    expect(screen.getByText("título 1")).toBeInTheDocument();
    expect(screen.queryByText(/cancelada/)).not.toBeInTheDocument();
  });

  it("al cerrar la vista corta la que está en curso, y nada si ya terminó", async () => {
    const finished = await searchSeven();
    finished.unmount();
    expect(db.cancel).not.toHaveBeenCalled();
    const { unmount, runId } = await searchingFromTwo();
    unmount();
    expect(cancelled()).toEqual([runId]);
  });

  it("si no se pudo cortar una que ya nadie espera, también lo dice", async () => {
    const { user } = await searchingFromTwo();
    vi.mocked(db.cancel).mockRejectedValueOnce("sin red");
    await user.click(searchButton());
    expect(await screen.findByText("No se pudo cortar la búsqueda anterior")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("Buscando…")).not.toBeInTheDocument());
  });

  it("en StrictMode la fila del mapa se busca una vez y no se corta sola", async () => {
    renderApp(
      <StrictMode>
        <SearchView
          column={vectorColumn}
          refreshKey={0}
          start={{ key: { id: 7 }, label: null }}
          onOpenRow={vi.fn()}
          onOpenQuery={vi.fn()}
        />
      </StrictMode>,
    );
    expect(await screen.findByText("título 1")).toBeInTheDocument();
    expect(db.searchVectors).toHaveBeenCalledTimes(1);
    expect(cancelled()).not.toContain(lastRunId());
  });
});
