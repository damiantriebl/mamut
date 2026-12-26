import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataGridProps } from "@/components/table/DataGrid";
import type { ExportDialogProps } from "@/components/files/ExportDialog";
import { db } from "@/services/database";
import { renderApp } from "@/test/render";
import type { Environment } from "@/types/connection";
import type { QueryAnalysis, QueryResult } from "@/types/database";
import { QueryPanel } from "./QueryPanel";
import type { SqlEditorHandle, SqlEditorProps } from "./SqlEditor";

vi.mock("@/services/database");

// Monaco no anda en jsdom. Ctrl+Enter no se simula: lo atiende el panel.
vi.mock("./SqlEditor", async () => {
  const { forwardRef, useImperativeHandle, useRef } = await import("react");
  const { appendQuery } = await import("./appendQuery");
  const SqlEditor = forwardRef<SqlEditorHandle, SqlEditorProps>(
    ({ sql, onSqlChange, onSelectionChange }, ref) => {
      const area = useRef<HTMLTextAreaElement>(null);
      const getSelectedText = () => {
        const { value, selectionStart, selectionEnd } = area.current!;
        return value.slice(selectionStart, selectionEnd);
      };
      useImperativeHandle(ref, () => ({
        getSelectedText,
        append: (query) => onSqlChange(appendQuery(sql, query)),
      }));
      return (
        <textarea
          ref={area}
          aria-label="Consulta SQL"
          value={sql}
          onChange={(e) => onSqlChange(e.target.value)}
          onSelect={() => onSelectionChange(getSelectedText().trim() !== "")}
        />
      );
    },
  );
  return { SqlEditor };
});

vi.mock("@/components/table/DataGrid", () => ({
  DataGrid: ({ columns, rows }: DataGridProps) => (
    <div data-testid="grid">
      {columns.join(",")} / {rows.length}
    </div>
  ),
}));

vi.mock("@/components/files/ExportDialog", async () => {
  const { createPortal } = await import("react-dom");
  return {
    ExportDialog: ({ open, source }: ExportDialogProps) =>
      open
        ? createPortal(
            <button>Guardar {source.kind === "result" && source.result.rows.length} filas</button>,
            document.body,
          )
        : null,
  };
});

const READ: QueryAnalysis = {
  query_type: "SELECT",
  is_write: false,
  is_destructive: false,
  warnings: [],
};
const WRITE: QueryAnalysis = { ...READ, query_type: "INSERT", is_write: true };
const DESTRUCTIVE: QueryAnalysis = {
  query_type: "DELETE",
  is_write: true,
  is_destructive: true,
  warnings: ["DELETE sin WHERE: borra todas las filas de la tabla."],
};

const RESULT: QueryResult = {
  columns: ["id"],
  column_types: ["int4"],
  rows: [[1], [2]],
  row_count: 2,
  truncated: false,
  rows_affected: 0,
  execution_time_ms: 12,
  query_type: "SELECT",
  pagination: null,
};

const onExecuted = vi.fn();

function Host({ sql: initial, environment }: { sql: string; environment: Environment | null }) {
  const [sql, setSql] = useState(initial);
  return (
    <QueryPanel
      sql={sql}
      onSqlChange={setSql}
      connectionKey="local"
      environment={environment}
      onExecuted={onExecuted}
    />
  );
}

async function open(sql = "SELECT id FROM t", environment: Environment | null = "development") {
  const { user, unmount } = renderApp(<Host sql={sql} environment={environment} />);
  const editor = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Consulta SQL" });
  return { user, editor, unmount };
}

const runButton = () => screen.getByRole("button", { name: /^Ejecutar/ });
const openHistory = async (user: Awaited<ReturnType<typeof open>>["user"]) => {
  await user.click(screen.getByRole("button", { name: "Historial" }));
  return within(screen.getByRole("complementary", { name: "Historial de consultas" }));
};

/** Deja la ejecución en curso hasta que el test la termine. */
function pendingExecution() {
  let finish!: (result: QueryResult) => void;
  let fail!: (reason: string) => void;
  vi.mocked(db.execute).mockReturnValue(
    new Promise((resolve, reject) => {
      finish = resolve;
      fail = reject;
    }),
  );
  return { finish: (r: QueryResult) => finish(r), fail: (reason: string) => fail(reason) };
}

beforeEach(() => {
  vi.mocked(db.analyze).mockResolvedValue(READ);
  vi.mocked(db.execute).mockResolvedValue(RESULT);
  vi.mocked(db.cancel).mockResolvedValue();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ejecutar", () => {
  it("Ctrl+Enter ejecuta una sola vez y avisa el resultado", async () => {
    const { user, editor } = await open();
    await user.click(editor);
    await user.keyboard("{Control>}{Enter}{/Control}");

    expect(await screen.findByTestId("grid")).toHaveTextContent("id / 2");
    expect(db.execute).toHaveBeenCalledTimes(1);
    expect(db.execute).toHaveBeenCalledWith("SELECT id FROM t", expect.any(String));
    expect(onExecuted).toHaveBeenCalledTimes(1);
    expect(onExecuted).toHaveBeenCalledWith(RESULT);
    expect(screen.getByText(/2 filas/)).toHaveTextContent("12 ms");
  });

  it("Ctrl+Enter no llega al editor ni a los atajos de la aplicación", async () => {
    const { editor } = await open();
    const outside = vi.fn();
    editor.addEventListener("keydown", outside);
    document.addEventListener("keydown", outside);
    fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true });
    document.removeEventListener("keydown", outside);
    expect(outside).not.toHaveBeenCalled();
    await screen.findByTestId("grid");
  });

  it("mantener apretado Ctrl+Enter no repite la consulta", async () => {
    const { editor } = await open();
    fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true });
    await screen.findByTestId("grid");
    fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true, repeat: true });
    fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true, repeat: true });
    await act(async () => {});
    expect(db.analyze).toHaveBeenCalledTimes(1);
    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  it("no empieza otra ejecución mientras hay una en curso", async () => {
    const { finish } = pendingExecution();
    const { user, editor } = await open();
    await user.dblClick(runButton());
    fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true });
    await screen.findByRole("button", { name: "Cancelar" });
    await act(async () => finish(RESULT));
    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  it("ejecuta solo la selección y el botón lo dice", async () => {
    const { user, editor } = await open("SELECT 1; SELECT 2;");
    expect(runButton()).toHaveAccessibleName("Ejecutar");
    editor.setSelectionRange(10, 19);
    fireEvent.select(editor);
    expect(runButton()).toHaveAccessibleName("Ejecutar selección");
    await user.click(runButton());
    await screen.findByTestId("grid");
    expect(db.analyze).toHaveBeenCalledWith("SELECT 2;");
    expect(db.execute).toHaveBeenCalledWith("SELECT 2;", expect.any(String));
  });

  it("sin texto no hay nada para ejecutar", async () => {
    const { editor } = await open("  \n");
    expect(runButton()).toBeDisabled();
    fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true });
    await act(async () => {});
    expect(db.analyze).not.toHaveBeenCalled();
  });
});

describe("confirmaciones", () => {
  it("una consulta destructiva cancelada no se ejecuta ni queda en el historial", async () => {
    vi.mocked(db.analyze).mockResolvedValue(DESTRUCTIVE);
    const { user } = await open("DELETE FROM t");
    await user.click(runButton());

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("DELETE sin WHERE: borra todas las filas de la tabla.");
    expect(dialog).toHaveTextContent("DELETE FROM t");
    await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(db.execute).not.toHaveBeenCalled();
    expect(onExecuted).not.toHaveBeenCalled();
    expect((await openHistory(user)).queryByText("DELETE FROM t")).not.toBeInTheDocument();

    // Y se puede volver a intentar.
    await user.click(runButton());
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("una consulta destructiva aceptada se ejecuta", async () => {
    vi.mocked(db.analyze).mockResolvedValue(DESTRUCTIVE);
    const { user } = await open("DELETE FROM t");
    await user.click(runButton());
    await user.click(await screen.findByRole("button", { name: "Ejecutar igual" }));
    await waitFor(() => expect(db.execute).toHaveBeenCalledWith("DELETE FROM t", expect.any(String)));
    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  it("una escritura pregunta en producción", async () => {
    vi.mocked(db.analyze).mockResolvedValue(WRITE);
    const { user } = await open("INSERT INTO t VALUES (1)", "production");
    await user.click(runButton());
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("PRODUCCIÓN");
    expect(dialog).toHaveTextContent("INSERT INTO t VALUES (1)");
    expect(db.execute).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Ejecutar" }));
    await waitFor(() => expect(db.execute).toHaveBeenCalledTimes(1));
  });

  it("una escritura no pregunta fuera de producción", async () => {
    vi.mocked(db.analyze).mockResolvedValue(WRITE);
    const { user } = await open("INSERT INTO t VALUES (1)");
    await user.click(runButton());
    await waitFor(() => expect(db.execute).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("si no se puede analizar, no se ejecuta y muestra el error", async () => {
    vi.mocked(db.analyze).mockRejectedValue("analizador caído");
    const { user } = await open();
    await user.click(runButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("analizador caído");
    expect(db.execute).not.toHaveBeenCalled();
    expect(onExecuted).not.toHaveBeenCalled();
  });
});

describe("mientras corre", () => {
  it("muestra el tiempo transcurrido", async () => {
    pendingExecution();
    await open();
    vi.useFakeTimers();
    fireEvent.click(runButton());
    await act(async () => {});
    act(() => void vi.advanceTimersByTime(2500));
    expect(screen.getByRole("timer")).toHaveTextContent("2,5 s");
  });

  it("avisa que terminó aunque se haya cerrado la pestaña", async () => {
    const { fail } = pendingExecution();
    const { user, unmount } = await open("COMMIT");
    await user.click(runButton());
    await screen.findByRole("button", { name: "Cancelar" });
    unmount();
    await act(async () => fail("se cortó"));
    expect(onExecuted).toHaveBeenCalledWith(null);
  });

  it("un error de cancelación viejo no aparece en la consulta siguiente", async () => {
    let failCancel!: (reason: string) => void;
    vi.mocked(db.cancel).mockReturnValueOnce(new Promise((_, reject) => (failCancel = reject)));
    const { finish } = pendingExecution();
    const { user } = await open();
    await user.click(runButton());
    await user.click(await screen.findByRole("button", { name: "Cancelar" }));
    await act(async () => finish(RESULT));

    pendingExecution();
    await user.click(runButton());
    expect(await screen.findByRole("button", { name: "Cancelar" })).toBeEnabled();
    await act(async () => failCancel("sin red"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("cancelar se muestra como aviso, no como fallo", async () => {
    const { fail } = pendingExecution();
    const { user, editor } = await open();
    await user.click(runButton());
    await user.click(await screen.findByRole("button", { name: "Cancelar" }));
    expect(db.cancel).toHaveBeenCalledTimes(1);
    // Con la conexión compartida, cancelar otra consulta cortaría la de otra pestaña.
    expect(db.cancel).toHaveBeenCalledWith(vi.mocked(db.execute).mock.calls[0][1]);
    await act(async () => fail("Consulta cancelada (canceling statement due to user request)."));

    expect(screen.getByRole("status")).toHaveTextContent("Consulta cancelada");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancelar" })).not.toBeInTheDocument();
    expect(onExecuted).toHaveBeenCalledWith(null);
    expect(editor).toHaveValue("SELECT id FROM t");
  });

  it("muestra el error al pedir la cancelación y deja reintentar", async () => {
    vi.mocked(db.cancel).mockRejectedValue("sin red");
    pendingExecution();
    const { user } = await open();
    await user.click(runButton());
    await user.click(await screen.findByRole("button", { name: "Cancelar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("sin red");
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(db.cancel).toHaveBeenCalledTimes(2);
  });
});

describe("resultado", () => {
  it("muestra el error completo, conserva el SQL y avisa con null", async () => {
    const message = 'no existe la columna "x"\nDetalle: linea 1\nSugerencia: usá "id"';
    vi.mocked(db.execute).mockRejectedValue(message);
    const { user, editor } = await open("SELECT x FROM t");
    await user.click(runButton());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(message);
    expect(editor).toHaveValue("SELECT x FROM t");
    expect(onExecuted).toHaveBeenCalledTimes(1);
    expect(onExecuted).toHaveBeenCalledWith(null);
    expect(screen.queryByRole("button", { name: "Exportar" })).not.toBeInTheDocument();
  });

  it("un resultado nuevo reemplaza al error anterior", async () => {
    vi.mocked(db.execute).mockRejectedValueOnce("falló");
    const { user } = await open();
    await user.click(runButton());
    await screen.findByRole("alert");
    await user.click(runButton());
    await screen.findByTestId("grid");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("sin columnas muestra el tipo y las filas afectadas", async () => {
    vi.mocked(db.execute).mockResolvedValue({
      ...RESULT,
      columns: [],
      column_types: [],
      rows: [],
      row_count: 0,
      rows_affected: 1500,
      query_type: "UPDATE",
    });
    const { user } = await open("UPDATE t SET a = 1 WHERE b");
    await user.click(runButton());
    expect(await screen.findByText(/1\.500 filas afectadas/)).toHaveTextContent("UPDATE");
    expect(screen.queryByTestId("grid")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Exportar" })).not.toBeInTheDocument();
  });

  it("si está recortado dice cuántas filas se ven y el total real", async () => {
    vi.mocked(db.execute).mockResolvedValue({ ...RESULT, truncated: true, row_count: 48210 });
    const { user } = await open();
    await user.click(runButton());
    expect(await screen.findByText(/Se muestran las primeras 2/)).toHaveTextContent("48.210");
  });

  it("exporta el resultado", async () => {
    const { user } = await open();
    await user.click(runButton());
    await user.click(await screen.findByRole("button", { name: "Exportar" }));
    const dialog = screen.getByRole("button", { name: "Guardar 2 filas" });

    // Ctrl+Enter dentro del diálogo no vuelve a ejecutar la consulta.
    fireEvent.keyDown(dialog, { key: "Enter", ctrlKey: true });
    await act(async () => {});
    expect(db.execute).toHaveBeenCalledTimes(1);
  });
});

describe("historial", () => {
  const seed = (...sqls: string[]) =>
    localStorage.setItem(
      "history:local",
      JSON.stringify(sqls.map((sql) => ({ sql, at: new Date().toISOString() }))),
    );

  it("guarda lo ejecutado, también si falla", async () => {
    vi.mocked(db.execute).mockRejectedValue("falló");
    const { user } = await open("SELECT roto");
    await user.click(runButton());
    await screen.findByRole("alert");
    const history = await openHistory(user);
    expect(history.getByRole("button", { name: /SELECT roto/ })).toHaveTextContent("recién");
    expect(history.getByText(/contraseñas/)).toBeInTheDocument();
  });

  it("carga una consulta sin ejecutarla ni perder lo escrito", async () => {
    seed("SELECT viejo");
    const { user, editor } = await open("SELECT actual");
    const history = await openHistory(user);
    await user.click(history.getByRole("button", { name: /SELECT viejo/ }));
    expect(editor.value).toContain("SELECT actual");
    expect(editor.value).toContain("SELECT viejo");
    expect(db.analyze).not.toHaveBeenCalled();
    expect(db.execute).not.toHaveBeenCalled();
  });

  it("muestra las consultas que agregó otra pestaña", async () => {
    const { user } = await open();
    seed("SELECT de_otra_pestana");
    const history = await openHistory(user);
    expect(history.getByRole("button", { name: /de_otra_pestana/ })).toBeInTheDocument();
  });

  it("busca sin distinguir mayúsculas", async () => {
    seed("SELECT * FROM clientes", "SELECT * FROM pedidos");
    const { user } = await open();
    const history = await openHistory(user);
    expect(history.getByRole("textbox", { name: "Buscar en el historial" })).toHaveFocus();
    await user.keyboard("CLIEN");
    expect(history.getByRole("button", { name: /clientes/ })).toBeInTheDocument();
    expect(history.queryByRole("button", { name: /pedidos/ })).not.toBeInTheDocument();
    await user.type(history.getByRole("textbox"), "zzz");
    expect(history.getByText(/Ninguna consulta/)).toBeInTheDocument();
    await user.click(history.getByRole("button", { name: "Cerrar el historial" }));
    expect(screen.getByRole("button", { name: "Historial" })).toHaveFocus();
  });

  it("borra todo solo si se confirma", async () => {
    seed("SELECT viejo");
    const { user } = await open();
    const history = await openHistory(user);
    await user.click(history.getByRole("button", { name: "Borrar todo" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancelar" }),
    );
    expect(history.getByRole("button", { name: /SELECT viejo/ })).toBeInTheDocument();

    await user.click(history.getByRole("button", { name: "Borrar todo" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Borrar historial" }),
    );
    await waitFor(() =>
      expect(history.queryByRole("button", { name: /SELECT viejo/ })).not.toBeInTheDocument(),
    );
    expect(localStorage.getItem("history:local")).toBe("[]");
  });
});
