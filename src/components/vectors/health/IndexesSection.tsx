import { useState } from "react";
import { Plus } from "lucide-react";
import { ErrorNotice } from "@/components/files/ErrorNotice";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { useWriteGuard } from "@/hooks/useWriteGuard";
import { db } from "@/services/database";
import type { Environment } from "@/types/connection";
import type { VectorColumn, VectorIndex, VectorTarget } from "@/types/vectors";
import { errorToString } from "@/utils/error";
import type { LoadedIndexes } from "../useVectorIndexes";
import { CreateVectorIndexDialog } from "./CreateVectorIndexDialog";
import { CreationProgress } from "./CreationProgress";
import { IndexRow } from "./IndexRow";
import { Section } from "./Section";
import type { IndexCreation } from "./useIndexCreation";

interface IndexesSectionProps {
  column: VectorColumn;
  target: VectorTarget;
  environment: Environment | null;
  indexes: LoadedIndexes;
  creation: IndexCreation;
  onOpenQuery: (sql: string, title?: string) => void;
  onMeasure: (index: VectorIndex) => void;
  onDropped: () => void;
}

export function IndexesSection({
  column,
  target,
  environment,
  indexes: { data, error, loading, retry, cancel },
  creation,
  onOpenQuery,
  onMeasure,
  onDropped,
}: IndexesSectionProps) {
  const guard = useWriteGuard(environment);
  const { addToast } = useToast();
  const [creating, setCreating] = useState(false);
  const [dropping, setDropping] = useState<string | null>(null);
  const [dropError, setDropError] = useState<string | null>(null);
  const canCreate = data !== undefined && data.options.length > 0;

  const drop = async (index: VectorIndex) => {
    setDropError(null);
    const accepted = await guard({
      title: `Borrar el índice ${index.name}`,
      description:
        "Las búsquedas que lo usan van a comparar todas las filas. Para volver a crearlo hace falta esta definición:",
      detail: index.definition,
      confirmLabel: "Borrar índice",
      destructive: true,
      always: true,
    });
    if (!accepted) return;
    setDropping(index.name);
    try {
      await db.dropIndex(index.schema, index.name);
      addToast({ type: "success", message: `Se borró el índice ${index.name}.` });
      onDropped();
    } catch (reason) {
      setDropError(`No se pudo borrar el índice ${index.name}.\n${errorToString(reason)}`);
    } finally {
      setDropping(null);
    }
  };

  return (
    <Section
      title="Índices"
      actions={
        canCreate && (
          <Button
            size="sm"
            variant="outline"
            disabled={creation.building}
            onClick={() => {
              creation.dismissFailure();
              setCreating(true);
            }}
          >
            <Plus aria-hidden />
            Crear índice
          </Button>
        )
      }
    >
      <div className="space-y-3">
        {error && (
          <ErrorNotice
            message={`No se pudieron leer los índices.\n${error}`}
            action={
              <Button size="sm" variant="outline" className="h-6 px-2" disabled={loading} onClick={retry}>
                Reintentar
              </Button>
            }
          />
        )}
        {!data && loading && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <p>Cargando…</p>
            <Button size="sm" variant="outline" className="h-6 px-2" onClick={cancel}>
              Cancelar
            </Button>
          </div>
        )}
        {data?.note && <p className="max-w-3xl text-xs text-muted-foreground">{data.note}</p>}
        {!creating && creation.building && (
          <div className="max-w-3xl rounded-md border p-3">
            <CreationProgress creation={creation} />
          </div>
        )}
        {!creation.building && creation.progressError && (
          <p className="text-xs text-amber-400">
            No se pudo saber si se está creando un índice. {creation.progressError}
          </p>
        )}
        {!creating && creation.failure && (
          <CreationFailure {...creation.failure} onDismiss={creation.dismissFailure} />
        )}
        {dropError && <ErrorNotice message={dropError} />}
        {data &&
          (data.indexes.length > 0 ? (
            <ul className="divide-y rounded-md border">
              {data.indexes.map((index) => (
                <IndexRow
                  key={index.name}
                  index={index}
                  columnType={column.type}
                  building={
                    creation.progress
                      ? creation.progress.index === index.name
                      : creation.building && !index.valid
                  }
                  dropping={dropping === index.name}
                  onDefinition={() => onOpenQuery(`${index.definition};`, index.name)}
                  onMeasure={() => onMeasure(index)}
                  onDrop={() => drop(index)}
                />
              ))}
            </ul>
          ) : (
            canCreate &&
            !creation.building && (
              <p className="max-w-3xl text-xs text-muted-foreground">
                No hay ninguno. Sin índice, cada búsqueda compara todas las filas: no pierde ninguna y
                alcanza si la tabla es chica, pero tarda más a medida que crece.
              </p>
            )
          ))}
      </div>
      {creating && data && (
        <CreateVectorIndexDialog
          target={target}
          columnType={column.type}
          indexes={data}
          environment={environment}
          creation={creation}
          onClose={() => setCreating(false)}
        />
      )}
    </Section>
  );
}

function CreationFailure({
  message,
  cancelled,
  onDismiss,
}: {
  message: string;
  cancelled: boolean;
  onDismiss: () => void;
}) {
  const dismiss = (
    <Button size="sm" variant="outline" className="h-6 px-2" onClick={onDismiss}>
      Entendido
    </Button>
  );
  return cancelled ? (
    <div role="status" className="flex items-center gap-2 text-xs">
      <p>Se canceló la creación del índice.</p>
      {dismiss}
    </div>
  ) : (
    <ErrorNotice message={`No se pudo crear el índice.\n${message}`} action={dismiss} />
  );
}
