import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { db } from "@/services/database";
import type { ExportFormat, ExportOptions } from "@/types/database";
import { errorToString } from "@/utils/error";
import { formatBytes, formatNumber, plural } from "@/utils/format";
import { ErrorNotice } from "./ErrorNotice";
import type { ExportSource } from "./ExportDialog";
import { EXPORT_FORMATS, exportFileName } from "./exportFormats";
import { RadioOption } from "./RadioOption";

interface ExportFormProps {
  source: ExportSource;
  exporting: boolean;
  onExportingChange: (exporting: boolean) => void;
  onClose: () => void;
}

export function ExportForm({ source, exporting, onExportingChange, onClose }: ExportFormProps) {
  const { addToast } = useToast();
  const [format, setFormat] = useState<ExportFormat>("csv");
  const [headers, setHeaders] = useState(true);
  const [pretty, setPretty] = useState(true);
  const [onlyFiltered, setOnlyFiltered] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);

  const filters = source.kind === "table" ? source.filters : [];
  // El motor rechaza un respaldo con filtros.
  const canFilter = format !== "sql_backup";
  const isTable = source.kind === "table" && !source.isView;
  const formats = EXPORT_FORMATS.filter((f) => isTable || !f.tableOnly);

  const write = (options: ExportOptions) =>
    source.kind === "table"
      ? db.exportTable(source.table, canFilter && onlyFiltered ? filters : [], options)
      : db.exportResult(source.result, options);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (exporting) return;
    setError(null);
    onExportingChange(true);
    try {
      const name = source.kind === "table" ? source.table.name : "resultado";
      const path = await db.pickExportPath(exportFileName(name, format), format);
      if (path === null) return;
      const summary = await write({
        format,
        path,
        include_headers: headers,
        pretty_json: pretty,
      });
      addToast({
        type: "success",
        title: "Exportación terminada",
        message: `${plural(summary.rows, "fila")}, ${formatBytes(summary.size_bytes)} en ${summary.path}`,
        duration: 8000,
      });
      if (mounted.current) onClose();
    } catch (reason) {
      const message = errorToString(reason);
      // Si se cerró la pestaña mientras exportaba, ya no hay diálogo donde mostrarlo.
      if (mounted.current) setError(message);
      else addToast({ type: "error", title: "No se pudo exportar", message, duration: 10000 });
    } finally {
      onExportingChange(false);
    }
  };

  return (
    <form onSubmit={submit} className="min-w-0 space-y-4">
      <DialogHeader>
        <DialogTitle>Exportar</DialogTitle>
        <DialogDescription className="break-words">
          {source.kind === "table"
            ? `${isTable ? "Tabla" : "Vista"} ${source.table.schema}.${source.table.name}`
            : `Resultado de la consulta: ${plural(source.result.rows.length, "fila")}`}
        </DialogDescription>
      </DialogHeader>

      {source.kind === "result" && source.result.truncated && (
        <p
          role="note"
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-300"
        >
          Se exportan solo las {plural(source.result.rows.length, "fila cargada", "filas cargadas")}{" "}
          de {formatNumber(source.result.row_count)}. Para tenerlas todas, exportá la tabla o acotá
          la consulta.
        </p>
      )}

      <fieldset disabled={exporting}>
        <legend className="mb-1 text-sm font-medium">Formato</legend>
        {formats.map((f) => (
          <RadioOption
            key={f.value}
            name={`${id}-format`}
            label={f.label}
            description={f.description}
            checked={format === f.value}
            onSelect={() => setFormat(f.value)}
          />
        ))}
      </fieldset>

      {format === "csv" && (
        <div className="flex items-center gap-2 px-2">
          <Checkbox
            id={`${id}-headers`}
            checked={headers}
            disabled={exporting}
            onCheckedChange={(checked) => setHeaders(checked === true)}
          />
          <Label htmlFor={`${id}-headers`} className="font-normal">
            Incluir los nombres de las columnas
          </Label>
        </div>
      )}
      {format === "json" && (
        <div className="flex items-center gap-2 px-2">
          <Checkbox
            id={`${id}-pretty`}
            checked={pretty}
            disabled={exporting}
            onCheckedChange={(checked) => setPretty(checked === true)}
          />
          <Label htmlFor={`${id}-pretty`} className="font-normal">
            Con sangría
          </Label>
        </div>
      )}

      {filters.length > 0 && (
        <fieldset disabled={exporting}>
          <legend className="mb-1 text-sm font-medium">Filas</legend>
          <RadioOption
            name={`${id}-rows`}
            label={`Solo las filas filtradas (${plural(filters.length, "filtro")})`}
            description={canFilter ? undefined : "El respaldo completo lleva siempre toda la tabla."}
            checked={canFilter && onlyFiltered}
            disabled={!canFilter}
            onSelect={() => setOnlyFiltered(true)}
          />
          <RadioOption
            name={`${id}-rows`}
            label="Toda la tabla"
            checked={!canFilter || !onlyFiltered}
            onSelect={() => setOnlyFiltered(false)}
          />
        </fieldset>
      )}

      {error && <ErrorNotice message={error} />}

      <DialogFooter>
        <Button type="button" variant="outline" size="sm" disabled={exporting} onClick={onClose}>
          Cancelar
        </Button>
        <Button type="submit" size="sm" disabled={exporting}>
          {exporting && <Loader2 className="animate-spin" />}
          {exporting ? "Exportando…" : "Exportar"}
        </Button>
      </DialogFooter>
    </form>
  );
}
