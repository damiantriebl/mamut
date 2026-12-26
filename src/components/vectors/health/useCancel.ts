import { useState } from "react";
import { db } from "@/services/database";
import { errorToString } from "@/utils/error";

/** Corta lo que corre con ese `runId`. Al cambiar de `runId`, empieza de cero. */
export function useCancel(runId: string | null) {
  const [request, setRequest] = useState<{ runId: string; error: string | null } | null>(null);
  const cancel = async () => {
    if (!runId) return;
    setRequest({ runId, error: null });
    try {
      await db.cancel(runId);
    } catch (reason) {
      const error = errorToString(reason);
      setRequest((current) => (current?.runId === runId ? { runId, error } : current));
    }
  };
  const mine = request !== null && request.runId === runId ? request : null;
  return { cancel, cancelling: mine?.error === null, cancelError: mine?.error ?? null };
}
