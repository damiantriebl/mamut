import { Filter as FilterIcon } from "lucide-react";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ColumnInfo } from "@/types/database";
import type { MapMethod } from "@/types/vectors";
import { formatNumber } from "@/utils/format";
import { colorColumns, labelColumns, SAMPLES, type MapOptions } from "./options";

interface MapToolbarProps {
  columns: ColumnInfo[];
  options: MapOptions;
  filtering: boolean;
  onChange: (changes: Partial<MapOptions>) => void;
  onToggleFilters: () => void;
}

const METHODS: { value: MapMethod; label: string; help: string }[] = [
  {
    value: "groups",
    label: "Grupos",
    help: "Junta las filas parecidas (t-SNE). Es la mejor para descubrir grupos.",
  },
  {
    value: "linear",
    label: "Lineal",
    help: "Muestra los dos ejes en los que más varían los datos (PCA). Respeta mejor las distancias grandes.",
  },
];

export function MapToolbar({
  columns,
  options,
  filtering,
  onChange,
  onToggleFilters,
}: MapToolbarProps) {
  const sampleId = useId();
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2">
      <ColumnSelect
        label="Color"
        columns={colorColumns(columns)}
        value={options.color}
        none="Sin color"
        onChange={(color) => onChange({ color })}
      />
      <ColumnSelect
        label="Texto"
        columns={labelColumns(columns)}
        value={options.label}
        none="Sin texto"
        onChange={(label) => onChange({ label })}
      />
      <div className="flex items-center gap-1.5">
        <Label htmlFor={sampleId} className="text-xs text-muted-foreground">
          Muestra
        </Label>
        <Select
          value={String(options.sample)}
          onValueChange={(sample) => onChange({ sample: Number(sample) })}
        >
          <SelectTrigger id={sampleId} className="h-8 w-20 text-xs tabular-nums">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SAMPLES.map((size) => (
              <SelectItem key={size} value={String(size)} className="text-xs tabular-nums">
                {formatNumber(size)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div role="group" aria-label="Cómo ubicar los puntos" className="flex rounded-md border p-0.5">
        {METHODS.map(({ value, label, help }) => (
          <Button
            key={value}
            size="sm"
            variant={value === options.method ? "secondary" : "ghost"}
            className="h-6 px-2.5"
            aria-pressed={value === options.method}
            title={help}
            onClick={() => onChange({ method: value })}
          >
            {label}
          </Button>
        ))}
      </div>
      <Button
        size="sm"
        variant={filtering ? "secondary" : "outline"}
        className="ml-auto"
        aria-expanded={filtering}
        onClick={onToggleFilters}
      >
        <FilterIcon aria-hidden />
        Filtrar
      </Button>
    </div>
  );
}

interface ColumnSelectProps {
  label: string;
  columns: ColumnInfo[];
  value: string | null;
  /** Opción para no usar ninguna. */
  none: string;
  onChange: (column: string | null) => void;
}

/** El prefijo evita que una columna se confunda con la opción de no usar ninguna. */
const NONE = "none";
const PREFIX = "column:";

function ColumnSelect({ label, columns, value, none, onChange }: ColumnSelectProps) {
  const id = useId();
  return (
    <div className="flex items-center gap-1.5">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </Label>
      <Select
        value={value === null ? NONE : PREFIX + value}
        onValueChange={(next) => onChange(next === NONE ? null : next.slice(PREFIX.length))}
      >
        <SelectTrigger id={id} className="h-8 w-28 text-xs xl:w-40">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE} className="text-xs text-muted-foreground">
            {none}
          </SelectItem>
          {columns.map(({ name }) => (
            <SelectItem key={name} value={PREFIX + name} className="font-mono text-xs">
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
