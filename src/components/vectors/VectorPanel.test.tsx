import { screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { db } from "@/services/database";
import { renderApp } from "@/test/render";
import type { VectorColumn } from "@/types/vectors";
import { HealthView } from "./health/HealthView";
import { MapView } from "./map/MapView";
import { SearchView } from "./search/SearchView";
import { VectorPanel } from "./VectorPanel";

vi.mock("@/services/database");
vi.mock("./map/MapView");
vi.mock("./search/SearchView");
vi.mock("./health/HealthView");

const column: VectorColumn = {
  table: { schema: "public", name: "documentos" },
  column: "embedding",
  type: "vector",
  dimensions: 384,
  relation: "table",
  row_count: 20000,
  indexed: false,
};
const extension = { version: "1.0.0", schema: "public" };

beforeEach(() => {
  vi.mocked(db.vectorColumns).mockResolvedValue({ extension, columns: [column] });
  vi.mocked(MapView).mockImplementation(({ onSearch, onOpenRow }) => (
    <>
      <p>mapa</p>
      <button onClick={() => onSearch({ key: { id: 7 }, label: "siete" })}>parecidas</button>
      <button onClick={() => onOpenRow({ id: 7, parte: "a" })}>abrir</button>
    </>
  ));
  vi.mocked(SearchView).mockImplementation(({ start }) => <p>desde {JSON.stringify(start?.key)}</p>);
  vi.mocked(HealthView).mockImplementation(() => <p>calidad</p>);
});

function open() {
  const onOpenTable = vi.fn();
  const panel = (refreshKey: number) => (
    <VectorPanel
      connectionKey="local"
      target={column}
      environment="development"
      refreshKey={refreshKey}
      onOpenTable={onOpenTable}
      onOpenQuery={vi.fn()}
      onStructureChanged={vi.fn()}
    />
  );
  const view = renderApp(panel(0));
  return { ...view, onOpenTable, refresh: () => view.rerender(panel(1)) };
}

it("empieza por el mapa y no prepara las otras vistas hasta que se abren", async () => {
  open();
  expect(await screen.findByText("mapa")).toBeVisible();
  expect(screen.getByText(/vector\(384\) · pgvector 1\.0\.0/)).toBeInTheDocument();
  expect(SearchView).not.toHaveBeenCalled();
  expect(HealthView).not.toHaveBeenCalled();
});

it("pasa del mapa a la búsqueda con la fila elegida y conserva el mapa", async () => {
  const { user } = open();
  await user.click(await screen.findByRole("button", { name: "parecidas" }));
  expect(screen.getByText('desde {"id":7}')).toBeVisible();
  expect(screen.getByText("mapa")).not.toBeVisible();
  await user.click(screen.getByRole("tab", { name: "Mapa" }));
  expect(screen.getByText("mapa")).toBeVisible();
});

it("abre una fila por todas las columnas de su clave", async () => {
  const { user, onOpenTable } = open();
  await user.click(await screen.findByRole("button", { name: "abrir" }));
  expect(onOpenTable).toHaveBeenCalledWith({ schema: "public", name: "documentos" }, [
    { column: "id", operator: "=", value: "7" },
    { column: "parte", operator: "=", value: "a" },
  ]);
});

it("al actualizarse sin cambios les pasa a las vistas la misma columna", async () => {
  const { refresh } = open();
  await screen.findByText("mapa");
  const before = vi.mocked(MapView).mock.lastCall![0].column;
  vi.mocked(db.vectorColumns).mockResolvedValue({ extension, columns: [{ ...column }] });
  refresh();
  await waitFor(() => expect(db.vectorColumns).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(vi.mocked(MapView).mock.lastCall![0].refreshKey).toBe(1));
  expect(vi.mocked(MapView).mock.lastCall![0].column).toBe(before);
});

it("de una columna de bits muestra solo los índices", async () => {
  vi.mocked(db.vectorColumns).mockResolvedValue({
    extension,
    columns: [{ ...column, type: "bit", dimensions: 64 }],
  });
  open();
  expect(await screen.findByText("calidad")).toBeVisible();
  expect(screen.queryByRole("tab", { name: "Mapa" })).not.toBeInTheDocument();
});

it("explica cuando la columna ya no está, falta la extensión o falla la lectura", async () => {
  vi.mocked(db.vectorColumns).mockResolvedValue({ extension, columns: [] });
  const gone = open();
  expect(await screen.findByText(/ya no existe/)).toBeInTheDocument();
  gone.unmount();

  vi.mocked(db.vectorColumns).mockResolvedValue({ extension: null, columns: [] });
  const missing = open();
  expect(await screen.findByText(/no tiene instalada la extensión/)).toBeInTheDocument();
  missing.unmount();

  vi.mocked(db.vectorColumns).mockRejectedValueOnce("sin red");
  const { user } = open();
  expect(await screen.findByText("sin red")).toBeInTheDocument();
  vi.mocked(db.vectorColumns).mockResolvedValue({ extension, columns: [column] });
  await user.click(screen.getByRole("button", { name: "Reintentar" }));
  expect(await screen.findByText("mapa")).toBeVisible();
});
