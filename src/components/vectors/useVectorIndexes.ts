import { useCallback, useEffect, useRef } from "react";
import { useLoad, type Loaded } from "@/components/schema/useLoad";
import { db } from "@/services/database";
import type { VectorIndexes, VectorTarget } from "@/types/vectors";
import { stopRead } from "./stopRead";

export type LoadedIndexes = Loaded<VectorIndexes> & { cancel: () => void };

/**
 * Los índices de la columna (`target` tiene que ser estable). Si otra sesión tiene trabada la
 * tabla, la lectura espera y con ella todo lo demás que lee la pantalla: se puede cortar, y se
 * corta sola al cerrar la vista o al empezar otra.
 */
export function useVectorIndexes(target: VectorTarget, version: string): LoadedIndexes {
  const current = useRef<string | null>(null);
  const cancel = useCallback(() => {
    if (current.current) void stopRead(current.current);
    current.current = null;
  }, []);
  const load = useCallback(async () => {
    cancel();
    const runId = crypto.randomUUID();
    current.current = runId;
    try {
      return await db.vectorIndexes(target, runId);
    } finally {
      if (current.current === runId) current.current = null;
    }
  }, [target, cancel]);
  const loaded = useLoad(load, version);
  useEffect(() => cancel, [cancel]);
  return { ...loaded, cancel };
}
