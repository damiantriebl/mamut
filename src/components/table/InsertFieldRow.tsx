import { useId } from "react";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ColumnInfo } from "@/types/database";
import { editorKind, isRequired } from "./columns";
import { insertModes, type InsertField, type InsertMode } from "./insertFields";
import { ValueInput } from "./ValueInput";

const MODE_LABELS: Record<Exclude<InsertMode, "unset">, string> = {
  default: "Por defecto",
  null: "NULL",
  value: "Valor",
};

interface InsertFieldRowProps {
  index: number;
  column: ColumnInfo;
  field: InsertField;
  problem: string | null;
  onChange: (field: InsertField) => void;
}

function placeholderFor({ default_value }: ColumnInfo, mode: InsertMode) {
  if (mode === "default") {
    const isAutomatic = default_value === null || default_value.startsWith("nextval(");
    return isAutomatic ? "Automático" : `Por defecto: ${default_value}`;
  }
  return mode === "null" ? "NULL" : mode === "unset" ? "Obligatorio" : "Texto vacío";
}

export function InsertFieldRow({ index, column, field, problem, onChange }: InsertFieldRowProps) {
  const id = useId();
  const { mode, value } = field;

  return (
    <div
      data-field={index}
      className="grid grid-cols-[minmax(0,11rem)_minmax(0,1fr)_7.5rem] items-start gap-2"
    >
      <Label htmlFor={id} className="flex min-w-0 flex-col gap-1 pt-1" title={column.name}>
        <span className="truncate text-xs">
          {column.name}
          {isRequired(column) && <span className="text-red-400"> *</span>}
        </span>
        <span className="truncate font-mono text-[11px] font-normal text-muted-foreground">
          {column.data_type}
        </span>
      </Label>
      <div className="min-w-0">
        <ValueInput
          id={id}
          column={column}
          kind={editorKind(column, null)}
          value={mode === "value" ? value : null}
          placeholder={placeholderFor(column, mode)}
          onChange={(next) => onChange({ mode: "value", value: next })}
          aria-invalid={problem !== null}
          aria-describedby={problem ? `${id}-problem` : undefined}
        />
        {problem && (
          <p id={`${id}-problem`} className="mt-1 text-xs text-red-400">
            {problem}
          </p>
        )}
      </div>
      <Select
        value={mode === "unset" ? "" : mode}
        onValueChange={(next) => next !== "" && onChange({ mode: next as InsertMode, value })}
      >
        <SelectTrigger aria-label={`Qué guardar en ${column.name}`} className="h-8 px-2 text-xs">
          <SelectValue placeholder="Elegir" />
        </SelectTrigger>
        <SelectContent>
          {insertModes(column).map((option) => (
            <SelectItem key={option} value={option} className="text-xs">
              {MODE_LABELS[option as Exclude<InsertMode, "unset">]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
