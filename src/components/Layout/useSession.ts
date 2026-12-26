import { useCallback, useEffect, useRef, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { useToast } from "@/components/Toast";
import { useWriteGuard } from "@/hooks/useWriteGuard";
import { db } from "@/services/database";
import type { ConnectionStatus } from "@/types/connection";
import type { QueryResult } from "@/types/database";
import { errorToString } from "@/utils/error";

/** Con varias sentencias juntas no llegan los tipos, y una puede ser un `DROP`. */
const onlyReads = (result: QueryResult | null) =>
  result?.query_type === "SELECT" && result.column_types.length > 0;

const LOST_TRANSACTION =
  "La transacción ya no estaba abierta: se cortó la conexión y sus cambios se descartaron. Lo que se haya guardado después sí quedó en la base.";
/** Es una consulta al motor, no a la base. */
const TRANSACTION_CHECK_MS = 1500;

/** Estado de la conexión mientras el área de trabajo está abierta. */
export function useSession(initial: ConnectionStatus, onDisconnected: () => void) {
  const { addToast } = useToast();
  const confirm = useConfirm();
  const guard = useWriteGuard(initial.environment);
  const [connected, setConnected] = useState(initial.connected);
  const [inTransaction, setInTransaction] = useState(initial.inTransaction);
  const [refreshKey, setRefreshKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const lastRead = useRef(0);

  const show = (status: ConnectionStatus) => {
    setConnected(status.connected);
    setInTransaction(status.inTransaction);
  };
  /** Estructura del explorador y datos de las tablas abiertas. */
  const refresh = () => setRefreshKey((key) => key + 1);

  const readStatus = useCallback(async (): Promise<ConnectionStatus | null> => {
    const read = ++lastRead.current;
    try {
      const status = await db.status();
      if (read === lastRead.current) show(status);
      return status;
    } catch (error) {
      addToast({
        type: "error",
        title: "No se pudo leer el estado de la conexión",
        message: errorToString(error),
      });
      return null;
    }
  }, [addToast]);

  const handleExecuted = useCallback(
    async (result: QueryResult | null) => {
      const status = await readStatus();
      if (onlyReads(result)) return;
      // Sin conexión, o con la transacción abortada por ese error, leer la estructura
      // solo daría más errores. Se vuelve a leer al reconectar o al revertir.
      const canRead = status?.connected && !(result === null && status.inTransaction);
      if (canRead) refresh();
    },
    [readStatus],
  );

  // La transacción se puede perder mientras se usa una tabla o el explorador, que no
  // pasan por acá. Si el encabezado no se entera, el próximo cambio parece reversible
  // y ya es definitivo.
  useEffect(() => {
    if (!inTransaction) return;
    const timer = setInterval(async () => {
      const read = ++lastRead.current;
      const status = await db.status().catch(() => null);
      if (!status || read !== lastRead.current) return;
      show(status);
      if (!status.inTransaction && status.connected) refresh();
    }, TRANSACTION_CHECK_MS);
    return () => clearInterval(timer);
  }, [inTransaction]);

  /** El archivo pudo traer su propio `BEGIN` y dejar una transacción abierta. */
  const handleImported = useCallback(async () => {
    const status = await readStatus();
    if (status?.connected) refresh();
  }, [readStatus]);

  /** Una acción por vez, para que un doble clic no la repita. */
  const run = async (failure: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      addToast({ type: "error", title: failure, message: errorToString(error) });
    } finally {
      setBusy(false);
    }
  };

  const commit = () =>
    run("No se confirmaron los cambios", async () => {
      const accepted = await guard({
        title: "Confirmar la transacción",
        description: "Los cambios quedan guardados y ya no se pueden revertir.",
        confirmLabel: "Confirmar cambios",
      });
      if (!accepted) return;

      // `COMMIT` no falla si la transacción se perdió con la conexión, ni si quedó
      // con un error (ahí PostgreSQL la revierte sin avisar). Hay que mirarlo antes
      // para no dar por guardado algo que se descartó.
      const status = await readStatus();
      if (!status) return;
      if (!status.inTransaction) {
        refresh();
        throw new Error(LOST_TRANSACTION);
      }
      try {
        await db.execute("SELECT 1");
        await db.execute("COMMIT");
      } catch (error) {
        const after = await readStatus();
        if (!after?.inTransaction) {
          refresh();
          throw error;
        }
        throw new Error(
          `Una sentencia anterior falló y PostgreSQL ya no deja confirmar: solo queda revertir.\n${errorToString(error)}`,
        );
      }
      await readStatus();
      refresh();
      addToast({ type: "success", message: "Cambios confirmados." });
    });

  const rollback = () =>
    run("No se revirtieron los cambios", async () => {
      // `ROLLBACK` sin transacción no falla: diría que revirtió algo que quedó guardado.
      const status = await readStatus();
      if (!status) return;
      if (!status.inTransaction) {
        refresh();
        throw new Error(LOST_TRANSACTION);
      }
      try {
        await db.execute("ROLLBACK");
      } finally {
        await readStatus();
        refresh();
      }
      addToast({ type: "info", message: "Cambios revertidos." });
    });

  const disconnect = () =>
    run("No se pudo desconectar", async () => {
      const accepted =
        !inTransaction ||
        (await confirm({
          title: "Hay una transacción abierta",
          description: "Si te desconectás, se pierden los cambios sin confirmar.",
          confirmLabel: "Desconectar igual",
          destructive: true,
        }));
      if (!accepted) return;
      await db.disconnect();
      onDisconnected();
    });

  /** Solo si el motor dice que no hay conexión: de los cortes se recupera él mismo. */
  const reconnect = async (profileId: string) => {
    show(await db.connectSaved(profileId));
    refresh();
  };

  return {
    connected,
    inTransaction,
    refreshKey,
    busy,
    handleExecuted,
    handleImported,
    commit,
    rollback,
    disconnect,
    reconnect,
  };
}
