import { useState } from "react";
import type { TableRef } from "@/types/database";
import { readStored, writeStored } from "@/utils/storage";
import { tableKey } from "./useLoad";

/** Tablas favoritas de una conexión. Las que ya no existen siguen guardadas, por si vuelven. */
export function useFavorites(connectionKey: string) {
  const storageKey = `favorites:${connectionKey}`;
  const [keys, setKeys] = useState<string[]>(() => {
    const stored = readStored<unknown>(storageKey, []);
    return Array.isArray(stored) ? stored : [];
  });

  return {
    isFavorite: (table: TableRef) => keys.includes(tableKey(table)),
    toggleFavorite: (table: TableRef) => {
      const key = tableKey(table);
      const next = keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key];
      setKeys(next);
      writeStored(storageKey, next);
    },
  };
}
