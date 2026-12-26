import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "@/components/Toast";
import { db } from "@/services/database";
import { errorToString, isCancellation } from "@/utils/error";
import { useCancel } from "./useCancel";

interface RunState<T> {
  runId: string | null;
  /** Lo último que se obtuvo: sigue a la vista mientras se repite, o si falla. */
  data: T | null;
  error: string | null;
  cancelled: boolean;
}

export type Run<T> = ReturnType<typeof useRun<T>>;

/** Una lectura larga por vez. Se puede cortar, y se corta sola al cerrar la pestaña. */
export function useRun<T>() {
  const { addToast } = useToast();
  const [state, setState] = useState<RunState<T>>({
    runId: null,
    data: null,
    error: null,
    cancelled: false,
  });
  const current = useRef<string | null>(null);

  const start = useCallback(async (work: (runId: string) => Promise<T>) => {
    if (current.current) return;
    const runId = crypto.randomUUID();
    current.current = runId;
    setState((s) => ({ ...s, runId, error: null, cancelled: false }));
    let result: Partial<RunState<T>>;
    try {
      result = { data: await work(runId) };
    } catch (reason) {
      const message = errorToString(reason);
      result = isCancellation(message) ? { cancelled: true } : { error: message };
    }
    if (current.current !== runId) return;
    current.current = null;
    setState((s) => ({ ...s, runId: null, ...result }));
  }, []);

  useEffect(
    () => () => {
      const runId = current.current;
      if (!runId) return;
      current.current = null;
      const stop = async () => {
        try {
          await db.cancel(runId);
        } catch (reason) {
          addToast({
            type: "error",
            title: "No se pudo cortar el análisis de la pestaña que cerraste",
            message: errorToString(reason),
          });
        }
      };
      void stop();
    },
    [addToast],
  );

  return { ...state, running: state.runId !== null, start, ...useCancel(state.runId) };
}
