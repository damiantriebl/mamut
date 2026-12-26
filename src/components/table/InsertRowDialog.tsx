import { useRef, useState, type FormEvent } from "react";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useWriteGuard } from "@/hooks/useWriteGuard";
import { db } from "@/services/database";
import type { Environment } from "@/types/connection";
import type { ColumnInfo, TableRef } from "@/types/database";
import { errorToString } from "@/utils/error";
import { isWritable } from "./columns";
import { fieldProblem, initialField, toRowValues, type InsertField } from "./insertFields";
import { InsertFieldRow } from "./InsertFieldRow";
import { describeValues } from "./rowKey";

interface InsertRowDialogProps {
  table: TableRef;
  columns: ColumnInfo[];
  environment: Environment | null;
  onClose: () => void;
  onInserted: () => void;
}

export function InsertRowDialog({
  table,
  columns,
  environment,
  onClose,
  onInserted,
}: InsertRowDialogProps) {
  const guard = useWriteGuard(environment);
  const { addToast } = useToast();
  const form = useRef<HTMLFormElement>(null);
  const writable = columns.filter(isWritable);
  const automatic = columns.filter((column) => !isWritable(column));

  // Solo los campos tocados: las columnas pueden cambiar si la tabla se recarga mientras tanto.
  const [touched, setTouched] = useState<Record<string, InsertField>>({});
  const fieldOf = (column: ColumnInfo) => touched[column.name] ?? initialField(column);
  // Los avisos aparecen al intentar insertar, no mientras se completa por primera vez.
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setSubmitted(true);
    setError(null);
    const invalid = writable.findIndex((column) => fieldProblem(column, fieldOf(column)));
    if (invalid >= 0) {
      const field = form.current?.querySelector(`[data-field="${invalid}"]`);
      field?.querySelector<HTMLElement>("input, textarea, button")?.focus();
      return;
    }

    const values = toRowValues(writable, fieldOf);
    try {
      const accepted = await guard({
        title: `Insertar 1 fila en ${table.name}`,
        detail: describeValues(values) || "Todos los valores por defecto",
        confirmLabel: "Insertar",
      });
      if (!accepted) return;
      setBusy(true);
      const row = await db.insertRow(table, values);
      addToast(
        row
          ? { type: "success", message: `Se insertó 1 fila en ${table.name}.` }
          : {
              type: "warning",
              title: "No se insertó la fila",
              message: "Un trigger o una regla de la tabla la descartó.",
            },
      );
      onInserted();
    } catch (reason) {
      setError(errorToString(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    // Mientras se inserta no se cierra: si falla, el error tiene que verse acá.
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className="max-h-[85vh] max-w-2xl grid-rows-[auto_minmax(0,1fr)]"
        // Un clic afuera, o en un aviso que quedó encima, no tiene que borrar lo escrito.
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>Insertar fila en {table.name}</DialogTitle>
          <DialogDescription>
            Los campos con * son obligatorios.
            {automatic.length > 0 &&
              ` Se completan solas: ${automatic.map((column) => column.name).join(", ")}.`}
          </DialogDescription>
        </DialogHeader>
        <form ref={form} noValidate onSubmit={submit} className="flex min-h-0 flex-col gap-4">
          <fieldset disabled={busy} className="min-h-0 flex-1 overflow-y-auto">
            <div className="flex flex-col gap-2 p-1">
              {writable.map((column, i) => (
                <InsertFieldRow
                  key={column.name}
                  index={i}
                  column={column}
                  field={fieldOf(column)}
                  problem={submitted ? fieldProblem(column, fieldOf(column)) : null}
                  onChange={(field) =>
                    setTouched((current) => ({ ...current, [column.name]: field }))
                  }
                />
              ))}
            </div>
          </fieldset>
          {error && (
            <p
              role="alert"
              className="max-h-32 overflow-y-auto whitespace-pre-line break-words rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-400"
            >
              No se pudo insertar la fila. {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" size="sm" disabled={busy}>
              {busy ? "Insertando…" : "Insertar"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
