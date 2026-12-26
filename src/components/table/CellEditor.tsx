import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { editorKind } from "./columns";
import type { Editing } from "./useCellEditing";
import { ValueInput } from "./ValueInput";

/** El foco se perdió o es de una confirmación que se está cerrando: el usuario no lo movió. */
function isFocusLost() {
  const focused = document.activeElement;
  return !focused || focused === document.body || focused.closest("[role=dialog]") !== null;
}

interface CellEditorProps {
  editing: Editing;
  busy: boolean;
  error: string | null;
  onSave: () => void;
  onCancel: () => void;
}

/** Panel que se abre sobre la celda: el ancho de la columna no alcanza para editar. */
export function CellEditor({ editing, busy, error, onSave, onCancel }: CellEditorProps) {
  const { column, draft } = editing;
  const panel = useRef<HTMLDivElement>(null);
  const [value, setValue] = useState(draft.current);
  // Se decide una vez: si cambiara al escribir, el campo se reemplazaría y perdería el foco.
  const [kind] = useState(() => editorKind(column, draft.current));
  const savesWithEnter = kind !== "json" && kind !== "boolean" && kind !== "enum";

  const change = (next: string | null) => {
    draft.current = next;
    setValue(next);
  };

  useEffect(() => {
    const cell = panel.current!.closest<HTMLElement>("[role=gridcell]");
    panel.current!.scrollIntoView({ block: "nearest", inline: "nearest" });
    return () => {
      // El foco estaba en el editor y se fue con él: vuelve a la celda.
      if (isFocusLost()) cell?.focus();
    };
  }, []);

  // Al abrir y cuando termina un intento de guardar, salvo que el usuario ya esté en otro lado.
  const justOpened = useRef(true);
  useEffect(() => {
    if (busy) return;
    const cell = panel.current!.closest("[role=gridcell]");
    if (!isFocusLost() && !cell?.contains(document.activeElement)) return;
    const field = panel.current!.querySelector<HTMLElement>("input, textarea, [role=combobox]");
    field?.focus();
    // Escribir reemplaza el valor entero. Un JSON se suele retocar, no reescribir.
    if (justOpened.current && kind !== "json" && field?.matches("input, textarea")) {
      (field as HTMLInputElement | HTMLTextAreaElement).select();
    }
    justOpened.current = false;
  }, [busy, kind]);

  const handleKeyDown = (event: KeyboardEvent) => {
    // Las teclas de una lista abierta son de la lista, y Enter puede confirmar un acento.
    if (!panel.current!.contains(event.target as Node) || event.nativeEvent.isComposing) return;
    const inField = (event.target as Element).matches("input, textarea");
    const isEnter = event.key === "Enter";
    if (event.key === "Escape") onCancel();
    else if (isEnter && (event.ctrlKey || event.metaKey)) onSave();
    else if (isEnter && inField && savesWithEnter && !event.shiftKey) onSave();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div
      ref={panel}
      role="group"
      aria-label={`Editar ${column.name}`}
      data-editor
      className="absolute -left-px -top-px z-[15] w-80 min-w-[calc(100%+2px)] cursor-default whitespace-normal rounded-md border border-ring bg-popover p-2 font-sans"
      // Antes que el campo: la lista desplegable también usa Enter.
      onKeyDownCapture={handleKeyDown}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <fieldset disabled={busy} className="flex flex-col gap-2">
        <ValueInput
          column={column}
          kind={kind}
          value={value}
          placeholder={value === null ? "NULL" : "Texto vacío"}
          onChange={change}
          aria-label={`Valor de ${column.name}`}
          aria-invalid={error !== null}
        />
        {error && (
          <p role="alert" className="whitespace-pre-line break-words text-xs text-red-400">
            {error}
          </p>
        )}
        <div className="flex items-center gap-1.5">
          {column.is_nullable && (
            <Button
              size="sm"
              variant={value === null ? "secondary" : "outline"}
              className="h-7 px-2 font-mono"
              aria-pressed={value === null}
              title="Guardar NULL en lugar de un valor"
              onClick={() => change(value === null ? "" : null)}
            >
              NULL
            </Button>
          )}
          <span className="flex-1 text-[11px] text-muted-foreground">
            {savesWithEnter ? "Enter guarda" : "Ctrl+Enter guarda"}
          </span>
          <Button size="sm" variant="ghost" className="h-7 px-2" onClick={onCancel}>
            Cancelar
          </Button>
          <Button size="sm" className="h-7 px-2" onClick={onSave}>
            {busy ? "Guardando…" : "Guardar"}
          </Button>
        </div>
      </fieldset>
    </div>
  );
}
