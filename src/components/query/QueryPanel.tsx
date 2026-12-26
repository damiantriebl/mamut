import { History, Play, Square } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { useQueryHistory } from "@/hooks/useQueryHistory";
import type { Environment } from "@/types/connection";
import type { QueryResult } from "@/types/database";
import { formatDuration } from "@/utils/format";
import { QueryHistory } from "./QueryHistory";
import { QueryOutcome } from "./QueryOutcome";
import { SplitPane } from "./SplitPane";
import type { SqlEditorHandle } from "./SqlEditor";
import { useQueryRun } from "./useQueryRun";

// Monaco pesa varios megas: se carga al abrir la primera consulta, no al arrancar.
const SqlEditor = lazy(() => import("./SqlEditor").then((m) => ({ default: m.SqlEditor })));

export interface QueryPanelProps {
  sql: string;
  onSqlChange: (sql: string) => void;
  /** Identifica el historial de esta conexión. */
  connectionKey: string;
  environment: Environment | null;
  /** También se llama con `null` cuando falla: un error puede cambiar la transacción. */
  onExecuted: (result: QueryResult | null) => void;
}

export function QueryPanel({
  sql,
  onSqlChange,
  connectionKey,
  environment,
  onExecuted,
}: QueryPanelProps) {
  const editor = useRef<SqlEditorHandle>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  const [hasSelection, setHasSelection] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const history = useQueryHistory(connectionKey);
  const { run, cancel, startedAt, cancelling, cancelError, outcome } = useQueryRun({
    environment,
    onStart: history.save,
    onExecuted,
  });
  const running = startedAt !== null;

  const execute = () => {
    const selected = editor.current?.getSelectedText() ?? "";
    const query = selected.trim() ? selected : sql;
    if (query.trim()) void run(query);
  };

  /**
   * En la fase de captura, para que la tecla no llegue a Monaco (que agrega una
   * línea) ni a los atajos de la aplicación: una pulsación, una ejecución.
   */
  const handleKeyDown = (event: KeyboardEvent) => {
    // React también trae acá las teclas de los diálogos que abre el panel.
    if (!event.currentTarget.contains(event.target as Node)) return;
    const isRun =
      event.key === "Enter" &&
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      !event.altKey;
    if (!isRun) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) execute();
  };

  const toggleHistory = () => {
    if (!showHistory) history.reload();
    setShowHistory(!showHistory);
  };

  const closeHistory = () => {
    setShowHistory(false);
    historyButton.current?.focus();
  };

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col" onKeyDownCapture={handleKeyDown}>
        <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
          {/* Mientras corre no usa `disabled`: perdería el foco. */}
          <Button
            size="sm"
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
            title="Ctrl+Enter"
            disabled={!sql.trim()}
            aria-disabled={running}
            onClick={execute}
          >
            <Play aria-hidden />
            {hasSelection ? "Ejecutar selección" : "Ejecutar"}
          </Button>
          {running && (
            <>
              <Button size="sm" variant="outline" disabled={cancelling} onClick={cancel}>
                <Square aria-hidden />
                {cancelling ? "Cancelando…" : "Cancelar"}
              </Button>
              <Elapsed since={startedAt} />
            </>
          )}
          <Button
            ref={historyButton}
            size="sm"
            variant="ghost"
            className="ml-auto"
            aria-expanded={showHistory}
            onClick={toggleHistory}
          >
            <History aria-hidden />
            Historial
          </Button>
        </div>

        <SplitPane
          label="Alto del editor"
          top={
            <Suspense
              fallback={<p className="p-3 text-xs text-muted-foreground">Cargando el editor…</p>}
            >
              <SqlEditor
                ref={editor}
                sql={sql}
                onSqlChange={onSqlChange}
                onSelectionChange={setHasSelection}
              />
            </Suspense>
          }
          bottom={
            <div className="flex h-full min-h-0 flex-col">
              {cancelError && (
                <p
                  role="alert"
                  className="shrink-0 select-text whitespace-pre-wrap border-b px-3 py-2 text-xs text-red-400"
                >
                  {`No se pudo cancelar la consulta. Probá de nuevo.\n${cancelError}`}
                </p>
              )}
              <div className="min-h-0 flex-1">
                {outcome ? (
                  <QueryOutcome outcome={outcome} />
                ) : (
                  <p className="p-3 text-xs text-muted-foreground">
                    {running ? "Ejecutando la consulta…" : "El resultado aparece acá."}
                  </p>
                )}
              </div>
            </div>
          }
        />
      </div>

      {showHistory && (
        <QueryHistory
          entries={history.entries}
          onSelect={(query) => editor.current?.append(query)}
          onClear={history.clear}
          onClose={closeHistory}
        />
      )}
    </div>
  );
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, []);
  // De a décimas: los milisegundos sueltos solo hacen saltar el texto.
  const elapsed = Math.floor((now - since) / 100) * 100;
  return (
    <span role="timer" className="text-xs tabular-nums text-muted-foreground">
      {formatDuration(elapsed)}
    </span>
  );
}
