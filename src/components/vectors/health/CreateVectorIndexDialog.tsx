import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ChevronRight, Loader2 } from "lucide-react";
import { ErrorNotice } from "@/components/files/ErrorNotice";
import { RadioOption } from "@/components/files/RadioOption";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useWriteGuard } from "@/hooks/useWriteGuard";
import { cn } from "@/lib/utils";
import { db } from "@/services/database";
import type { Environment } from "@/types/connection";
import type {
  IndexMethod,
  Metric,
  VectorIndexes,
  VectorTarget,
  VectorType,
} from "@/types/vectors";
import { errorToString } from "@/utils/error";
import { METRIC_HELP, METRIC_LABELS } from "../metrics";
import { stopRead } from "../stopRead";
import { CreationProgress } from "./CreationProgress";
import {
  change,
  draftName,
  initialDraft,
  parameterErrors,
  PARAMETERS,
  toRequest,
  type IndexDraft,
  type ParameterName,
} from "./indexDraft";
import type { IndexCreation } from "./useIndexCreation";
import { useIndexSql } from "./useIndexSql";

const METHOD_HELP: Record<IndexMethod, string> = {
  hnsw: "El recomendado: es el que más acierta y el más rápido para buscar. Tarda más en crearse.",
  ivfflat:
    "Se crea más rápido y ocupa menos, pero acierta menos. Conviene crearlo con la tabla ya cargada.",
};

const STORAGE_HELP: Record<VectorType, string> = {
  vector: "Precisión completa.",
  halfvec: "Ocupa la mitad y pierde muy poca precisión.",
  sparsevec: "Guarda solo los componentes que no son cero.",
  bit: "Un bit por componente: ocupa muy poco, pero acierta menos.",
};

const PARAMETER_HELP: Record<ParameterName, string> = {
  m: "Conexiones de cada fila con otras. Con más, acierta más y ocupa más.",
  ef_construction: "Cuánto busca al armar el índice. Con más, acierta más y tarda más en crearse.",
  lists: "En cuántos grupos reparte las filas. El valor sugerido depende de cuántas filas hay.",
};

interface CreateVectorIndexDialogProps {
  target: VectorTarget;
  columnType: VectorType;
  /** Con al menos una opción. */
  indexes: VectorIndexes;
  environment: Environment | null;
  creation: IndexCreation;
  onClose: () => void;
}

export function CreateVectorIndexDialog({
  target,
  columnType,
  indexes,
  environment,
  creation,
  onClose,
}: CreateVectorIndexDialogProps) {
  const id = useId();
  const guard = useWriteGuard(environment);
  const { options } = indexes;
  const [draft, setDraft] = useState(() =>
    // En producción, o si no se sabe, frenar las escrituras es lo más riesgoso.
    initialDraft(indexes, environment === "production" || environment === null),
  );
  const [advanced, setAdvanced] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = useRef(true);
  const reading = useRef<string | null>(null);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
      if (reading.current) void stopRead(reading.current);
    };
  }, []);

  // Está al final del formulario, que no entra entero en una ventana chica.
  const outcome = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error || creation.failure) outcome.current?.scrollIntoView({ block: "nearest" });
  }, [error, creation.failure, creation.building]);

  const edit = (part: Partial<IndexDraft>) => setDraft((current) => change(current, part, options));
  const errors = parameterErrors(draft);
  // Si hay con qué crear uno, la dimensión se sabe.
  const request = toRequest(draft, target, indexes.dimensions!);
  const ready = request.name !== "" && Object.keys(errors).length === 0;
  const preview = useIndexSql(ready ? request : null);

  const methods = [...new Set(options.map((o) => o.method))];
  const storages = options.filter((o) => o.method === draft.method).map((o) => o.stored_as);
  const metrics = options.find(
    (o) => o.method === draft.method && o.stored_as === draft.stored_as,
  )!.metrics;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (preparing || !ready) return;
    setPreparing(true);
    setError(null);
    creation.dismissFailure();
    const runId = crypto.randomUUID();
    reading.current = runId;
    try {
      const sql = await db.vectorIndexSql(request, runId);
      reading.current = null;
      if (!open.current) return;
      const accepted = await guard({
        title: `Crear el índice ${request.name}`,
        description: request.concurrently
          ? undefined
          : "Hasta que termine, la tabla no acepta escrituras.",
        detail: sql,
        confirmLabel: "Crear índice",
      });
      if (!accepted || !open.current) return;
    } catch (reason) {
      setError(errorToString(reason));
      return;
    } finally {
      reading.current = null;
      setPreparing(false);
    }
    if (await creation.start(request)) onClose();
  };

  const { schema, name } = target.table;
  const header = (
    <DialogHeader>
      <DialogTitle>Crear índice</DialogTitle>
      <DialogDescription className="break-words">
        Para buscar más rápido por {target.column} en {schema}.{name}. A cambio, cada tanto se pierde
        alguna fila cercana.
      </DialogDescription>
    </DialogHeader>
  );

  if (creation.creation) {
    return (
      <Dialog open onOpenChange={(isOpen) => !isOpen && onClose()}>
        <DialogContent>
          {header}
          <CreationProgress creation={creation} />
          <DialogFooter className="items-center">
            <p className="mr-auto text-xs text-muted-foreground">
              Podés cerrar esto: el avance sigue en Índices.
            </p>
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              Seguir en segundo plano
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <form onSubmit={submit} className="min-w-0 space-y-4">
          {header}

          <fieldset>
            <legend className="mb-1 text-sm font-medium">Método</legend>
            {methods.map((method) => (
              <RadioOption
                key={method}
                name={`${id}-method`}
                label={method}
                description={METHOD_HELP[method]}
                checked={draft.method === method}
                onSelect={() => edit({ method })}
              />
            ))}
          </fieldset>

          <div className="space-y-1.5">
            <Label htmlFor={`${id}-metric`}>Distancia</Label>
            <Select value={draft.metric} onValueChange={(next) => edit({ metric: next as Metric })}>
              <SelectTrigger id={`${id}-metric`} aria-describedby={`${id}-metric-help`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {metrics.map((metric) => (
                  <SelectItem key={metric} value={metric}>
                    {METRIC_LABELS[metric]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p id={`${id}-metric-help`} className="text-xs text-muted-foreground">
              {METRIC_HELP[draft.metric]} El índice solo sirve para buscar con esta distancia.
            </p>
          </div>

          {storages.length > 1 ? (
            <fieldset>
              <legend className="mb-1 text-sm font-medium">Cómo se guarda en el índice</legend>
              {storages.map((stored_as) => (
                <RadioOption
                  key={stored_as}
                  name={`${id}-storage`}
                  label={stored_as === columnType ? `${stored_as}, como la columna` : stored_as}
                  description={STORAGE_HELP[stored_as]}
                  checked={draft.stored_as === stored_as}
                  onSelect={() => edit({ stored_as })}
                />
              ))}
            </fieldset>
          ) : (
            draft.stored_as !== columnType && (
              <p className="text-xs text-muted-foreground">
                Se guarda como {draft.stored_as}, el único tipo que admite esta columna.{" "}
                {STORAGE_HELP[draft.stored_as]}
              </p>
            )
          )}

          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Checkbox
                id={`${id}-concurrently`}
                checked={draft.concurrently}
                aria-describedby={`${id}-concurrently-help`}
                onCheckedChange={(checked) => edit({ concurrently: checked === true })}
              />
              <Label htmlFor={`${id}-concurrently`} className="font-normal">
                Permitir escrituras mientras se crea
              </Label>
            </div>
            <p id={`${id}-concurrently-help`} className="text-xs text-muted-foreground">
              {draft.concurrently
                ? "La tabla sigue aceptando cambios, pero el índice tarda más en crearse. Hasta que termina, figura con un nombre provisorio."
                : "Más rápido, pero hasta que termine nadie puede agregar, cambiar ni borrar filas."}
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${id}-name`}>Nombre</Label>
            <Input
              id={`${id}-name`}
              value={draftName(draft, target)}
              spellCheck={false}
              className="font-mono"
              onChange={(event) => edit({ name: event.target.value })}
            />
          </div>

          <div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="-ml-2 px-2"
              aria-expanded={advanced}
              onClick={() => setAdvanced(!advanced)}
            >
              <ChevronRight aria-hidden className={cn("transition-transform", advanced && "rotate-90")} />
              Parámetros avanzados
            </Button>
            {advanced && (
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                {PARAMETERS[draft.method].map((parameter) => (
                  <Parameter
                    key={parameter}
                    id={`${id}-${parameter}`}
                    name={parameter}
                    value={draft[parameter]}
                    error={errors[parameter]}
                    onChange={(value) => edit({ [parameter]: value })}
                  />
                ))}
              </div>
            )}
            {!advanced && Object.keys(errors).length > 0 && (
              <p className="text-xs text-red-400">Hay un valor que no sirve en los avanzados.</p>
            )}
          </div>

          <div>
            <h4 className="mb-1 text-sm font-medium">SQL</h4>
            {ready && preview.current && preview.error ? (
              <ErrorNotice message={preview.error} />
            ) : (
              <pre
                aria-label="SQL que se va a ejecutar"
                tabIndex={0}
                className={cn(
                  "max-h-40 min-h-16 select-text overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-3 font-mono text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                  !(ready && preview.current) && "opacity-50",
                )}
              >
                {preview.sql}
              </pre>
            )}
          </div>

          {/* El margen es lo que ocupan los botones, que quedan fijos encima. */}
          <div ref={outcome} className="scroll-mb-20 space-y-4 empty:hidden">
            {error && error !== preview.error && <ErrorNotice message={error} />}
            {creation.failure &&
              (creation.failure.cancelled ? (
                <p role="status" className="text-xs text-muted-foreground">
                  Se canceló la creación del índice.
                </p>
              ) : (
                <ErrorNotice
                  message={`No se pudo crear el índice.\n${creation.failure.message}`}
                />
              ))}
          </div>

          {/* `!`: el espacio entre los campos (`space-y`) también le pone un margen abajo. */}
          <DialogFooter className="sticky -bottom-6 -mx-6 !-mb-6 border-t bg-background px-6 py-3">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" size="sm" disabled={preparing || !ready}>
              {preparing && <Loader2 aria-hidden className="animate-spin" />}
              Crear índice
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface ParameterProps {
  id: string;
  name: ParameterName;
  value: string;
  error?: string;
  onChange: (value: string) => void;
}

function Parameter({ id, name, value, error, onChange }: ParameterProps) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="font-mono text-xs">
        {name}
      </Label>
      <Input
        id={id}
        value={value}
        inputMode="numeric"
        aria-invalid={error !== undefined}
        aria-describedby={`${id}-help`}
        className="h-8 tabular-nums"
        onChange={(event) => onChange(event.target.value)}
      />
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        {error && <span className="block text-red-400">{error}</span>}
        {PARAMETER_HELP[name]}
      </p>
    </div>
  );
}
