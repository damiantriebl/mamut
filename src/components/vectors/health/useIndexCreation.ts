import { useEffect, useRef, useState } from "react";
import { useToast } from "@/components/Toast";
import { db } from "@/services/database";
import type { CreateVectorIndex, IndexProgress, VectorTarget } from "@/types/vectors";
import { errorToString, isCancellation } from "@/utils/error";
import { useCancel } from "./useCancel";

interface Creation {
  name: string;
  runId: string;
}

const POLL_MS = 1000;

/**
 * Crear un índice puede llevar una hora: cerrar la pestaña no lo corta. Al volver a
 * abrirla, esto permite ver cuál es y cancelarlo.
 */
const inCourse = new Map<string, Creation>();

interface IndexCreationOptions {
  /** Otra base puede tener una tabla con el mismo nombre. */
  connectionKey: string;
  target: VectorTarget;
  /** Las vistas no tienen índices. */
  enabled: boolean;
  version: number;
  onCreated: () => void;
  /** Terminó sin crear nada, o terminó uno que no empezó esta pestaña. */
  onSettled: () => void;
}

export type IndexCreation = ReturnType<typeof useIndexCreation>;

export function useIndexCreation({
  connectionKey,
  target,
  enabled,
  version,
  onCreated,
  onSettled,
}: IndexCreationOptions) {
  const { addToast } = useToast();
  const key = JSON.stringify([
    connectionKey,
    target.table.schema,
    target.table.name,
    target.column,
  ]);
  const [creation, setCreation] = useState(() => inCourse.get(key) ?? null);
  const [progress, setProgress] = useState<IndexProgress | null>(null);
  const [progressError, setProgressError] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ message: string; cancelled: boolean } | null>(null);
  const cancellation = useCancel(creation?.runId ?? null);

  // Se avisa aunque la pestaña ya no esté: la base cambió igual.
  const notify = useRef({ onCreated, onSettled });
  notify.current = { onCreated, onSettled };
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const runId = creation?.runId;
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    // Pudo terminar entre que se abrió la pestaña y la primera respuesta.
    let seen = runId !== undefined;
    const read = async () => {
      let next: IndexProgress | null = null;
      let error: string | null = null;
      try {
        next = await db.vectorIndexProgress(target);
      } catch (reason) {
        error = errorToString(reason);
      }
      if (!live) return;
      setProgress(next);
      setProgressError(error);
      const own = inCourse.get(key) ?? null;
      if (own || next) {
        seen = true;
        timer = setTimeout(read, POLL_MS);
      } else if (seen) {
        setCreation(null);
        notify.current.onSettled();
      }
    };
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [enabled, key, target, runId, version]);

  const start = async (options: CreateVectorIndex): Promise<boolean> => {
    const run = { name: options.name, runId: crypto.randomUUID() };
    inCourse.set(key, run);
    setCreation(run);
    setProgress(null);
    setFailure(null);
    const finish = () => {
      inCourse.delete(key);
      setCreation(null);
      setProgress(null);
    };
    try {
      await db.createVectorIndex(options, run.runId);
      finish();
      addToast({ type: "success", message: `Se creó el índice ${options.name}.` });
      notify.current.onCreated();
      return true;
    } catch (reason) {
      const message = errorToString(reason);
      const cancelled = isCancellation(message);
      finish();
      setFailure({ message, cancelled });
      if (!mounted.current && !cancelled) {
        addToast({
          type: "error",
          title: `No se pudo crear el índice ${options.name}`,
          message,
          duration: 0,
        });
      }
      notify.current.onSettled();
      return false;
    }
  };

  return {
    /** La que se pidió desde esta vista; `null` si no hay o la pidió otro. */
    creation,
    building: creation !== null || progress !== null,
    progress,
    progressError,
    failure,
    dismissFailure: () => setFailure(null),
    start,
    ...cancellation,
  };
}
