import type { ColumnInfo, RowValues } from "@/types/database";
import { hasDefault, isRequired, validateDraft } from "./columns";

/** `unset`: obligatoria y todavía sin completar. `default` no se manda. */
export type InsertMode = "unset" | "default" | "null" | "value";

export interface InsertField {
  mode: InsertMode;
  value: string;
}

export const initialField = (column: ColumnInfo): InsertField => ({
  mode: hasDefault(column) ? "default" : isRequired(column) ? "unset" : "null",
  value: "",
});

/** Opciones que ofrece cada columna, además de escribir un valor. */
export const insertModes = (column: ColumnInfo): InsertMode[] => [
  ...(hasDefault(column) ? (["default"] as const) : []),
  ...(column.is_nullable ? (["null"] as const) : []),
  "value",
];

export function fieldProblem(column: ColumnInfo, { mode, value }: InsertField): string | null {
  if (mode === "unset") return "Falta completar este campo.";
  return mode === "value" ? validateDraft(column, value) : null;
}

export const toRowValues = (
  columns: ColumnInfo[],
  fieldOf: (column: ColumnInfo) => InsertField,
): RowValues =>
  Object.fromEntries(
    columns.flatMap((column) => {
      const { mode, value } = fieldOf(column);
      return mode === "default" ? [] : [[column.name, mode === "null" ? null : value]];
    }),
  );
