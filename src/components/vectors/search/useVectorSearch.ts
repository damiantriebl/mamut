import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "@/components/Toast";
import { db } from "@/services/database";
import type { Filter } from "@/types/database";
import type { Metric, SearchSource, VectorSearch, VectorTarget } from "@/types/vectors";
import { errorToString, isCancellation } from "@/utils/error";
import { describeKey } from "../rows";

export interface SearchOptions {
  metric: Metric;
  limit: number;
  filters: Filter[];
  compare: boolean;
}

export interface Origin {
  source: SearchSource;
  /** Texto de la fila elegida en el mapa. */
  label: string | null;
}

export interface Search {
  origin: Origin;
  options: SearchOptions;
}

export interface FinishedSearch extends Search {
  response: VectorSearch;
  /** `refreshKey` con el que se buscó: si cambió, los datos pueden ser otros. */
  version: number;
}

interface AskedSearch {
  search: Search;
  /** Ocupa el lugar de la que está a la vista en vez de sumarse al recorrido. */
  replaces: boolean;
  status: "searching" | "cancelling" | "cancelled" | "failed";
  error: string | null;
}

export const describeOrigin = ({ source }: Origin) =>
  source.kind === "row" ? describeKey(source.key) : "el vector pegado";

const isSameSource = (a: SearchSource, b: SearchSource) => JSON.stringify(a) === JSON.stringify(b);

/** La búsqueda a la vista, las anteriores para poder volver, y la que está en camino. */
export function useVectorSearch({ table, column }: VectorTarget, refreshKey: number) {
  const { addToast } = useToast();
  const [trail, setTrail] = useState<FinishedSearch[]>([]);
  const [asked, setAsked] = useState<AskedSearch | null>(null);
  /** La búsqueda en curso. La respuesta de cualquier otra ya no interesa. */
  const running = useRef<string | null>(null);

  const shown: FinishedSearch | null = trail[trail.length - 1] ?? null;
  const previous: FinishedSearch | null = trail[trail.length - 2] ?? null;

  /** Si ya había terminado, el motor no hace nada y no es una falla. */
  const stop = useCallback(
    async (runId: string, title: string) => {
      try {
        await db.cancel(runId);
        return true;
      } catch (reason) {
        addToast({ type: "error", title, message: errorToString(reason) });
        return false;
      }
    },
    [addToast],
  );

  /** Las búsquedas comparten una sola conexión: una que ya nadie espera frena a la nueva. */
  const abandon = useCallback(() => {
    const runId = running.current;
    running.current = null;
    if (runId) void stop(runId, "No se pudo cortar la búsqueda anterior");
  }, [stop]);

  useEffect(() => abandon, [abandon]);

  const run = async (search: Search, replaces: boolean) => {
    abandon();
    const runId = crypto.randomUUID();
    running.current = runId;
    const { origin, options } = search;
    setAsked({ search, replaces, status: "searching", error: null });
    try {
      const response = await db.searchVectors(
        { target: { table, column }, source: origin.source, ...options },
        runId,
      );
      if (running.current !== runId) return;
      const finished = { ...search, response, version: refreshKey };
      setTrail((current) => [...(replaces ? current.slice(0, -1) : current), finished]);
      setAsked(null);
    } catch (reason) {
      if (running.current !== runId) return;
      const error = errorToString(reason);
      setAsked(
        isCancellation(error)
          ? { search, replaces, status: "cancelled", error: null }
          : { search, replaces, status: "failed", error },
      );
    }
    running.current = null;
  };

  return {
    shown,
    previous,
    searching: asked?.status === "searching" || asked?.status === "cancelling",
    cancelling: asked?.status === "cancelling",
    cancelled: asked?.status === "cancelled",
    error: asked?.error ?? null,

    searchFrom: (origin: Origin, options: SearchOptions) =>
      run({ origin, options }, shown !== null && isSameSource(shown.origin.source, origin.source)),

    /** Repite lo último que se pidió, aunque haya fallado o no haya llegado. */
    searchWith: (options: SearchOptions) => {
      if (asked) void run({ ...asked.search, options }, asked.replaces);
      else if (shown) void run({ origin: shown.origin, options }, true);
    },

    /** Sigue en curso hasta que el motor avise que la cortó, o llegue el resultado. */
    cancel: async () => {
      const runId = running.current;
      if (!runId) return;
      const setStatus = (status: AskedSearch["status"]) =>
        setAsked((current) => current && { ...current, status });
      setStatus("cancelling");
      const sent = await stop(runId, "No se pudo cancelar la búsqueda");
      if (!sent && running.current === runId) setStatus("searching");
    },

    back: () => {
      abandon();
      setAsked(null);
      setTrail((current) => current.slice(0, -1));
    },
  };
}
