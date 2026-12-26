import { Download } from "lucide-react";
import { useState } from "react";
import { ExportDialog } from "@/components/files/ExportDialog";
import { DataGrid } from "@/components/table/DataGrid";
import { Button } from "@/components/ui/button";
import type { QueryResult } from "@/types/database";
import { formatDuration, formatNumber, plural } from "@/utils/format";
import type { Outcome } from "./useQueryRun";

const affected = (n: number) => plural(n, "fila afectada", "filas afectadas");

export function QueryOutcome({ outcome }: { outcome: Outcome }) {
  switch (outcome.kind) {
    case "result":
      return <Result result={outcome.result} />;
    case "cancelled":
      return (
        <p role="status" className="select-text whitespace-pre-wrap p-3 text-sm text-amber-400">
          {outcome.message}
        </p>
      );
    case "error":
      return (
        <pre
          role="alert"
          tabIndex={0}
          className="h-full select-text overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-xs text-red-400 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {outcome.message}
        </pre>
      );
  }
}

function Result({ result }: { result: QueryResult }) {
  const [exporting, setExporting] = useState(false);
  const duration = formatDuration(result.execution_time_ms);

  if (result.columns.length === 0) {
    return (
      <p role="status" className="p-3 text-sm">
        <span className="font-mono">{result.query_type}</span>
        {` · ${affected(result.rows_affected)} · ${duration}`}
      </p>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5">
        <p role="status" className="text-xs text-muted-foreground">
          {[
            plural(result.row_count, "fila"),
            result.rows_affected > 0 && affected(result.rows_affected),
            duration,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setExporting(true)}>
          <Download aria-hidden />
          Exportar
        </Button>
      </div>
      {result.truncated && (
        <p className="shrink-0 border-b bg-amber-500/10 px-3 py-1.5 text-xs text-amber-400">
          Se muestran las primeras {formatNumber(result.rows.length)} filas de{" "}
          {formatNumber(result.row_count)}. Exportar guarda solo estas: para ver otras, filtrá la
          consulta o usá LIMIT y OFFSET.
        </p>
      )}
      <div className="min-h-0 flex-1">
        <DataGrid
          columns={result.columns}
          columnTypes={result.column_types}
          rows={result.rows}
          emptyMessage="La consulta no devolvió filas."
        />
      </div>
      <ExportDialog
        open={exporting}
        onOpenChange={setExporting}
        source={{ kind: "result", result }}
      />
    </div>
  );
}
