import { useCallback } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import type { Environment } from "@/types/connection";

interface WriteAction {
  /** Por ejemplo "Borrar 1 fila de clientes". */
  title: string;
  description?: string;
  /** El SQL o los valores que se van a escribir. */
  detail?: string;
  confirmLabel: string;
  destructive?: boolean;
  /** Pregunta en cualquier entorno, no solo en producción. */
  always?: boolean;
}

/**
 * Hay que esperar su respuesta antes de cada escritura. Pregunta siempre en producción, y
 * también si la conexión no se guardó: sin entorno, no se sabe si es producción.
 */
export function useWriteGuard(environment: Environment | null) {
  const confirm = useConfirm();
  const warning =
    environment === "production"
      ? "Estás conectado a PRODUCCIÓN."
      : environment === null
        ? "Esta conexión no está guardada, así que no se sabe si es producción."
        : null;

  return useCallback(
    async ({ always, description, ...action }: WriteAction): Promise<boolean> => {
      if (!warning && !always) return true;
      return confirm({
        ...action,
        description: [warning, description].filter(Boolean).join("\n") || undefined,
      });
    },
    [confirm, warning],
  );
}
