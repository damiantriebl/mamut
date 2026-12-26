import { useEffect, useRef, useState } from "react";
import { db } from "@/services/database";
import type { MapRequest, VectorMap } from "@/types/vectors";
import { errorToString, isCancellation } from "@/utils/error";

export interface LoadedMap {
  /** El pedido que trajo este mapa; el actual puede estar todavía en camino. */
  request: MapRequest;
  map: VectorMap;
  /** Los datos que se leyeron: si después cambió, el mapa puede estar viejo. */
  refreshKey: number;
}

export interface Failure {
  kind: "error" | "cancelled";
  message: string;
}

/** Calcula el mapa cada vez que cambia lo pedido, y corta el cálculo que ya no hace falta. */
export function useVectorMap(request: MapRequest | null, refreshKey: number) {
  const [loaded, setLoaded] = useState<LoadedMap | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const runId = useRef("");
  const latest = useRef({ request, refreshKey });
  latest.current = { request, refreshKey };

  // Por contenido: un objeto nuevo que pide lo mismo no tiene que rehacer el mapa.
  const wanted = JSON.stringify(request);
  useEffect(() => {
    const { request, refreshKey } = latest.current;
    if (!request) return;
    let current = true;
    let pending = true;
    const id = crypto.randomUUID();
    runId.current = id;
    setLoading(true);
    setFailure(null);
    db.vectorMap(request, id)
      .finally(() => {
        pending = false;
      })
      .then(
        (map) => {
          if (!current) return;
          setLoaded({ request, map, refreshKey });
          setLoading(false);
        },
        (reason) => {
          if (!current) return;
          const message = errorToString(reason);
          setFailure({ kind: isCancellation(message) ? "cancelled" : "error", message });
          setLoading(false);
        },
      );
    return () => {
      current = false;
      // Ya nadie espera este mapa: si no se pudo cortar, termina solo y se descarta.
      if (pending) db.cancel(id).catch(() => {});
    };
  }, [wanted, version]);

  return {
    loaded,
    loading,
    failure,
    cancel: () => db.cancel(runId.current),
    reload: () => setVersion((v) => v + 1),
  };
}
