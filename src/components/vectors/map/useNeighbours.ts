import { useEffect, useState } from "react";
import { db } from "@/services/database";
import type { Filter, RowValues } from "@/types/database";
import type { VectorSearch, VectorTarget } from "@/types/vectors";
import { errorToString, isCancellation } from "@/utils/error";
import { keyId } from "./points";
import type { Failure } from "./useVectorMap";

const NEIGHBOURS = 10;

export interface Neighbours {
  search: VectorSearch | null;
  failure: Failure | null;
  retry: () => void;
}

/** Las filas más parecidas a `key` en la base, no en el dibujo. */
export function useNeighbours(
  target: VectorTarget,
  key: RowValues | null,
  filters: Filter[],
): Neighbours {
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<{
    to: string;
    search: VectorSearch | null;
    failure: Failure | null;
  } | null>(null);
  const { schema, name } = target.table;
  const { column } = target;
  const asked = key && JSON.stringify([schema, name, column, keyId(key), filters, attempt]);

  useEffect(() => {
    if (!asked || !key) return;
    let current = true;
    let pending = true;
    const runId = crypto.randomUUID();
    const finish = (search: VectorSearch | null, failure: Failure | null) => {
      pending = false;
      if (current) setAnswer({ to: asked, search, failure });
    };
    db.searchVectors(
      {
        target: { table: { schema, name }, column },
        source: { kind: "row", key },
        metric: "cosine",
        filters,
        limit: NEIGHBOURS,
        compare: false,
      },
      runId,
    ).then(
      (search) => finish(search, null),
      (reason) => {
        const message = errorToString(reason);
        finish(null, { kind: isCancellation(message) ? "cancelled" : "error", message });
      },
    );
    return () => {
      current = false;
      // Sin índice recorre toda la tabla, y mientras tanto hace esperar a la fila siguiente.
      // Si no se pudo cortar, termina sola y se descarta.
      if (pending) db.cancel(runId).catch(() => {});
    };
  }, [asked]);

  // Mientras llega la respuesta de otra fila, las de la anterior ya no valen.
  const own = answer?.to === asked ? answer : null;
  return {
    search: own?.search ?? null,
    failure: own?.failure ?? null,
    retry: () => setAttempt((n) => n + 1),
  };
}
