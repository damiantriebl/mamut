import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/services/database";
import { renderApp } from "@/test/render";
import type { Filter, QueryResult } from "@/types/database";
import { ExportDialog, type ExportSource } from "./ExportDialog";
import { exportFileName } from "./exportFormats";

vi.mock("@/services/database");

const table = { schema: "public", name: "clientes" };
const filters: Filter[] = [{ column: "activo", operator: "=", value: "true" }];
const PATH = "C:\\datos\\Mis clientes.csv";

const result = (extra: Partial<QueryResult> = {}): QueryResult => ({
  columns: ["id"],
  column_types: ["int4"],
  rows: [[1], [2]],
  row_count: 2,
  truncated: false,
  rows_affected: 0,
  execution_time_ms: 1,
  query_type: "SELECT",
  pagination: null,
  ...extra,
});

function open(source: ExportSource) {
  const onOpenChange = vi.fn();
  return { onOpenChange, ...renderApp(<ExportDialog open onOpenChange={onOpenChange} source={source} />) };
}

const submit = () => screen.getByRole("button", { name: "Exportar" });

beforeEach(() => {
  vi.mocked(db.pickExportPath).mockResolvedValue(PATH);
  vi.mocked(db.exportTable).mockResolvedValue({ path: PATH, rows: 2500, size_bytes: 2048 });
  vi.mocked(db.exportResult).mockResolvedValue({ path: PATH, rows: 2, size_bytes: 10 });
});

describe("exportFileName", () => {
  it("usa la fecha local y reemplaza lo que Windows no acepta", () => {
    const night = new Date(2026, 2, 9, 23, 30);
    expect(exportFileName('a/b:"c"?', "sql_seed", night)).toBe("a_b__c___2026-03-09.sql");
  });
});

describe("ExportDialog con una tabla", () => {
  it("exporta CSV a la ruta exacta que devolvió el diálogo y avisa", async () => {
    const { user, onOpenChange } = open({ kind: "table", table, filters: [] });
    await user.click(submit());

    expect(db.pickExportPath).toHaveBeenCalledWith(exportFileName("clientes", "csv"), "csv");
    expect(db.exportTable).toHaveBeenCalledWith(table, [], {
      format: "csv",
      path: PATH,
      include_headers: true,
      pretty_json: true,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(await screen.findByText(/2\.500 filas, 2 KB/)).toHaveTextContent(PATH);
  });

  it("respeta las opciones de CSV y JSON", async () => {
    const { user } = open({ kind: "table", table, filters: [] });
    await user.click(screen.getByLabelText("Incluir los nombres de las columnas"));
    await user.click(submit());
    expect(vi.mocked(db.exportTable).mock.lastCall?.[2]).toMatchObject({ include_headers: false });

    await user.click(screen.getByLabelText("JSON"));
    expect(screen.queryByLabelText("Incluir los nombres de las columnas")).not.toBeInTheDocument();
    await user.click(screen.getByLabelText("Con sangría"));
    await user.click(submit());
    expect(vi.mocked(db.exportTable).mock.lastCall?.[2]).toMatchObject({
      format: "json",
      pretty_json: false,
    });
  });

  it.each([
    ["SQL: solo datos", "sql_insert"],
    ["SQL: datos sin duplicar", "sql_seed"],
    ["SQL: respaldo completo", "sql_backup"],
  ])("%s pide el formato %s", async (label, format) => {
    const { user } = open({ kind: "table", table, filters: [] });
    await user.click(screen.getByLabelText(label));
    await user.click(submit());
    expect(db.pickExportPath).toHaveBeenCalledWith(expect.stringMatching(/\.sql$/), format);
    expect(vi.mocked(db.exportTable).mock.lastCall?.[2]).toMatchObject({ format });
  });

  it("con filtros exporta lo filtrado, o toda la tabla si se elige", async () => {
    const { user } = open({ kind: "table", table, filters });
    await user.click(submit());
    expect(vi.mocked(db.exportTable).mock.lastCall?.[1]).toEqual(filters);

    await user.click(screen.getByLabelText("Toda la tabla"));
    await user.click(submit());
    expect(vi.mocked(db.exportTable).mock.lastCall?.[1]).toEqual([]);
  });

  it("sin filtros no pregunta qué filas", () => {
    open({ kind: "table", table, filters: [] });
    expect(screen.queryByLabelText("Toda la tabla")).not.toBeInTheDocument();
  });

  it("el respaldo completo va siempre sin filtros", async () => {
    const { user } = open({ kind: "table", table, filters });
    await user.click(screen.getByLabelText("SQL: respaldo completo"));
    expect(screen.getByLabelText(/Solo las filas filtradas/)).toBeDisabled();
    expect(screen.getByLabelText("Toda la tabla")).toBeChecked();
    await user.click(submit());
    expect(vi.mocked(db.exportTable).mock.lastCall?.[1]).toEqual([]);

    await user.click(screen.getByLabelText("CSV"));
    expect(screen.getByLabelText(/Solo las filas filtradas/)).toBeChecked();
  });

  it("si se cancela el diálogo nativo no exporta y queda abierto", async () => {
    vi.mocked(db.pickExportPath).mockResolvedValue(null);
    const { user, onOpenChange } = open({ kind: "table", table, filters: [] });
    await user.click(submit());
    expect(db.exportTable).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(submit()).toBeEnabled();
  });

  it("muestra el error en el diálogo y deja reintentar", async () => {
    vi.mocked(db.exportTable).mockRejectedValueOnce("No se pudo escribir el archivo: disco lleno");
    const { user, onOpenChange } = open({ kind: "table", table, filters: [] });
    await user.click(submit());
    expect(await screen.findByRole("alert")).toHaveTextContent("disco lleno");
    expect(onOpenChange).not.toHaveBeenCalled();

    await user.click(submit());
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("mientras exporta no se puede cerrar ni lanzar otra vez", async () => {
    let finish!: () => void;
    vi.mocked(db.exportTable).mockReturnValue(
      new Promise((resolve) => {
        finish = () => resolve({ path: PATH, rows: 1, size_bytes: 1 });
      }),
    );
    const { user, onOpenChange } = open({ kind: "table", table, filters: [] });
    await user.click(submit());

    expect(screen.getByRole("button", { name: "Exportando…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeDisabled();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Cerrar" }));
    expect(onOpenChange).not.toHaveBeenCalled();

    finish();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("si falla cuando la pestaña ya no está, avisa igual", async () => {
    let fail!: (reason: string) => void;
    vi.mocked(db.exportTable).mockReturnValue(new Promise((_, reject) => (fail = reject)));
    const { user, rerender } = open({ kind: "table", table, filters: [] });
    await user.click(submit());
    rerender(<p>otra pestaña</p>);
    fail("Se cortó la conexión.");
    expect(await screen.findByText("Se cortó la conexión.")).toBeInTheDocument();
  });
});

describe("ExportDialog con un resultado", () => {
  it("solo ofrece CSV y JSON", async () => {
    const source = result();
    const { user } = open({ kind: "result", result: source });
    expect(screen.queryByLabelText(/^SQL/)).not.toBeInTheDocument();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    await user.click(screen.getByLabelText("JSON"));
    await user.click(submit());
    expect(db.exportResult).toHaveBeenCalledWith(
      source,
      expect.objectContaining({ format: "json", path: PATH }),
    );
    expect(db.exportTable).not.toHaveBeenCalled();
  });

  it("avisa que está recortado, con los dos números", () => {
    open({ kind: "result", result: result({ truncated: true, row_count: 12000 }) });
    expect(screen.getByRole("note")).toHaveTextContent("2 filas cargadas de 12.000");
  });
});

describe("ExportDialog con una vista", () => {
  it("no ofrece los formatos SQL, que el motor rechaza", () => {
    open({ kind: "table", table, filters: [], isView: true });
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    expect(screen.queryByText(/SQL/)).not.toBeInTheDocument();
    expect(screen.getByText("Vista public.clientes")).toBeInTheDocument();
  });
});
