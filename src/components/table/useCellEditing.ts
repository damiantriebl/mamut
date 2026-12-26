import { useState } from "react";
import { useWriteGuard } from "@/hooks/useWriteGuard";
import { db } from "@/services/database";
import type { Environment } from "@/types/connection";
import type { CellValue, ColumnInfo, RowValues, TableRef } from "@/types/database";
import { errorToString } from "@/utils/error";
import { fromDraft, isSameValue, toDraft, validateDraft } from "./columns";
import { describeValue, describeValues } from "./rowKey";

export interface Editing {
  /** Clave original: ubica la fila aunque la edición cambie la clave o la tabla se recargue. */
  key: RowValues;
  column: ColumnInfo;
  original: CellValue;
  /** Fuera del editor para que lo escrito sobreviva si la celda sale de pantalla. */
  draft: { current: string | null };
}

interface CellEditingOptions {
  table: TableRef;
  environment: Environment | null;
  onSaved: (key: RowValues, row: CellValue[]) => void;
  onMissing: () => void;
}

export function useCellEditing({ table, environment, onSaved, onMissing }: CellEditingOptions) {
  const guard = useWriteGuard(environment);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = (key: RowValues, column: ColumnInfo, original: CellValue) => {
    // Mientras se guarda, el editor sigue abierto: puede fallar y hay que poder corregir.
    if (busy) return;
    if (editing && editing.draft.current !== toDraft(editing.column, editing.original)) {
      return setError("Guardá o cancelá este cambio antes de editar otra celda.");
    }
    setError(null);
    setEditing({ key, column, original, draft: { current: toDraft(column, original) } });
  };

  const cancel = () => {
    setEditing(null);
    setError(null);
  };

  const save = async () => {
    if (!editing || busy) return;
    const { key, column, original, draft } = editing;
    if (draft.current === toDraft(column, original)) return cancel();
    const next = fromDraft(original, draft.current);
    const problem = validateDraft(column, next);
    if (problem) return setError(problem);
    if (isSameValue(column, original, next)) return cancel();

    setError(null);
    try {
      const accepted = await guard({
        title: `Modificar 1 fila de ${table.name}`,
        detail: [
          describeValues(key),
          "",
          `${column.name}: ${describeValue(original)}`,
          `→ ${describeValue(next)}`,
        ].join("\n"),
        confirmLabel: "Guardar",
      });
      if (!accepted) return;
      setBusy(true);
      const row = await db.updateRow(table, key, { [column.name]: next });
      setEditing(null);
      if (row) onSaved(key, row);
      else onMissing();
    } catch (reason) {
      setError(errorToString(reason));
    } finally {
      setBusy(false);
    }
  };

  return { editing, busy, error, start, cancel, save };
}
