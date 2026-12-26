import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { CellValue } from "@/types/database";
import { formatJson } from "@/utils/format";

interface ValueDialogProps {
  column: string;
  type?: string;
  value: CellValue;
  /** Devuelve si se pudo copiar. */
  onCopy: (value: CellValue) => Promise<boolean>;
  onClose: () => void;
}

export function ValueDialog({ column, type, value, onCopy, onClose }: ValueDialogProps) {
  const [copied, setCopied] = useState(false);
  const isJson = type === "json" || type === "jsonb";
  const text = value === null ? "NULL" : String(value);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="break-all">{column}</DialogTitle>
          <DialogDescription>{type ?? "Valor completo"}</DialogDescription>
        </DialogHeader>
        <pre
          tabIndex={0}
          className="max-h-[60vh] min-h-16 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-3 font-mono text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          {value === "" ? (
            <span className="italic text-muted-foreground">Texto vacío</span>
          ) : isJson && value !== null ? (
            formatJson(text)
          ) : (
            text
          )}
        </pre>
        <DialogFooter>
          <Button size="sm" variant="outline" onClick={onClose}>
            Volver
          </Button>
          <Button size="sm" onClick={async () => setCopied(await onCopy(value))}>
            {copied ? "Copiado" : "Copiar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
