import { useCallback, useState } from "react";
import { hasSecret } from "@/utils/sqlSecrets";
import { readStored, writeStored } from "@/utils/storage";

export interface HistoryEntry {
  sql: string;
  at: string;
}

const LIMIT = 100;

export function useQueryHistory(connectionKey: string) {
  const key = `history:${connectionKey}`;
  const [entries, setEntries] = useState(() => readStored<HistoryEntry[]>(key, []));

  const save = useCallback(
    (sql: string) => {
      const text = sql.trim();
      if (!text || hasSecret(text)) return;
      // Se lee de nuevo porque otra pestaña pudo haber agregado consultas.
      const others = readStored<HistoryEntry[]>(key, []).filter((e) => e.sql !== text);
      const next = [{ sql: text, at: new Date().toISOString() }, ...others].slice(0, LIMIT);
      writeStored(key, next);
      setEntries(next);
    },
    [key],
  );

  const reload = useCallback(() => setEntries(readStored<HistoryEntry[]>(key, [])), [key]);

  const clear = useCallback(() => {
    writeStored(key, []);
    setEntries([]);
  }, [key]);

  return { entries, save, reload, clear };
}
