import { useCallback, useId, useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { ErrorNotice } from "@/components/files/ErrorNotice";
import { useToast } from "@/components/Toast";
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
import type { TableRef } from "@/types/database";
import { errorToString } from "@/utils/error";
import { isVectorType } from "@/utils/vector";
import { LoadError } from "./Section";
import { createIndexSql, suggestIndexName } from "./sql";
import type { TableLoaders } from "./TableDetails";
import { useLoad } from "./useLoad";

/** Los que acepta `create_index` en el motor. */
const INDEX_TYPES = [
  { value: "btree", use: "el habitual: igualdad, rangos y orden" },
  { value: "hash", use: "solo igualdad" },
  { value: "gin", use: "jsonb, arrays y búsqueda de texto" },
  { value: "gist", use: "rangos, geometría y cercanía" },
  { value: "spgist", use: "datos muy desparejos, como direcciones IP" },
  { value: "brin", use: "tablas enormes ya ordenadas, como registros por fecha" },
];

interface CreateIndexDialogProps {
  table: TableRef;
  environment: Environment | null;
  loadMetadata: TableLoaders["metadata"];
  onClose: () => void;
  onCreated: () => void;
}

export function CreateIndexDialog({
  table,
  environment,
  loadMetadata,
  onClose,
  onCreated,
}: CreateIndexDialogProps) {
  const id = useId();
  const guard = useWriteGuard(environment);
  const { addToast } = useToast();
  const metadata = useLoad(useCallback(() => loadMetadata(table), [loadMetadata, table]));

  const [columns, setColumns] = useState<string[]>([]);
  /** `null` mientras no se toca: el nombre sigue a las columnas elegidas. */
  const [typedName, setTypedName] = useState<string | null>(null);
  const [unique, setUnique] = useState(false);
  const [type, setType] = useState("btree");
  const [where, setWhere] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const name = typedName ?? suggestIndexName(table.name, columns);
  const canBeUnique = type === "btree";

  const toggleColumn = (column: string) =>
    setColumns((chosen) =>
      chosen.includes(column) ? chosen.filter((c) => c !== column) : [...chosen, column],
    );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (creating) return;
    const options = {
      name: name.trim(),
      table,
      columns,
      is_unique: canBeUnique && unique,
      index_type: type,
      where_clause: where.trim() || null,
    };
    setError(null);
    const accepted = await guard({
      title: `Crear el índice ${options.name}`,
      detail: createIndexSql(options),
      confirmLabel: "Crear índice",
    });
    if (!accepted) return;
    setCreating(true);
    try {
      await db.createIndex(options);
      addToast({ type: "success", message: `Se creó el índice ${options.name}.` });
      onCreated();
      onClose();
    } catch (reason) {
      setError(errorToString(reason));
      setCreating(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !creating && onClose()}>
      <DialogContent
        // Mientras lo crea no se puede cerrar: la cruz no haría nada.
        className={cn("max-h-[90vh] overflow-y-auto", creating && "[&>button]:hidden")}
      >
        <form onSubmit={submit} className="min-w-0 space-y-4">
          <DialogHeader>
            <DialogTitle>Crear índice</DialogTitle>
            <DialogDescription className="break-words">
              Tabla {table.schema}.{table.name}. Mientras se crea, la tabla no acepta escrituras.
            </DialogDescription>
          </DialogHeader>

          <fieldset disabled={creating}>
            <legend className="mb-1 text-sm font-medium">
              Columnas, en el orden en que las elijas
            </legend>
            {metadata.error && (
              <LoadError message="No se pudieron leer las columnas." loaded={metadata} />
            )}
            {!metadata.data && metadata.loading && (
              <p className="text-xs text-muted-foreground">Cargando…</p>
            )}
            {metadata.data && (
              <div className="max-h-48 overflow-y-auto rounded-md border p-1">
                {metadata.data.columns.map((column) => {
                  const position = columns.indexOf(column.name) + 1;
                  const inputId = `${id}-column-${column.name}`;
                  const isVector = isVectorType(column.udt_name);
                  return (
                    <div key={column.name} className="px-2 py-1">
                      <div className="flex items-center gap-2">
                        <Checkbox
                          id={inputId}
                          checked={position > 0}
                          disabled={creating || isVector}
                          aria-describedby={isVector ? `${inputId}-why` : undefined}
                          onCheckedChange={() => toggleColumn(column.name)}
                        />
                        <Label
                          htmlFor={inputId}
                          className="min-w-0 truncate font-mono text-xs font-normal"
                        >
                          {column.name}
                        </Label>
                        <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">
                          {column.data_type}
                        </span>
                        <span className="w-5 shrink-0 text-right text-xs tabular-nums">
                          {position > 0 && `${position}º`}
                        </span>
                      </div>
                      {isVector && (
                        <p id={`${inputId}-why`} className="pl-6 text-xs text-muted-foreground">
                          Su índice se crea en la pestaña de vectores.
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </fieldset>

          <div className="space-y-1.5">
            <Label htmlFor={`${id}-name`}>Nombre</Label>
            <Input
              id={`${id}-name`}
              value={name}
              disabled={creating}
              spellCheck={false}
              className="font-mono"
              onChange={(event) => setTypedName(event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${id}-type`}>Tipo</Label>
            <Select value={type} onValueChange={setType} disabled={creating}>
              <SelectTrigger id={`${id}-type`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {INDEX_TYPES.map(({ value, use }) => (
                  <SelectItem key={value} value={value}>
                    {value} <span className="text-muted-foreground">({use})</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Checkbox
                id={`${id}-unique`}
                checked={canBeUnique && unique}
                disabled={creating || !canBeUnique}
                onCheckedChange={(checked) => setUnique(checked === true)}
              />
              <Label htmlFor={`${id}-unique`} className="font-normal">
                Único: no permite valores repetidos
              </Label>
            </div>
            {!canBeUnique && (
              <p className="text-xs text-muted-foreground">
                Solo los índices btree pueden ser únicos.
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${id}-where`}>Condición WHERE (opcional)</Label>
            <Input
              id={`${id}-where`}
              value={where}
              disabled={creating}
              spellCheck={false}
              placeholder="activo = true"
              aria-describedby={`${id}-where-help`}
              className="font-mono"
              onChange={(event) => setWhere(event.target.value)}
            />
            <p id={`${id}-where-help`} className="text-xs text-muted-foreground">
              Con una condición, el índice abarca solo las filas que la cumplen.
            </p>
          </div>

          {error && <ErrorNotice message={error} />}

          <DialogFooter>
            <Button type="button" variant="outline" size="sm" disabled={creating} onClick={onClose}>
              Cancelar
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={creating || columns.length === 0 || name.trim() === ""}
            >
              {creating && <Loader2 className="animate-spin" />}
              {creating ? "Creando…" : "Crear índice"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
