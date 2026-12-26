import { useState } from "react";
import { useWriteGuard } from "@/hooks/useWriteGuard";
import { db } from "@/services/database";
import type { Environment } from "@/types/connection";
import type { ImportSummary } from "@/types/database";
import { errorToString } from "@/utils/error";

export type ImportState =
  | { step: "idle" }
  | { step: "picking" }
  | { step: "running"; path: string }
  | { step: "done"; path: string; summary: ImportSummary }
  | { step: "failed"; path: string | null; error: string };

const DESCRIPTION = `Se ejecuta en la base a la que estás conectado, todo o nada: si una sentencia falla, no se aplica ningún cambio.
La excepción son los archivos con sus propios COMMIT, que pueden quedar aplicados en parte.`;

/** Elegir el archivo, confirmar y ejecutarlo. El estado se muestra con `ImportDialog`. */
export function useSqlImport(environment: Environment | null, onExecuted: () => void) {
  const guard = useWriteGuard(environment);
  const [state, setState] = useState<ImportState>({ step: "idle" });
  const busy = state.step === "picking" || state.step === "running";

  const start = async () => {
    if (busy) return;
    let path: string | null = null;
    setState({ step: "picking" });
    try {
      path = await db.pickImportFile();
      const accepted =
        path !== null &&
        (await guard({
          title: "Importar un archivo SQL",
          description: DESCRIPTION,
          detail: path,
          confirmLabel: "Importar",
          always: true,
        }));
      if (path === null || !accepted) return setState({ step: "idle" });
      setState({ step: "running", path });
      const summary = await db.importSql(path);
      setState({ step: "done", path, summary });
      onExecuted();
    } catch (reason) {
      setState({ step: "failed", path, error: errorToString(reason) });
      // Con sus propios COMMIT, un archivo que falla puede haber cambiado algo.
      if (path !== null) onExecuted();
    }
  };

  return { state, start, close: () => !busy && setState({ step: "idle" }) };
}
