import { Loader2 } from "lucide-react";
import { ErrorNotice } from "@/components/files/ErrorNotice";
import { Button } from "@/components/ui/button";
import { formatNumber } from "@/utils/format";
import type { IndexCreation } from "./useIndexCreation";

/** Avance del índice que se está creando en la tabla, lo haya pedido quien lo haya pedido. */
export function CreationProgress({ creation: state }: { creation: IndexCreation }) {
  const { creation, progress, progressError, cancelling, cancelError, cancel } = state;
  const percent = progress?.percent ?? null;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Loader2 aria-hidden className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" />
        <p className="min-w-0 break-words">
          {creation ? (
            <>
              Creando <span className="font-mono text-xs">{creation.name}</span>
            </>
          ) : (
            "Se está creando un índice en esta tabla, pero no desde acá"
          )}
        </p>
        {creation && (
          <Button
            size="sm"
            variant="outline"
            className="ml-auto"
            disabled={cancelling}
            onClick={cancel}
          >
            {cancelling ? "Cancelando…" : "Cancelar creación"}
          </Button>
        )}
      </div>
      {percent !== null && (
        <div
          role="progressbar"
          aria-label="Avance de esta etapa"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.floor(percent)}
          className="h-1.5 overflow-hidden rounded-full bg-muted"
        >
          <div className="h-full rounded-full bg-chart-1" style={{ width: `${percent}%` }} />
        </div>
      )}
      <p className="text-xs tabular-nums text-muted-foreground">
        {progress ? progress.phase : "Empezando…"}
        {percent !== null && ` · ${formatNumber(Math.floor(percent))} % de esta etapa`}
      </p>
      {progressError && (
        <p className="text-xs text-amber-400">
          No se pudo leer el avance, pero el índice se sigue creando. {progressError}
        </p>
      )}
      {cancelError && <ErrorNotice message={`No se pudo cancelar.\n${cancelError}`} />}
    </div>
  );
}
