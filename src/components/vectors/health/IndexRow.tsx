import { AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { VectorIndex, VectorType } from "@/types/vectors";
import { formatBytes, formatNumber, plural } from "@/utils/format";
import { METRIC_LABELS } from "../metrics";
import { DEFAULTS, PARAMETERS } from "./indexDraft";

const parameters = (index: VectorIndex) =>
  PARAMETERS[index.method].map((name) => {
    const value = index[name];
    return `${name} ${value === null ? `${DEFAULTS[name]} (por defecto)` : formatNumber(value)}`;
  });

interface IndexRowProps {
  index: VectorIndex;
  columnType: VectorType;
  /** Es el que se está creando: que todavía no valga es lo normal. */
  building: boolean;
  dropping: boolean;
  onDefinition: () => void;
  onMeasure: () => void;
  onDrop: () => void;
}

export function IndexRow({
  index,
  columnType,
  building,
  dropping,
  onDefinition,
  onMeasure,
  onDrop,
}: IndexRowProps) {
  const facts = [
    ...parameters(index),
    formatBytes(index.size_bytes),
    index.scans === 0 ? "nunca se usó" : `se usó ${plural(index.scans, "vez", "veces")}`,
  ];
  const actions = [
    { label: "Ver definición", onClick: onDefinition, disabled: false },
    ...(index.valid ? [{ label: "Medir aciertos…", onClick: onMeasure, disabled: dropping }] : []),
    { label: dropping ? "Borrando…" : "Borrar…", onClick: onDrop, disabled: dropping || building },
  ];
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-1 px-3 py-2">
      <div className="min-w-0 flex-1 basis-72 space-y-0.5">
        <p className="break-words font-mono text-xs font-semibold">{index.name}</p>
        <p className="text-xs">
          {index.method} · {METRIC_LABELS[index.metric]}
          {index.stored_as !== columnType && ` · guardado como ${index.stored_as}`}
        </p>
        <p className="text-xs tabular-nums text-muted-foreground">{facts.join(" · ")}</p>
        {index.predicate && (
          <p className="break-words text-xs text-muted-foreground">
            Solo para las filas con <code className="font-mono">{index.predicate}</code>
          </p>
        )}
        {!index.valid &&
          (building ? (
            <p className="text-xs text-muted-foreground">Se está creando.</p>
          ) : (
            <p className="flex items-center gap-1 text-xs text-red-400">
              <AlertCircle aria-hidden className="h-3.5 w-3.5 shrink-0" />
              Quedó a medio crear: ninguna búsqueda lo usa.
            </p>
          ))}
      </div>
      <div className="flex shrink-0 gap-1">
        {actions.map(({ label, onClick, disabled }) => (
          <Button
            key={label}
            size="sm"
            variant="ghost"
            className="h-7 px-2"
            aria-label={`${label.replace("…", "")}: ${index.name}`}
            disabled={disabled}
            onClick={onClick}
          >
            {label}
          </Button>
        ))}
      </div>
    </li>
  );
}
