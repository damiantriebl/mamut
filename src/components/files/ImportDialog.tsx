import { CheckCircle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { formatDuration, plural } from "@/utils/format";
import { ErrorNotice } from "./ErrorNotice";
import type { ImportState } from "./useSqlImport";

interface ImportDialogProps {
  state: ImportState;
  onClose: () => void;
  /** Vuelve a elegir un archivo. */
  onRetry: () => void;
}

const TITLES = {
  running: "Importando…",
  done: "Importación terminada",
  failed: "No se pudo importar",
};

/** Avance y resultado de `useSqlImport`. */
export function ImportDialog({ state, onClose, onRetry }: ImportDialogProps) {
  if (state.step === "idle" || state.step === "picking") return null;
  const running = state.step === "running";
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        // Mientras importa no se puede cerrar: la cruz no haría nada.
        className={cn("max-h-[90vh] overflow-y-auto", running && "[&>button]:hidden")}
      >
        <DialogHeader className="min-w-0">
          <DialogTitle>{TITLES[state.step]}</DialogTitle>
          <DialogDescription className="break-all font-mono text-xs">
            {state.path ?? "No se llegó a elegir un archivo."}
          </DialogDescription>
        </DialogHeader>

        {running && (
          <p role="status" className="flex items-center gap-2 text-sm">
            <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
            Ejecutando el archivo. Puede tardar si es grande.
          </p>
        )}
        {state.step === "done" && (
          <p role="status" className="flex items-center gap-2 text-sm">
            <CheckCircle className="h-4 w-4 shrink-0 text-emerald-400" />
            {plural(state.summary.statements, "sentencia")} en{" "}
            {formatDuration(state.summary.execution_time_ms)},{" "}
            {plural(state.summary.rows_affected, "fila afectada", "filas afectadas")}.
          </p>
        )}
        {state.step === "failed" && <ErrorNotice message={state.error} />}

        {!running && (
          <DialogFooter>
            {state.step === "failed" && (
              <Button variant="outline" size="sm" onClick={onRetry}>
                Elegir otro archivo
              </Button>
            )}
            <Button size="sm" onClick={onClose}>
              Cerrar
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
