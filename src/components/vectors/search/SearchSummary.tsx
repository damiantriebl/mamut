import { AlertTriangle, ArrowLeft, Check, Code2, Info } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { plural } from "@/utils/format";
import { METRIC_LABELS } from "../metrics";
import type { Statement } from "./summary";
import { describeOrigin, type FinishedSearch } from "./useVectorSearch";

interface SearchSummaryProps {
  search: FinishedSearch;
  statements: Statement[];
  /** A la que se vuelve; `null` si esta es la primera. */
  previous: FinishedSearch | null;
  /** El aviso de que hay otra en camino, con su botón para cancelarla. */
  pending: ReactNode;
  onBack: () => void;
  onOpenSql: () => void;
}

const TONES = {
  plain: { icon: Info, color: "text-muted-foreground" },
  good: { icon: Check, color: "text-emerald-400" },
  warning: { icon: AlertTriangle, color: "text-amber-400" },
};

export function SearchSummary({
  search,
  statements,
  previous,
  pending,
  onBack,
  onOpenSql,
}: SearchSummaryProps) {
  const { origin, options } = search;
  return (
    <div className="border-b px-3 py-2">
      <div className="flex items-center gap-2">
        {previous && (
          <Button
            size="sm"
            variant="outline"
            className="h-7 max-w-60 px-2"
            title={`Volver a las parecidas a ${describeOrigin(previous.origin)}`}
            onClick={onBack}
          >
            <ArrowLeft aria-hidden />
            <span className="truncate">Volver a {describeOrigin(previous.origin)}</span>
          </Button>
        )}
        <p className="min-w-0 truncate" title={origin.label ?? undefined}>
          Parecidas a <span className="font-semibold">{describeOrigin(origin)}</span>
          {origin.label && <span className="text-muted-foreground"> · {origin.label}</span>}
          <span className="text-muted-foreground"> · {METRIC_LABELS[options.metric]}</span>
        </p>
        <div className="ml-auto">
          {pending ?? (
            <p role="status" className="whitespace-nowrap text-xs text-muted-foreground">
              {plural(search.response.result.rows.length, "fila")}
            </p>
          )}
        </div>
        <Button size="sm" variant="outline" className="h-7 px-2" onClick={onOpenSql}>
          <Code2 aria-hidden />
          Ver SQL
        </Button>
      </div>
      <ul className="mt-1.5 max-h-28 space-y-1 overflow-y-auto text-xs">
        {statements.map(({ tone, text }) => {
          const { icon: Icon, color } = TONES[tone];
          return (
            <li key={text} className={cn("flex items-start gap-1.5", color)}>
              <Icon className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
              <span className="min-w-0 select-text break-words">{text}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
