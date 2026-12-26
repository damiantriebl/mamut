import type { ReactNode } from "react";
import type { Environment } from "@/types/connection";
import type { RowValues } from "@/types/database";
import type { VectorColumn } from "@/types/vectors";

export interface HealthViewProps {
  column: VectorColumn;
  /** Versión instalada de pgvector. */
  extensionVersion: string;
  environment: Environment | null;
  /** Cambió algo en la base. El diagnóstico puede tardar: se avisa y decide el usuario. */
  refreshKey: number;
  /** Llamarla solo si `canOpenRow(key)`. */
  onOpenRow: (key: RowValues) => void;
  onOpenQuery: (sql: string, title?: string) => void;
  /** Se creó o se borró un índice: el explorador tiene que volver a leer la estructura. */
  onStructureChanged: () => void;
}

export function HealthView(_props: HealthViewProps): ReactNode {
  return null;
}
