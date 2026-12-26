import { Loader2, Search } from "lucide-react";
import { useId, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { RowValues } from "@/types/database";
import { plural } from "@/utils/format";
import { describeKey } from "../rows";
import type { PastedVector } from "./pastedVector";

export type SourceKind = "row" | "vector";

interface SourceFormProps {
  /** Qué se puede elegir: en una vista, solo un vector pegado. */
  kinds: SourceKind[];
  kind: SourceKind;
  onKind: (kind: SourceKind) => void;
  /** Columnas de la clave primaria; `null` mientras no se pudieron leer. */
  keyColumns: string[] | null;
  rowKey: RowValues | null;
  onKeyValue: (column: string, value: string) => void;
  text: string;
  pasted: PastedVector | null;
  onText: (text: string) => void;
  canSearch: boolean;
  searching: boolean;
  onSearch: () => void;
}

const KIND_LABELS: Record<SourceKind, string> = { row: "Una fila", vector: "Un vector" };

export function SourceForm(props: SourceFormProps) {
  const { kinds, kind, onKind, canSearch, searching, onSearch } = props;
  const id = useId();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canSearch) onSearch();
  };

  return (
    <form className="flex flex-wrap items-start gap-3 border-b px-3 py-2" onSubmit={submit}>
      {kinds.length > 1 && (
        <div role="group" aria-labelledby={id} className="space-y-1">
          <p id={id} className="text-xs leading-none text-muted-foreground">
            Buscar parecidas a
          </p>
          <div className="flex rounded-md border p-px">
            {kinds.map((option) => (
              <Button
                key={option}
                type="button"
                size="sm"
                variant={option === kind ? "secondary" : "ghost"}
                aria-pressed={option === kind}
                className={cn(
                  "h-7 px-2 shadow-none",
                  option !== kind && "text-muted-foreground",
                )}
                onClick={() => onKind(option)}
              >
                {KIND_LABELS[option]}
              </Button>
            ))}
          </div>
        </div>
      )}
      {kind === "row" ? <RowFields {...props} /> : <VectorField {...props} />}
      {/* A la altura de los campos, que tienen su etiqueta arriba. */}
      <Button type="submit" size="sm" className="mt-4" disabled={!canSearch}>
        {searching ? <Loader2 className="animate-spin" aria-hidden /> : <Search aria-hidden />}
        Buscar
      </Button>
    </form>
  );
}

function RowFields({ keyColumns, rowKey, onKeyValue }: SourceFormProps) {
  const id = useId();
  if (keyColumns === null) {
    return (
      <p className="mt-4 py-2 text-xs text-muted-foreground">
        Todavía no se conoce la clave de la tabla.
      </p>
    );
  }
  if (keyColumns.length === 0) {
    return (
      <p className="mt-4 min-w-0 flex-1 basis-80 text-xs text-muted-foreground">
        {rowKey && <span className="font-mono text-foreground">{describeKey(rowKey)}. </span>}
        Sin clave primaria no hay un dato para escribir qué fila es. Elegila en el Mapa o en los
        resultados, o buscá desde un vector.
      </p>
    );
  }
  return (
    <>
      {keyColumns.map((name) => (
        <div key={name} className="space-y-1">
          <Label htmlFor={`${id}-${name}`} className="block font-mono text-xs leading-none text-muted-foreground">
            {name}
          </Label>
          <Input
            id={`${id}-${name}`}
            className="h-8 w-40 font-mono text-xs md:text-xs"
            autoComplete="off"
            spellCheck={false}
            value={String(rowKey?.[name] ?? "")}
            onChange={(event) => onKeyValue(name, event.target.value)}
          />
        </div>
      ))}
    </>
  );
}

function VectorField({ text, pasted, onText }: SourceFormProps) {
  const id = useId();
  const problem = pasted && "problem" in pasted ? pasted.problem : null;
  return (
    <div className="min-w-0 flex-1 basis-80 space-y-1">
      <Label htmlFor={id} className="block text-xs leading-none text-muted-foreground">
        Vector
      </Label>
      <Textarea
        id={id}
        rows={2}
        className="max-h-32 min-h-8 resize-y px-2 py-1 font-mono text-xs md:text-xs"
        placeholder="[0.12, -0.03, 0.4, …]"
        spellCheck={false}
        aria-invalid={problem !== null}
        aria-describedby={`${id}-help`}
        value={text}
        onChange={(event) => onText(event.target.value)}
      />
      <p
        id={`${id}-help`}
        className={cn("text-xs", problem ? "text-red-400" : "text-muted-foreground")}
      >
        {problem ??
          (pasted && "dimensions" in pasted
            ? plural(pasted.dimensions, "dimensión", "dimensiones")
            : "Pegá los números separados por comas, con corchetes o sin ellos.")}
      </p>
    </div>
  );
}
