import { useEffect, useRef, useState } from "react";
import { useToast } from "@/components/Toast";
import { useWriteGuard } from "@/hooks/useWriteGuard";
import { db } from "@/services/database";
import type { Environment } from "@/types/connection";
import type { QueryResult } from "@/types/database";
import { errorToString } from "@/utils/error";
import { plural } from "@/utils/format";

export type Outcome =
  | { kind: "result"; result: QueryResult }
  | { kind: "cancelled"; message: string }
  | { kind: "error"; message: string };

interface QueryRunOptions {
  environment: Environment | null;
  /** Justo antes de enviar la consulta, ya confirmada. */
  onStart: (sql: string) => void;
  onExecuted: (result: QueryResult | null) => void;
}

export function useQueryRun({ environment, onStart, onExecuted }: QueryRunOptions) {
  const guard = useWriteGuard(environment);
  const { addToast } = useToast();
  const busy = useRef(false);
  const runId = useRef<string | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  // Se avisa aunque la pestaña ya no esté: la transacción pudo cambiar igual.
  const notify = useRef(onExecuted);
  notify.current = onExecuted;

  // Una consulta sin pestaña no se podría cancelar, y dejaría esperando a las demás.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const id = runId.current;
      if (!id) return;
      db.cancel(id).catch((error) =>
        addToast({
          type: "error",
          title: "No se pudo cancelar la consulta de la pestaña que cerraste",
          message: errorToString(error),
        }),
      );
    };
  }, [addToast]);

  /** La pestaña se cerró: lo que haya pasado con la base se avisa aparte. */
  const report = (outcome: Outcome) => {
    if (outcome.kind === "error") {
      addToast({
        type: "error",
        title: "Falló la consulta de la pestaña que cerraste",
        message: outcome.message,
      });
    } else if (outcome.kind === "result" && outcome.result.query_type !== "SELECT") {
      const { query_type, rows_affected } = outcome.result;
      addToast({
        type: "warning",
        title: "La consulta terminó antes de poder cancelarla",
        message: `${query_type}: ${plural(rows_affected, "fila afectada", "filas afectadas")}.`,
      });
    }
  };

  const isApproved = async (sql: string): Promise<boolean> => {
    try {
      const analysis = await db.analyze(sql);
      if (analysis.is_destructive) {
        return await guard({
          title: "Esta consulta puede borrar datos",
          description: analysis.warnings.join("\n"),
          detail: sql,
          confirmLabel: "Ejecutar igual",
          destructive: true,
          always: true,
        });
      }
      if (!analysis.is_write) return true;
      return await guard({
        title: "Esta consulta modifica la base",
        detail: sql,
        confirmLabel: "Ejecutar",
      });
    } catch (error) {
      setOutcome({
        kind: "error",
        message: `No se pudo revisar la consulta, así que no se ejecutó.\n${errorToString(error)}`,
      });
      return false;
    }
  };

  const execute = async (sql: string, id: string): Promise<Outcome> => {
    try {
      return { kind: "result", result: await db.execute(sql, id) };
    } catch (error) {
      const message = errorToString(error);
      return { kind: message.startsWith("Consulta cancelada") ? "cancelled" : "error", message };
    }
  };

  const run = async (sql: string) => {
    if (busy.current) return;
    busy.current = true;
    try {
      if (!(await isApproved(sql)) || !mounted.current) return;
      const id = crypto.randomUUID();
      runId.current = id;
      onStart(sql);
      setOutcome(null);
      setCancelling(false);
      setCancelError(null);
      setStartedAt(Date.now());
      const finished = await execute(sql, id);
      runId.current = null;
      setStartedAt(null);
      setOutcome(finished);
      if (!mounted.current) report(finished);
      notify.current(finished.kind === "result" ? finished.result : null);
    } finally {
      busy.current = false;
    }
  };

  const cancel = async () => {
    const id = runId.current;
    if (!id) return;
    setCancelling(true);
    setCancelError(null);
    let failure: string | null = null;
    try {
      await db.cancel(id);
    } catch (error) {
      failure = errorToString(error);
    }
    // El pedido puede volver cuando ya corre otra consulta.
    if (id !== runId.current) return;
    setCancelling(false);
    setCancelError(failure);
  };

  return { run, cancel, startedAt, cancelling, cancelError, outcome };
}
