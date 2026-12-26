import { useEffect, useId, useRef } from "react";
import { Copy } from "lucide-react";
import { ErrorNotice } from "@/components/files/ErrorNotice";
import LoadingSpinner from "@/components/LoadingSpinner";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { db } from "@/services/database";
import type { RecallReport, VectorIndex, VectorTarget } from "@/types/vectors";
import { errorToString } from "@/utils/error";
import { formatNumber, plural } from "@/utils/format";
import { HUGE_TABLE } from "./findings";
import { advise, currentValue, listsOf, NEAREST, SEARCHES, valuesToTry } from "./recall";
import { RecallChart } from "./RecallChart";
import { Section } from "./Section";
import { useRun } from "./useRun";
import { formatMs, formatPercent } from "./words";

/** `focus` crece cada vez que se llega desde un índice, para llevar el foco hasta acá. */
export interface RecallChoice {
  name: string;
  focus: number;
}

interface RecallSectionProps {
  target: VectorTarget;
  /** Los que se pueden usar: al menos uno. */
  indexes: VectorIndex[];
  choice: RecallChoice | null;
  onChoose: (choice: RecallChoice) => void;
  rows: number | null;
  /** Cambia cuando cambian los datos: lo medido antes puede no valer. */
  dataVersion: number;
}

export function RecallSection({
  target,
  indexes,
  choice,
  onChoose,
  rows,
  dataVersion,
}: RecallSectionProps) {
  const id = useId();
  const index = indexes.find((i) => i.name === choice?.name) ?? indexes[0];
  return (
    <Section title="Aciertos del índice">
      <div className="space-y-3">
        <p className="max-w-3xl text-xs text-muted-foreground">
          Un índice busca rápido porque no mira todo, y a veces se pierde alguna fila cercana. Esto
          hace {SEARCHES} búsquedas con el índice y sin él, y cuenta cuántas de las {NEAREST} más
          cercanas encuentra.
        </p>
        {indexes.length > 1 && (
          <div className="flex items-center gap-2">
            <Label htmlFor={id} className="text-xs">
              Índice
            </Label>
            <Select value={index.name} onValueChange={(name) => onChoose({ name, focus: 0 })}>
              <SelectTrigger id={id} className="h-8 w-auto max-w-full gap-2 font-mono text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {indexes.map(({ name }) => (
                  <SelectItem key={name} value={name} className="font-mono text-xs">
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <Measurement
          key={index.name}
          target={target}
          index={index}
          focus={choice?.focus ?? 0}
          rows={rows}
          dataVersion={dataVersion}
        />
      </div>
    </Section>
  );
}

interface MeasurementProps {
  target: VectorTarget;
  index: VectorIndex;
  focus: number;
  rows: number | null;
  dataVersion: number;
}

function Measurement({ target, index, focus, rows, dataVersion }: MeasurementProps) {
  const run = useRun<{ report: RecallReport; version: number }>();
  const { report, version } = run.data ?? { report: null, version: dataVersion };
  const slow = rows === null || rows >= HUGE_TABLE;
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focus > 0) button.current?.focus();
  }, [focus]);

  // Aparece debajo del botón, que suele estar al final de lo que se ve.
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (report) result.current?.scrollIntoView({ block: "nearest" });
  }, [report]);

  const measure = () =>
    run.start(async (runId) => ({
      report: await db.vectorRecall(
        {
          target,
          index_schema: index.schema,
          index_name: index.name,
          k: NEAREST,
          queries: SEARCHES,
          values: valuesToTry(index, report && currentValue(report, index)),
        },
        runId,
      ),
      version: dataVersion,
    }));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {run.running ? (
          <>
            <Button
              ref={button}
              size="sm"
              variant="outline"
              disabled={run.cancelling}
              onClick={run.cancel}
            >
              {run.cancelling ? "Cancelando…" : "Cancelar medición"}
            </Button>
            <LoadingSpinner size="sm" text="Midiendo…" />
          </>
        ) : (
          <Button ref={button} size="sm" variant="outline" onClick={measure}>
            {report ? "Medir de nuevo" : "Medir aciertos"}
          </Button>
        )}
        <p className={cn("text-xs", slow ? "text-amber-400" : "text-muted-foreground")}>
          Cada búsqueda sin índice recorre la tabla entera
          {rows !== null && ` (${plural(rows, "fila")})`}.
          {slow && " Puede tardar varios minutos y cargar el servidor."}
        </p>
      </div>
      {run.error && <ErrorNotice message={`No se pudieron medir los aciertos.\n${run.error}`} />}
      {run.cancelError && (
        <ErrorNotice message={`No se pudo cancelar la medición.\n${run.cancelError}`} />
      )}
      {run.cancelled && (
        <p role="status" className="text-xs text-muted-foreground">
          Cancelaste la medición{report ? ". Lo que se ve es de la anterior" : ""}.
        </p>
      )}
      {report && dataVersion > version && !run.running && (
        <p role="status" className="text-xs text-amber-400">
          La base cambió después de esta medición: los números pueden ser otros.
        </p>
      )}
      {report && (
        <div ref={result} className={cn("scroll-mb-3", run.running && "opacity-60")}>
          <Report report={report} index={index} />
        </div>
      )}
    </div>
  );
}

function Report({ report, index }: { report: RecallReport; index: VectorIndex }) {
  const { addToast } = useToast();
  const advice = advise(report, index);
  const points = [...report.points].sort((a, b) => a.value - b.value);
  const inUse = currentValue(report, index);

  const copy = async (sql: string) => {
    try {
      await navigator.clipboard.writeText(sql);
      addToast({ type: "success", message: "Se copió el SET." });
    } catch (reason) {
      addToast({ type: "error", title: "No se pudo copiar", message: errorToString(reason) });
    }
  };

  return (
    <div className="space-y-3">
      <div className="max-w-3xl space-y-1">
        <p role="status">{advice.text}</p>
        <p className="text-xs text-muted-foreground">
          Los valores son de <code className="font-mono">{report.parameter}</code>:{" "}
          {index.method === "hnsw"
            ? "cuántas filas candidatas junta cada búsqueda."
            : `cuántos de los ${plural(listsOf(index), "grupo")} del índice mira cada búsqueda.`}{" "}
          Con más, acierta más y tarda más.
        </p>
      </div>
      {advice.sql && (
        <div className="max-w-3xl space-y-1">
          <div className="flex w-fit max-w-full items-center gap-2 rounded-md border bg-muted/40 py-1 pl-3 pr-1">
            <code className="min-w-0 select-text break-words font-mono text-xs">{advice.sql}</code>
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7"
              aria-label="Copiar el SET"
              title="Copiar el SET"
              onClick={() => copy(advice.sql!)}
            >
              <Copy aria-hidden />
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Vale solo para la conexión que lo ejecuta: ponelo en tu aplicación, antes de buscar.
          </p>
        </div>
      )}
      {points.length > 0 && (
        <div className="flex flex-wrap items-start gap-x-8 gap-y-3">
          {points.length > 1 && (
            <div className="w-[440px] max-w-full">
              <RecallChart
                parameter={report.parameter}
                points={points}
                inUse={inUse}
                recommended={advice.value}
              />
            </div>
          )}
          <table className="text-xs tabular-nums">
            <caption className="pb-1 text-left text-muted-foreground">
              Promedio de {plural(report.queries, "búsqueda")}, {NEAREST} filas cada una
            </caption>
            <thead className="text-muted-foreground">
              <tr className="border-b">
                <th className="py-1 pr-6 text-left font-mono font-medium">{report.parameter}</th>
                <th className="py-1 pr-6 text-right font-medium">Aciertos</th>
                <th className="py-1 pr-6 text-right font-medium">Tiempo</th>
                <th className="py-1 text-left font-medium">
                  <span className="sr-only">Notas</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {points.map((point) => (
                <tr key={point.value} className="border-b">
                  <td className="py-1 pr-6">{formatNumber(point.value)}</td>
                  <td className="py-1 pr-6 text-right">{formatPercent(point.recall)}</td>
                  <td className="py-1 pr-6 text-right">{formatMs(point.average_ms)}</td>
                  <td className="py-1">
                    {[
                      point.value === inUse && "el de hoy",
                      point.value === advice.value && "recomendado",
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  </td>
                </tr>
              ))}
              <tr>
                <td className="py-1 pr-6">sin índice</td>
                <td className="py-1 pr-6 text-right">{formatPercent(1)}</td>
                <td className="py-1 pr-6 text-right">{formatMs(report.exact_ms)}</td>
                <td />
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
