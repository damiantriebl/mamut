import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { db } from "@/services/database";
import { renderApp } from "@/test/render";
import type { VectorMap } from "@/types/vectors";
import { MapView } from "./MapView";
import { column, cross, info, map, metadata, point, search } from "./testData";

vi.mock("@/services/database");

/** Dónde se dibujó cada punto. El lienzo mide 600 x 400. */
const drawImage = vi.fn();

beforeEach(() => {
  const context = new Proxy({ drawImage } as Record<string, unknown>, {
    get: (target, name: string) => target[name] ?? vi.fn(),
  });
  HTMLCanvasElement.prototype.getContext = vi.fn(() => context) as never;
  Element.prototype.setPointerCapture = vi.fn();
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  vi.mocked(db.tableMetadata).mockResolvedValue(metadata);
  vi.mocked(db.vectorMap).mockResolvedValue(map(cross));
  vi.mocked(db.searchVectors).mockResolvedValue(search([[2, 0.125], [99, 0.5]]));
  vi.mocked(db.cancel).mockResolvedValue(undefined);
});

function open(props: Partial<Parameters<typeof MapView>[0]> = {}) {
  const onOpenRow = vi.fn();
  const onSearch = vi.fn();
  const view = (refreshKey: number) => (
    <MapView
      column={column}
      refreshKey={refreshKey}
      onOpenRow={onOpenRow}
      onSearch={onSearch}
      {...props}
    />
  );
  const rendered = renderApp(view(0));
  return { ...rendered, onOpenRow, onSearch, refresh: () => rendered.rerender(view(1)) };
}

const drawing = () => screen.findByRole("application");
const panel = () => screen.findByRole("complementary", { name: "Fila elegida" });
const lastRequest = () => vi.mocked(db.vectorMap).mock.lastCall![0];

async function choose(user: ReturnType<typeof open>["user"], field: string, option: string) {
  await user.click(screen.getByRole("combobox", { name: field }));
  await user.click(await screen.findByRole("option", { name: option }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => ([resolve, reject] = [yes, no]));
  return { promise, resolve, reject };
}

it("carga solo, con título, categoría, 2.000 filas y grupos", async () => {
  vi.mocked(db.vectorMap).mockResolvedValue(map(cross, { total: 20000, nulls: 312 }));
  open();
  expect(await drawing()).toHaveAccessibleName("Mapa de 5 puntos");
  expect(lastRequest()).toEqual({
    target: { table: { schema: "public", name: "documentos" }, column: "embedding" },
    filters: [],
    sample: 2000,
    method: "groups",
    label: "titulo",
    color: "categoria",
  });
  expect(screen.getByText(/5 de 20\.000 filas, elegidas como muestra/)).toHaveTextContent(
    "312 filas sin dibujar: su vector es NULL",
  );
  expect(screen.getByText(/Cerca significa parecido/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Destacar ventas, 3 puntos" })).toBeInTheDocument();
  expect(drawImage).toHaveBeenCalledTimes(5);
});

it("cuenta los de otra dimensión y, en lineal, cuánto muestra cada eje", async () => {
  vi.mocked(db.vectorMap).mockResolvedValue(
    map(cross, { total: 6, other_dimensions: 1, explained: [0.125, 0.08] }),
  );
  const { user } = open();
  await drawing();
  await user.click(screen.getByRole("button", { name: "Lineal" }));
  expect(lastRequest().method).toBe("linear");
  expect(await screen.findByText(/horizontal muestra el 12,5%/)).toHaveTextContent("el 8%");
  expect(screen.getByText(/1 fila sin dibujar: su vector no es de 384 dimensiones/)).toBeVisible();
});

it("recuerda lo elegido para esa columna", async () => {
  const { user, unmount } = open();
  await drawing();
  await choose(user, "Color", "Sin color");
  await choose(user, "Muestra", "500");
  await waitFor(() => expect(lastRequest()).toMatchObject({ color: null, sample: 500 }));
  expect(screen.queryByRole("group", { name: /Colores según/ })).not.toBeInTheDocument();
  unmount();
  open();
  await drawing();
  expect(lastRequest()).toMatchObject({ color: null, sample: 500, label: "titulo" });
});

it("al cambiar una opción cancela el pedido anterior y descarta su respuesta", async () => {
  const slow = deferred<VectorMap>();
  vi.mocked(db.vectorMap).mockReturnValueOnce(slow.promise);
  const { user } = open();
  await screen.findByText("Calculando el mapa…");
  await waitFor(() => expect(db.vectorMap).toHaveBeenCalled());
  const firstRun = vi.mocked(db.vectorMap).mock.calls[0][1];
  await user.click(screen.getByRole("button", { name: "Lineal" }));
  expect(db.cancel).toHaveBeenCalledWith(firstRun);
  expect(await drawing()).toHaveAccessibleName("Mapa de 5 puntos");
  await act(async () => slow.resolve(map(cross.slice(0, 2))));
  expect(await drawing()).toHaveAccessibleName("Mapa de 5 puntos");
});

it("cancelar no se muestra como una falla y se puede volver a calcular", async () => {
  const slow = deferred<VectorMap>();
  vi.mocked(db.vectorMap).mockReturnValueOnce(slow.promise);
  const { user } = open();
  await user.click(await screen.findByRole("button", { name: "Cancelar" }));
  expect(db.cancel).toHaveBeenCalledWith(vi.mocked(db.vectorMap).mock.lastCall![1]);
  await act(async () => slow.reject("Consulta cancelada."));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Calcular el mapa" }));
  expect(await drawing()).toBeInTheDocument();
});

it("avisa si no se pudo cancelar", async () => {
  vi.mocked(db.vectorMap).mockReturnValueOnce(new Promise(() => {}));
  vi.mocked(db.cancel).mockRejectedValueOnce("sin red");
  const { user } = open();
  await user.click(await screen.findByRole("button", { name: "Cancelar" }));
  expect(await screen.findByText("sin red")).toBeInTheDocument();
});

it("muestra el error del motor, deja reintentar y conserva el mapa anterior", async () => {
  vi.mocked(db.vectorMap).mockRejectedValueOnce("Hay una transacción abierta en el editor.");
  const { user } = open();
  expect(await screen.findByRole("alert")).toHaveTextContent("Hay una transacción abierta");
  await user.click(screen.getByRole("button", { name: "Reintentar" }));
  await drawing();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();

  vi.mocked(db.vectorMap).mockRejectedValueOnce("se cortó");
  await user.click(screen.getByRole("button", { name: "Lineal" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Se sigue viendo el anterior");
  expect(await drawing()).toBeInTheDocument();
});

it("explica si no se pudieron leer las columnas", async () => {
  vi.mocked(db.tableMetadata).mockRejectedValueOnce("sin permiso");
  const { user } = open();
  expect(await screen.findByRole("alert")).toHaveTextContent("sin permiso");
  expect(screen.queryByText("Calculando el mapa…")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Reintentar" }));
  expect(await drawing()).toBeInTheDocument();
});

it("si los datos cambian avisa, y recalcula solo cuando se lo piden", async () => {
  const { user, refresh } = open();
  await drawing();
  refresh();
  expect(await screen.findByText(/Los datos pudieron cambiar/)).toBeInTheDocument();
  expect(db.vectorMap).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Actualizar" }));
  await waitFor(() => expect(db.vectorMap).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(screen.queryByText(/Los datos pudieron cambiar/)).not.toBeInTheDocument(),
  );
});

it("explica cuando no hay nada para dibujar", async () => {
  vi.mocked(db.vectorMap).mockResolvedValue(map([], { total: 7, nulls: 7, dimensions: null }));
  const nulls = open();
  expect(await screen.findByText(/7 filas, todas con el vector en NULL/)).toBeInTheDocument();
  nulls.unmount();
  vi.mocked(db.vectorMap).mockResolvedValue(map([], { dimensions: null }));
  open();
  expect(await screen.findByText("La tabla está vacía.")).toBeInTheDocument();
});

it("dibuja un solo punto y dice que no hay con qué compararlo", async () => {
  vi.mocked(db.vectorMap).mockResolvedValue(map([point(1, 5, 5)]));
  open();
  expect(await drawing()).toHaveAccessibleName("Mapa de 1 punto");
  expect(screen.getByText(/no hay con qué compararlo/)).toBeInTheDocument();
});

it("filtra el mapa y busca las parecidas con los mismos filtros", async () => {
  const { user } = open();
  const plot = await drawing();
  await user.click(screen.getByRole("button", { name: "Filtrar" }));
  await user.type(screen.getByRole("textbox", { name: "Valor" }), "7");
  await user.click(screen.getByRole("button", { name: "Agregar filtro" }));
  const filters = [{ column: "id", operator: "=", value: "7" }];
  await waitFor(() => expect(lastRequest().filters).toEqual(filters));
  await screen.findByText(/con estos filtros/);
  plot.focus();
  await user.keyboard("{ArrowRight}{Enter}");
  await panel();
  expect(vi.mocked(db.searchVectors).mock.lastCall![0].filters).toEqual(filters);
});

it("al pasar por un punto muestra su texto y su color; el clic lo elige", async () => {
  const { user, onOpenRow, onSearch } = open();
  const plot = await drawing();
  fireEvent.pointerMove(plot, { clientX: 470, clientY: 204 });
  expect(screen.getByText("Documento 2")).toBeInTheDocument();
  expect(screen.getByText("ventas", { selector: "p span" })).toBeInTheDocument();
  fireEvent.pointerMove(plot, { clientX: 400, clientY: 204 });
  expect(screen.queryByText("Documento 2")).not.toBeInTheDocument();

  fireEvent.pointerDown(plot, { button: 0, clientX: 300, clientY: 200 });
  fireEvent.pointerUp(plot, { button: 0, clientX: 301, clientY: 200 });
  const row = within(await panel());
  expect(row.getByRole("heading", { name: "id 1" })).toBeInTheDocument();
  await user.click(row.getByRole("button", { name: "Abrir fila" }));
  expect(onOpenRow).toHaveBeenCalledWith({ id: 1 });
  await user.click(row.getByRole("button", { name: "Buscar parecidas" }));
  expect(onSearch).toHaveBeenCalledWith({ key: { id: 1 }, label: "Documento 1" });
});

it("arrastrar mueve el mapa y no elige nada", async () => {
  open();
  const plot = await drawing();
  drawImage.mockClear();
  fireEvent.pointerDown(plot, { button: 0, clientX: 300, clientY: 200 });
  fireEvent.pointerMove(plot, { clientX: 330, clientY: 200 });
  fireEvent.pointerUp(plot, { button: 0, clientX: 330, clientY: 200 });
  expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  fireEvent.pointerMove(plot, { clientX: 330, clientY: 200 });
  expect(screen.getByText("Documento 1")).toBeInTheDocument();
});

it("la rueda acerca hacia el cursor y Ver todo vuelve al principio", async () => {
  const { user } = open();
  const plot = await drawing();
  fireEvent.wheel(plot, { deltaY: -800, clientX: 476, clientY: 200 });
  fireEvent.pointerMove(plot, { clientX: 476, clientY: 200 });
  expect(screen.getByText("Documento 2")).toBeInTheDocument();
  fireEvent.pointerMove(plot, { clientX: 300, clientY: 200 });
  expect(screen.queryByText("Documento 1")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Ver todo" }));
  fireEvent.pointerMove(plot, { clientX: 300, clientY: 200 });
  expect(screen.getByText("Documento 1")).toBeInTheDocument();
});

it("muestra las más parecidas de verdad y permite ir a las que están en el mapa", async () => {
  const { user } = open();
  const plot = await drawing();
  plot.focus();
  await user.keyboard("{ArrowUp}{Enter}");
  const row = within(await panel());
  expect(db.searchVectors).toHaveBeenCalledWith(
    expect.objectContaining({
      source: { kind: "row", key: { id: 1 } },
      metric: "cosine",
      limit: 10,
      compare: false,
    }),
    expect.any(String),
  );
  expect(await row.findByText("0,125")).toBeInTheDocument();
  expect(row.getByText("Documento 99").parentElement).toHaveTextContent(/fuera del mapa\s*0,5/);
  await user.click(row.getByRole("button", { name: /Documento 2/ }));
  expect(await row.findByRole("heading", { name: "id 2" })).toBeInTheDocument();
});

it("al ir a una parecida, el foco queda en el mapa para seguir desde ahí", async () => {
  const { user } = open();
  const plot = await drawing();
  plot.focus();
  await user.keyboard("{ArrowUp}{Enter}");
  const row = within(await panel());
  (await row.findByRole("button", { name: /Documento 2/ })).focus();
  await user.keyboard("{Enter}");
  expect(await row.findByRole("heading", { name: "id 2" })).toBeInTheDocument();
  expect(plot).toHaveFocus();
});

it("si la fila señalada no está en el mapa nuevo, deja de señalarla", async () => {
  vi.mocked(db.searchVectors).mockResolvedValue(search([[5, 0.125]]));
  const { user } = open();
  (await drawing()).focus();
  await user.keyboard("{ArrowUp}{Enter}");
  const near = await screen.findByRole("button", { name: /Documento 5/ });
  act(() => near.focus());
  expect(screen.getAllByText("Documento 5")).toHaveLength(2);
  vi.mocked(db.vectorMap).mockResolvedValue(map(cross.slice(0, 2)));
  // `fireEvent` no mueve el foco: la fila sigue señalada mientras se rehace el mapa.
  fireEvent.click(screen.getByRole("button", { name: "Lineal" }));
  await waitFor(() =>
    expect(screen.getByRole("application")).toHaveAccessibleName("Mapa de 2 puntos"),
  );
  expect(screen.getAllByText("Documento 5")).toHaveLength(1);
});

it("no mezcla las parecidas de dos filas y muestra el error de la búsqueda", async () => {
  const first = deferred<ReturnType<typeof search>>();
  vi.mocked(db.searchVectors).mockReturnValueOnce(first.promise).mockRejectedValueOnce("sin red");
  const { user } = open();
  (await drawing()).focus();
  await user.keyboard("{ArrowUp}{Enter}{ArrowRight}{Enter}");
  const row = within(await panel());
  expect(row.getByRole("heading", { name: "id 2" })).toBeInTheDocument();
  expect(await row.findByRole("alert")).toHaveTextContent("sin red");
  await act(async () => first.resolve(search([[5, 0.3]])));
  expect(row.queryByText("0,3")).not.toBeInTheDocument();
  await user.click(row.getByRole("button", { name: "Reintentar" }));
  expect(await row.findByText("0,125")).toBeInTheDocument();
});

it("al elegir otra fila, cerrar o desmontar corta la búsqueda que sigue en curso", async () => {
  vi.mocked(db.searchVectors).mockReturnValue(new Promise(() => {}));
  const { user, unmount } = open();
  (await drawing()).focus();
  const runs = () => vi.mocked(db.searchVectors).mock.calls.map(([, runId]) => runId);

  await user.keyboard("{ArrowUp}{Enter}{ArrowRight}{Enter}");
  expect(runs()).toHaveLength(2);
  expect(new Set(runs()).size).toBe(2);
  expect(vi.mocked(db.cancel).mock.calls).toEqual([[runs()[0]]]);

  await user.keyboard("{Escape}");
  expect(db.cancel).toHaveBeenLastCalledWith(runs()[1]);

  await user.keyboard("{ArrowUp}{Enter}");
  unmount();
  expect(vi.mocked(db.cancel).mock.calls).toEqual(runs().map((runId) => [runId]));
});

it("no cancela una búsqueda terminada ni muestra como falla una que se cortó", async () => {
  const { user } = open();
  (await drawing()).focus();
  await user.keyboard("{ArrowUp}{Enter}");
  const row = within(await panel());
  await row.findByText("0,125");
  vi.mocked(db.searchVectors).mockRejectedValueOnce("Consulta cancelada.");
  await user.keyboard("{ArrowRight}{Enter}");
  expect(await row.findByText("La búsqueda se cortó antes de terminar.")).toBeInTheDocument();
  expect(row.queryByRole("alert")).not.toBeInTheDocument();
  expect(db.cancel).not.toHaveBeenCalled();
  await user.click(row.getByRole("button", { name: "Reintentar" }));
  expect(await row.findByText("0,125")).toBeInTheDocument();
});

it("se recorre con el teclado, anuncia el punto y Escape lo suelta", async () => {
  const { user } = open();
  const plot = await drawing();
  plot.focus();
  await user.keyboard("{ArrowRight}");
  const announced = screen.getByText("Documento 1, categoria: ventas");
  expect(announced).toHaveAttribute("aria-live", "polite");
  await user.keyboard("{ArrowLeft}");
  expect(announced).toHaveTextContent("Documento 3, categoria: soporte");
  await user.keyboard("{Enter}");
  expect(within(await panel()).getByRole("heading", { name: "id 3" })).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  expect(announced).toBeEmptyDOMElement();
});

it("al cerrar la fila, el foco vuelve al mapa", async () => {
  const { user } = open();
  const plot = await drawing();
  plot.focus();
  await user.keyboard("{ArrowRight}{Enter}");
  await user.click(within(await panel()).getByRole("button", { name: "Cerrar" }));
  expect(plot).toHaveFocus();
});

it("destacar una categoría deja recorrer solo sus puntos", async () => {
  const { user } = open();
  const plot = await drawing();
  const chip = screen.getByRole("button", { name: "Destacar soporte, 2 puntos" });
  await user.click(chip);
  expect(chip).toHaveAttribute("aria-pressed", "true");
  fireEvent.pointerMove(plot, { clientX: 300, clientY: 200 });
  expect(screen.queryByText("Documento 1")).not.toBeInTheDocument();
  fireEvent.pointerMove(plot, { clientX: 300, clientY: 24 });
  expect(screen.getByText("Documento 4")).toBeInTheDocument();
  await user.click(chip);
  expect(chip).toHaveAttribute("aria-pressed", "false");
  await user.click(chip);
  await choose(user, "Color", "id");
  await waitFor(() => expect(lastRequest().color).toBe("id"));
  for (const button of within(screen.getByRole("group", { name: /Colores según/ })).getAllByRole("button")) {
    expect(button).toHaveAttribute("aria-pressed", "false");
  }
});

it("en una vista explica que no se puede abrir ni buscar", async () => {
  vi.mocked(db.vectorMap).mockResolvedValue(map([{ ...point(1, 0, 0), key: null }]));
  const { user } = open({ column: { ...column, relation: "view" } });
  (await drawing()).focus();
  await user.keyboard("{ArrowRight}{Enter}");
  const row = within(await panel());
  expect(row.getByText(/Es una vista/)).toBeInTheDocument();
  expect(row.queryByRole("button", { name: /Abrir|Buscar/ })).not.toBeInTheDocument();
  expect(db.searchVectors).not.toHaveBeenCalled();
});

it("sin clave primaria busca parecidas pero no abre la fila", async () => {
  vi.mocked(db.tableMetadata).mockResolvedValue({ columns: [info("n", "int4")], foreign_keys: [] });
  const key = { tableoid: 16400, ctid: "(0,3)" };
  vi.mocked(db.vectorMap).mockResolvedValue(map([{ x: 0, y: 0, key, label: null, color: null }]));
  const { user, onSearch } = open();
  (await drawing()).focus();
  await user.keyboard("{ArrowRight}{Enter}");
  const row = within(await panel());
  expect(row.queryByRole("button", { name: "Abrir fila" })).not.toBeInTheDocument();
  expect(row.getByText(/no tiene clave primaria/)).toBeInTheDocument();
  await user.click(row.getByRole("button", { name: "Buscar parecidas" }));
  expect(onSearch).toHaveBeenCalledWith({ key, label: null });
});

it("oculto mide cero: no dibuja y conserva el mapa", async () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(0);
  open();
  const plot = await drawing();
  expect(drawImage).not.toHaveBeenCalled();
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
  fireEvent(window, new Event("resize"));
  expect(drawImage).toHaveBeenCalledTimes(5);
  fireEvent.pointerMove(plot, { clientX: 300, clientY: 200 });
  expect(screen.getByText("Documento 1")).toBeInTheDocument();
});
