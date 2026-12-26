import { useEffect, useMemo, useState } from "react";
import { db } from "@/services/database";
import type { Environment } from "@/types/connection";
import type { RowValues } from "@/types/database";
import type { VectorColumn, VectorQuality, VectorTarget } from "@/types/vectors";
import { useVectorIndexes } from "../useVectorIndexes";
import { DataSection } from "./DataSection";
import { findProblems } from "./findings";
import { FindingsSection } from "./FindingsSection";
import { IndexesSection } from "./IndexesSection";
import { RecallSection, type RecallChoice } from "./RecallSection";
import { useIndexCreation } from "./useIndexCreation";
import { useRun } from "./useRun";

export interface HealthViewProps {
  connectionKey: string;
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

export function HealthView({
  connectionKey,
  column,
  environment,
  refreshKey,
  onOpenRow,
  onOpenQuery,
  onStructureChanged,
}: HealthViewProps) {
  const isBits = column.type === "bit";
  const { schema, name } = column.table;
  // `column` cambia con las estadísticas y los índices: nada de eso obliga a analizar de nuevo.
  const target = useMemo<VectorTarget>(
    () => ({ table: { schema, name }, column: column.column }),
    [schema, name, column.column],
  );

  // Crear o borrar un índice acá también sube `refreshKey`, pero no toca los datos.
  const [ownChanges, setOwnChanges] = useState(0);
  const dataVersion = refreshKey - ownChanges;

  const analysis = useRun<{ quality: VectorQuality; version: number }>();
  const { start } = analysis;
  const analyze = () =>
    start(async (runId) => ({
      quality: await db.vectorQuality(target, runId),
      version: dataVersion,
    }));
  useEffect(() => {
    if (!isBits) void analyze();
  }, [target, isBits]);
  const quality = analysis.data?.quality ?? null;

  const indexes = useVectorIndexes(target, String(refreshKey));
  const structureChanged = () => {
    setOwnChanges((n) => n + 1);
    indexes.retry();
    onStructureChanged();
  };
  const creation = useIndexCreation({
    connectionKey,
    target,
    enabled: column.relation !== "view",
    version: refreshKey,
    onCreated: structureChanged,
    onSettled: indexes.retry,
  });

  const [choice, setChoice] = useState<RecallChoice | null>(null);
  const usable = indexes.data?.indexes.filter((index) => index.valid) ?? [];
  const isGone =
    choice !== null && indexes.data !== null && !usable.some(({ name }) => name === choice.name);
  // Si no, otro índice que se cree con ese nombre se llevaría el foco.
  useEffect(() => {
    if (isGone) setChoice(null);
  }, [isGone]);

  const pending = [
    creation.building && "Se está creando un índice.",
    !quality && (analysis.running ? "Falta terminar de analizar los datos." : "Falta analizar los datos."),
    !indexes.data && (indexes.loading ? "Falta leer los índices." : "No se pudieron leer los índices."),
  ].filter(Boolean);

  return (
    <div className="h-full overflow-y-auto">
      {!isBits && (
        <>
          <FindingsSection
            findings={findProblems({
              column,
              quality,
              indexes: indexes.data ?? null,
              building: creation.building,
            })}
            pending={pending.join(" ") || null}
          />
          <DataSection
            run={analysis}
            quality={quality}
            stale={analysis.data !== null && dataVersion > analysis.data.version}
            onAnalyze={analyze}
            onOpenRow={onOpenRow}
          />
        </>
      )}
      <IndexesSection
        column={column}
        target={target}
        environment={environment}
        indexes={indexes}
        creation={creation}
        onOpenQuery={onOpenQuery}
        onMeasure={(index) =>
          setChoice((current) => ({ name: index.name, focus: (current?.focus ?? 0) + 1 }))
        }
        onDropped={structureChanged}
      />
      {usable.length > 0 && (
        <RecallSection
          target={target}
          indexes={usable}
          choice={choice}
          onChoose={setChoice}
          rows={quality?.total ?? column.row_count}
          dataVersion={dataVersion}
        />
      )}
    </div>
  );
}
