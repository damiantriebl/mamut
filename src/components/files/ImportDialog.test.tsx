import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/services/database";
import { renderApp } from "@/test/render";
import type { Environment } from "@/types/connection";
import type { ImportSummary } from "@/types/database";
import { ImportDialog } from "./ImportDialog";
import { useSqlImport } from "./useSqlImport";

vi.mock("@/services/database");

const PATH = "C:\\datos\\esquema.sql";
const onExecuted = vi.fn();

function Importer({ environment = "development" }: { environment?: Environment | null }) {
  const { state, start, close } = useSqlImport(environment, onExecuted);
  return (
    <>
      <button onClick={start}>importar</button>
      <ImportDialog state={state} onClose={close} onRetry={start} />
    </>
  );
}

beforeEach(() => {
  vi.mocked(db.pickImportFile).mockResolvedValue(PATH);
  vi.mocked(db.importSql).mockResolvedValue({
    statements: 12,
    rows_affected: 1500,
    execution_time_ms: 2300,
  });
});

describe("Importar SQL", () => {
  it("si no se elige un archivo, no pasa nada", async () => {
    vi.mocked(db.pickImportFile).mockResolvedValue(null);
    const { user } = renderApp(<Importer />);
    await user.click(screen.getByText("importar"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(db.importSql).not.toHaveBeenCalled();
    expect(onExecuted).not.toHaveBeenCalled();
  });

  it("confirma en cualquier entorno, con el archivo a la vista, y se puede cancelar", async () => {
    const { user } = renderApp(<Importer />);
    await user.click(screen.getByText("importar"));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(PATH);
    expect(dialog).toHaveTextContent("todo o nada");
    expect(dialog).not.toHaveTextContent("PRODUCCIÓN");

    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(db.importSql).not.toHaveBeenCalled();

    // Cancelar no deja trabada la siguiente importación.
    await user.click(screen.getByText("importar"));
    expect(db.pickImportFile).toHaveBeenCalledTimes(2);
  });

  it("en producción lo dice", async () => {
    const { user } = renderApp(<Importer environment="production" />);
    await user.click(screen.getByText("importar"));
    expect(await screen.findByRole("dialog")).toHaveTextContent("PRODUCCIÓN");
  });

  it("muestra sentencias, filas y duración", async () => {
    const { user } = renderApp(<Importer />);
    await user.click(screen.getByText("importar"));
    await user.click(await screen.findByRole("button", { name: "Importar" }));

    expect(db.importSql).toHaveBeenCalledWith(PATH);
    expect(await screen.findByText(/12 sentencias/)).toHaveTextContent(
      "12 sentencias en 2,3 s, 1.500 filas afectadas.",
    );
    expect(onExecuted).toHaveBeenCalledOnce();
  });

  it("mientras ejecuta no se puede cerrar", async () => {
    let finish!: (summary: ImportSummary) => void;
    vi.mocked(db.importSql).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { user } = renderApp(<Importer />);
    await user.click(screen.getByText("importar"));
    await user.click(await screen.findByRole("button", { name: "Importar" }));

    expect(await screen.findByText("Importando…")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.getByText("Importando…")).toBeInTheDocument();

    finish({ statements: 1, rows_affected: 0, execution_time_ms: 5 });
    await waitFor(() => expect(screen.getByText("Importación terminada")).toBeInTheDocument());
  });

  it("muestra el error completo, refresca y deja elegir otro archivo", async () => {
    const error = 'Línea 3: no existe la relación "x"\nNo se aplicó ningún cambio.';
    vi.mocked(db.importSql).mockRejectedValueOnce(error);
    const { user } = renderApp(<Importer />);
    await user.click(screen.getByText("importar"));
    await user.click(await screen.findByRole("button", { name: "Importar" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(error);
    expect(onExecuted).toHaveBeenCalledOnce();

    await user.click(screen.getByRole("button", { name: "Elegir otro archivo" }));
    await user.click(await screen.findByRole("button", { name: "Importar" }));
    expect(await screen.findByText("Importación terminada")).toBeInTheDocument();
  });

  it("si el diálogo del sistema no abre, lo dice", async () => {
    vi.mocked(db.pickImportFile).mockRejectedValue("No se pudo abrir el diálogo.");
    const { user } = renderApp(<Importer />);
    await user.click(screen.getByText("importar"));
    expect(await screen.findByRole("alert")).toHaveTextContent("No se pudo abrir el diálogo.");
    expect(onExecuted).not.toHaveBeenCalled();
  });
});
