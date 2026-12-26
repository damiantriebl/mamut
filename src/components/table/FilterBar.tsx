import { X } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ColumnInfo, Filter, FilterOperator } from "@/types/database";
import { canApply, describeFilter, needsValue, OPERATOR_LABELS, OPERATORS } from "./filters";

interface FilterBarProps {
  columns: string[];
  columnInfo: ColumnInfo[];
  filters: Filter[];
  /** Muestra los campos para agregar otro filtro. */
  adding: boolean;
  onChange: (filters: Filter[]) => void;
}

const CONTROL = "h-8 text-xs md:text-xs";

export function FilterBar({ columns, columnInfo, filters, adding, onChange }: FilterBarProps) {
  if (!adding && filters.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
      {adding && (
        <NewFilter
          columns={columns}
          columnInfo={columnInfo}
          onAdd={(filter) => onChange([...filters, filter])}
        />
      )}
      {filters.map((filter, i) => {
        const label = describeFilter(filter);
        return (
          <Badge key={i} variant="secondary" className="max-w-xs gap-1 pr-1 font-normal">
            <span className="truncate" title={label}>
              {label}
            </span>
            <button
              type="button"
              aria-label={`Quitar filtro: ${label}`}
              title="Quitar filtro"
              className="shrink-0 rounded-sm p-0.5 hover:bg-background/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              onClick={() => onChange(filters.filter((_, j) => j !== i))}
            >
              <X className="h-3 w-3" aria-hidden />
            </button>
          </Badge>
        );
      })}
      {filters.length > 1 && (
        <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => onChange([])}>
          Quitar todos
        </Button>
      )}
    </div>
  );
}

interface NewFilterProps {
  columns: string[];
  columnInfo: ColumnInfo[];
  onAdd: (filter: Filter) => void;
}

function NewFilter({ columns, columnInfo, onAdd }: NewFilterProps) {
  const suggestionsId = useId();
  const [column, setColumn] = useState(columns[0]);
  const [operator, setOperator] = useState<FilterOperator>("=");
  const [value, setValue] = useState("");

  const info = columnInfo.find((c) => c.name === column);
  const suggestions = info?.enum_values ?? (info?.udt_name === "bool" ? ["true", "false"] : []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canApply(operator, value, info)) return;
    onAdd({ column, operator, value: needsValue(operator) ? value : "" });
    setValue("");
  };

  return (
    <form className="flex flex-wrap items-center gap-2" onSubmit={submit}>
      <Select value={column} onValueChange={setColumn}>
        <SelectTrigger aria-label="Columna" className={`${CONTROL} w-44 font-mono`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {columns.map((name) => (
            <SelectItem key={name} value={name} className="font-mono text-xs">
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select value={operator} onValueChange={(next) => setOperator(next as FilterOperator)}>
        <SelectTrigger aria-label="Condición" className={`${CONTROL} w-48`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {OPERATORS.map((option) => (
            <SelectItem key={option} value={option} className="text-xs">
              {OPERATOR_LABELS[option]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {needsValue(operator) && (
        <>
          <Input
            aria-label="Valor"
            className={`${CONTROL} w-48 font-mono`}
            placeholder={operator.endsWith("LIKE") ? "Por ejemplo: ana%" : "Valor"}
            autoComplete="off"
            spellCheck={false}
            list={suggestions.length ? suggestionsId : undefined}
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
          <datalist id={suggestionsId}>
            {suggestions.map((option) => (
              <option key={option} value={option} />
            ))}
          </datalist>
        </>
      )}
      <Button type="submit" size="sm" variant="secondary" disabled={!canApply(operator, value, info)}>
        Agregar filtro
      </Button>
    </form>
  );
}
