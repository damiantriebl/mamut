import { X } from "lucide-react";
import { Button } from "@/components/ui/button";

interface SearchingProps {
  cancelling: boolean;
  /** `undefined` mientras todavía no se mandó la búsqueda. */
  onCancel?: () => void;
}

export function Searching({ cancelling, onCancel }: SearchingProps) {
  return (
    <div className="flex items-center gap-2 whitespace-nowrap text-xs text-muted-foreground">
      <p role="status">{cancelling ? "Cancelando…" : "Buscando…"}</p>
      {onCancel && (
        <Button
          size="sm"
          variant="outline"
          className="h-7 px-2 text-foreground"
          disabled={cancelling}
          onClick={onCancel}
        >
          <X aria-hidden />
          Cancelar
        </Button>
      )}
    </div>
  );
}
