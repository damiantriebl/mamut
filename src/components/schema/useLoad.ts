import { useCallback, useEffect, useState } from "react";
import type { TableRef } from "@/types/database";
import { errorToString } from "@/utils/error";

export interface Loaded<T> {
  /** Lo último que se pudo leer: sigue a la vista mientras se actualiza o si falla. */
  data?: T;
  error?: string;
  loading: boolean;
  retry: () => void;
}

/** Lee al montar y cada vez que cambian `load` (tiene que ser estable) o `version`. */
export function useLoad<T>(load: () => Promise<T>, version?: string): Loaded<T> {
  const [state, setState] = useState<Omit<Loaded<T>, "retry">>({ loading: true });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setState((s) => ({ ...s, loading: true }));
    load().then(
      (data) => current && setState({ data, loading: false }),
      (reason) =>
        current && setState((s) => ({ data: s.data, error: errorToString(reason), loading: false })),
    );
    return () => {
      current = false;
    };
  }, [load, version, attempt]);

  return { ...state, retry: useCallback(() => setAttempt((n) => n + 1), []) };
}

/** Identifica una tabla sin confundir `a.b` + `c` con `a` + `b.c`. */
export const tableKey = ({ schema, name }: TableRef) => JSON.stringify([schema, name]);

/** Una sola lectura por tabla. Los errores no se recuerdan, para poder reintentar. */
export function rememberByTable<T>(load: (table: TableRef) => Promise<T>) {
  const pending = new Map<string, Promise<T>>();
  return (table: TableRef): Promise<T> => {
    const key = tableKey(table);
    const known = pending.get(key);
    if (known) return known;
    const request = load(table);
    pending.set(key, request);
    request.catch(() => pending.delete(key));
    return request;
  };
}
