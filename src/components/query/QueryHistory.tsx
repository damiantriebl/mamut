import { Trash2, X } from "lucide-react";
import { useId, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { HistoryEntry } from "@/hooks/useQueryHistory";
import { formatRelative } from "@/utils/format";

interface QueryHistoryProps {
  entries: HistoryEntry[];
  onSelect: (sql: string) => void;
  onClear: () => void;
  onClose: () => void;
}

const preview = (sql: string) => sql.slice(0, 300).replace(/\s+/g, " ");

export function QueryHistory({ entries, onSelect, onClear, onClose }: QueryHistoryProps) {
  const confirm = useConfirm();
  const searchId = useId();
  const [search, setSearch] = useState("");

  const wanted = search.trim().toLowerCase();
  const found = entries.filter((entry) => entry.sql.toLowerCase().includes(wanted));

  const handleClear = async () => {
    const accepted = await confirm({
      title: "Borrar el historial",
      description: "Se borran todas las consultas guardadas de esta conexión. No se puede deshacer.",
      confirmLabel: "Borrar historial",
      destructive: true,
    });
    if (accepted) onClear();
  };

  return (
    <aside
      aria-label="Historial de consultas"
      className="flex h-full min-h-0 w-72 shrink-0 flex-col border-l"
    >
      <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
        <h2 className="text-sm font-medium">Historial</h2>
        <Button
          size="icon"
          variant="ghost"
          className="ml-auto h-8 w-8"
          aria-label="Cerrar el historial"
          title="Cerrar el historial"
          onClick={onClose}
        >
          <X aria-hidden />
        </Button>
      </div>

      <div className="shrink-0 border-b p-2">
        <Label htmlFor={searchId} className="sr-only">
          Buscar en el historial
        </Label>
        <Input
          id={searchId}
          autoFocus
          className="h-8 md:text-xs"
          placeholder="Buscar"
          autoComplete="off"
          spellCheck={false}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>

      {found.length > 0 ? (
        <ul className="min-h-0 flex-1 divide-y overflow-y-auto">
          {found.map((entry) => (
            <li key={entry.sql}>
              <button
                type="button"
                className="block w-full px-3 py-2 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                title="Agregar al editor, sin ejecutarla"
                onClick={() => onSelect(entry.sql)}
              >
                <span className="line-clamp-2 break-all font-mono text-xs">
                  {preview(entry.sql)}
                </span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  {formatRelative(entry.at)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="flex-1 p-3 text-xs text-muted-foreground">
          {entries.length > 0
            ? "Ninguna consulta coincide con la búsqueda."
            : "Todavía no ejecutaste consultas en esta conexión."}
        </p>
      )}

      <div className="shrink-0 space-y-2 border-t p-3">
        <p className="text-xs text-muted-foreground">
          Las consultas con contraseñas no se guardan.
        </p>
        <Button size="sm" variant="outline" disabled={entries.length === 0} onClick={handleClear}>
          <Trash2 aria-hidden />
          Borrar todo
        </Button>
      </div>
    </aside>
  );
}
