import { useCallback, useEffect, useRef, useState } from "react";
import { db } from "@/services/database";
import type { ConnectionProfile } from "@/types/connection";
import { errorToString } from "@/utils/error";

/** `profiles` es `null` hasta la primera carga; si una recarga falla, queda la lista anterior. */
export function useConnectionList() {
  const [profiles, setProfiles] = useState<ConnectionProfile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const request = ++latest.current;
    setError(null);
    try {
      const next = await db.listConnections();
      if (request === latest.current) setProfiles(next);
    } catch (e) {
      if (request === latest.current) setError(errorToString(e));
    }
  }, []);

  useEffect(() => {
    void reload();
    return () => {
      latest.current++;
    };
  }, [reload]);

  return { profiles, error, reload };
}
