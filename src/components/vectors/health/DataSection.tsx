import type { ReactNode } from "react";
import { ErrorNotice } from "@/components/files/ErrorNotice";
import { Button } from "@/components/ui/button";
import LoadingSpinner from "@/components/LoadingSpinner";
import { cn } from "@/lib/utils";
import type { RowValues } from "@/types/database";
import type { VectorQuality } from "@/types/vectors";
import { formatNumber, plural } from "@/utils/format";
import { canOpenRow, describeKey } from "../rows";
import { sameLength } from "./findings";
import { NormHistogram } from "./NormHistogram";
import { Section } from "./Section";
import type { Run } from "./useRun";
import { formatNorm, formatPercent } from "./words";

interface DataSectionProps {
  run: Omit<Run<unknown>, "start">;
  quality: VectorQuality | null;
  /** La base cambió después de analizarla. */
  stale: boolean;
  onAnalyze: () => void;
  onOpenRow: (key: RowValues) => void;
}

export function DataSection({ run, quality, stale, onAnalyze, onOpenRow }: DataSectionProps) {
  return (
    <Section
      title="Datos"
      actions={
        run.running ? (
          <>
            <LoadingSpinner
              size="sm"
              text={quality ? "Analizando de nuevo…" : "Analizando los vectores…"}
            />
            <Button size="sm" variant="outline" disabled={run.cancelling} onClick={run.cancel}>
              {run.cancelling ? "Cancelando…" : "Cancelar análisis"}
            </Button>
          </>
        ) : (
          <Button size="sm" variant="outline" onClick={onAnalyze}>
            {quality ? "Analizar de nuevo" : "Analizar"}
          </Button>
        )
      }
    >
      <div className="space-y-3">
        {run.error && <ErrorNotice message={`No se pudieron analizar los datos.\n${run.error}`} />}
        {run.cancelError && (
          <ErrorNotice message={`No se pudo cancelar el análisis.\n${run.cancelError}`} />
        )}
        {run.cancelled && (
          <p role="status" className="text-xs text-muted-foreground">
            Cancelaste el análisis{quality ? ". Lo que se ve es del anterior" : ""}.
          </p>
        )}
        {stale && !run.running && (
          <p role="status" className="text-xs text-amber-400">
            La base cambió después de este análisis: los números pueden ser otros.
          </p>
        )}
        {quality && (
          <div className={cn("space-y-4", run.running && "opacity-60")}>
            <Numbers quality={quality} />
            <Duplicates quality={quality} onOpenRow={onOpenRow} />
            <Dimensions quality={quality} />
            <Norms quality={quality} />
          </div>
        )}
      </div>
    </Section>
  );
}

function Fact({ name, value, children }: { name: string; value: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{name}</dt>
      <dd className="text-lg font-semibold leading-snug">{value}</dd>
      <dd className="text-xs text-muted-foreground">{children}</dd>
    </div>
  );
}

function Numbers({ quality }: { quality: VectorQuality }) {
  const { total, analyzed, sampled, nulls, zeros, duplicates } = quality;
  const amount = (rows: number) => (
    <>
      {formatNumber(rows)}
      {rows > 0 && (
        <span className="ml-1.5 text-xs font-normal text-muted-foreground">
          {formatPercent(rows / analyzed)}
        </span>
      )}
    </>
  );
  return (
    <>
      {sampled && (
        <p className="max-w-3xl text-xs">
          La tabla es grande, así que se miró una muestra al azar de {formatNumber(analyzed)} filas.
          Salvo el total, los números que siguen son de esa muestra.
        </p>
      )}
      <dl className="grid max-w-4xl gap-x-6 gap-y-3 [grid-template-columns:repeat(auto-fit,minmax(9rem,1fr))]">
        <Fact name="Filas en la tabla" value={formatNumber(total)}>
          {sampled ? "Contadas todas." : "Se miraron todas."}
        </Fact>
        <Fact name="Sin vector (NULL)" value={amount(nulls)}>
          No aparecen en las búsquedas por parecido.
        </Fact>
        <Fact name="En cero" value={amount(zeros)}>
          Todos sus componentes son 0: con coseno no tienen distancia.
        </Fact>
        <Fact name="Repetidos" value={amount(duplicates.extra_rows)}>
          {sampled
            ? "Filas de más dentro de la muestra. En la tabla entera puede haber otras."
            : "Filas de más, con el mismo vector que otra."}
        </Fact>
      </dl>
    </>
  );
}

function Duplicates({
  quality: { duplicates, sampled },
  onOpenRow,
}: {
  quality: VectorQuality;
  onOpenRow: (key: RowValues) => void;
}) {
  if (duplicates.groups.length === 0) return null;
  return (
    <div>
      <h4 className="text-xs font-medium">
        Los vectores más repetidos{sampled && " de la muestra"}
      </h4>
      <ul className="mt-1 max-w-xl text-xs">
        {duplicates.groups.map(({ rows, key }, i) => (
          <li key={i} className="flex min-h-7 items-center gap-2 border-b last:border-b-0">
            <span className="shrink-0 tabular-nums">{plural(rows, "fila")}</span>
            {key && (
              <span className="min-w-0 truncate font-mono text-muted-foreground">
                una es {describeKey(key)}
              </span>
            )}
            {canOpenRow(key) && (
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto h-6 px-2"
                aria-label={`Abrir ${describeKey(key)}`}
                onClick={() => onOpenRow(key)}
              >
                Abrir
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Dimensions({ quality: { dimensions } }: { quality: VectorQuality }) {
  if (dimensions.length < 2) return null;
  const rows = dimensions.reduce((sum, d) => sum + d.rows, 0);
  return (
    <div>
      <h4 className="text-xs font-medium">Dimensiones</h4>
      <p className="text-xs text-muted-foreground">
        Solo se pueden comparar entre sí los vectores de la misma dimensión.
      </p>
      <table className="mt-1 text-xs tabular-nums">
        <thead className="text-muted-foreground">
          <tr>
            <th className="py-0.5 pr-6 text-right font-medium">Dimensión</th>
            <th className="py-0.5 pr-6 text-right font-medium">Filas</th>
            <th className="py-0.5 text-right font-medium">Parte</th>
          </tr>
        </thead>
        <tbody>
          {dimensions.map((d) => (
            <tr key={d.dimensions}>
              <td className="py-0.5 pr-6 text-right">{formatNumber(d.dimensions)}</td>
              <td className="py-0.5 pr-6 text-right">{formatNumber(d.rows)}</td>
              <td className="py-0.5 text-right">{formatPercent(d.rows / rows)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Norms({ quality: { norms, zeros, sampled } }: { quality: VectorQuality }) {
  // Si todos están en cero no hay un tamaño del que hablar.
  if (!norms || norms.max === 0) return null;
  const everyone = zeros > 0 ? "Todos los que no están en cero" : "Todos";
  return (
    <div>
      <h4 className="text-xs font-medium">
        Cuánto miden los vectores (su norma){sampled && ", en la muestra"}
      </h4>
      <p className="max-w-3xl text-xs text-muted-foreground">
        {norms.normalized
          ? `${everyone} miden 1: están normalizados, así que coseno y producto interno ordenan igual.`
          : sameLength(norms)
            ? `${everyone} miden ${formatNorm(norms.min)}: como es el mismo tamaño, coseno y producto interno ordenan igual.`
            : `Miden entre ${formatNorm(norms.min)} y ${formatNorm(norms.max)}, con un promedio de ${formatNorm(norms.mean)}: no están normalizados. Coseno no tiene en cuenta el tamaño; producto interno y euclidiana sí, así que ordenan distinto.`}
      </p>
      {!sameLength(norms) && (
        <div className="mt-2">
          <NormHistogram bins={norms.histogram} />
        </div>
      )}
    </div>
  );
}
