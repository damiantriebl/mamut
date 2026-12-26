import { Filter as FilterIcon } from "lucide-react";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { Metric } from "@/types/vectors";
import { METRIC_HELP, METRIC_LABELS } from "../metrics";
import type { SearchOptions } from "./useVectorSearch";

/** Las que sirven para vectores: hamming y jaccard son para bits. */
export const SEARCH_METRICS: Metric[] = ["cosine", "l2", "inner_product", "l1"];
const LIMITS = [10, 25, 50, 100];

interface OptionsBarProps {
  options: SearchOptions;
  onChange: (options: Partial<SearchOptions>) => void;
  /** `false` hasta que se conocen las columnas para filtrar. */
  canFilter: boolean;
  filtering: boolean;
  onToggleFilters: () => void;
}

export function OptionsBar({
  options,
  onChange,
  canFilter,
  filtering,
  onToggleFilters,
}: OptionsBarProps) {
  const id = useId();
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b px-3 py-2">
      <div className="flex items-center gap-2">
        <Label htmlFor={`${id}-metric`} className="text-xs text-muted-foreground">
          Distancia
        </Label>
        <Select
          value={options.metric}
          onValueChange={(metric) => onChange({ metric: metric as Metric })}
        >
          <SelectTrigger
            id={`${id}-metric`}
            aria-describedby={`${id}-help`}
            className="h-8 w-40 text-xs"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SEARCH_METRICS.map((metric) => (
              <SelectItem key={metric} value={metric} className="text-xs">
                {METRIC_LABELS[metric]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex items-center gap-2">
        <Label htmlFor={`${id}-limit`} className="text-xs text-muted-foreground">
          Cantidad
        </Label>
        <Select
          value={String(options.limit)}
          onValueChange={(limit) => onChange({ limit: Number(limit) })}
        >
          <SelectTrigger id={`${id}-limit`} className="h-8 w-20 text-xs tabular-nums">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {LIMITS.map((limit) => (
              <SelectItem key={limit} value={String(limit)} className="text-xs tabular-nums">
                {limit}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex items-center gap-2">
        <Checkbox
          id={`${id}-compare`}
          aria-describedby={`${id}-compare-help`}
          checked={options.compare}
          onCheckedChange={(checked) => onChange({ compare: checked === true })}
        />
        <Label htmlFor={`${id}-compare`} className="text-xs font-normal">
          Comparar con la búsqueda exacta
        </Label>
      </div>
      <Button
        size="sm"
        variant={filtering ? "secondary" : "outline"}
        className="ml-auto"
        aria-expanded={filtering}
        disabled={!canFilter}
        onClick={onToggleFilters}
      >
        <FilterIcon aria-hidden />
        Filtrar
      </Button>
      <p className="basis-full text-xs text-muted-foreground">
        <span id={`${id}-help`}>{METRIC_HELP[options.metric]}</span>{" "}
        <span id={`${id}-compare-help`}>
          {options.compare && "La comparación recorre toda la tabla: con muchas filas puede tardar."}
        </span>
      </p>
    </div>
  );
}
