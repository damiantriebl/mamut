import { useEffect, useState } from "react";
import { db } from "@/services/database";
import type { CreateVectorIndex } from "@/types/vectors";
import { errorToString } from "@/utils/error";
import { stopRead } from "../stopRead";

/** Para no pedirlo con cada letra del nombre. */
const DELAY_MS = 200;

/** El SQL que arma el motor. Mientras llega el nuevo, sigue el anterior con `current: false`. */
export function useIndexSql(request: CreateVectorIndex | null) {
  const wanted = request && JSON.stringify(request);
  const [state, setState] = useState<{ wanted: string | null; sql?: string; error?: string }>({
    wanted: null,
  });

  useEffect(() => {
    if (!wanted) return;
    let live = true;
    let runId: string | null = null;
    const timer = setTimeout(async () => {
      let next: { sql?: string; error?: string };
      runId = crypto.randomUUID();
      try {
        next = { sql: await db.vectorIndexSql(JSON.parse(wanted), runId) };
      } catch (reason) {
        next = { error: errorToString(reason) };
      }
      runId = null;
      if (live) setState({ wanted, ...next });
    }, DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
      if (runId) void stopRead(runId);
    };
  }, [wanted]);

  return { sql: state.sql, error: state.error, current: state.wanted === wanted };
}
