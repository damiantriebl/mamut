import { useState } from "react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { Filter, QueryResult, TableRef } from "@/types/database";
import { ExportForm } from "./ExportForm";

export type ExportSource =
  | { kind: "table"; table: TableRef; filters: Filter[]; isView?: boolean }
  /** El resultado de una consulta no tiene tabla: solo CSV o JSON, igual que una vista. */
  | { kind: "result"; result: QueryResult };

export interface ExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  source: ExportSource;
}

export function ExportDialog({ open, onOpenChange, source }: ExportDialogProps) {
  const [exporting, setExporting] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => !exporting && onOpenChange(next)}>
      <DialogContent
        // Mientras exporta no se puede cerrar: la cruz no haría nada.
        className={cn("max-h-[90vh] overflow-y-auto", exporting && "[&>button]:hidden")}
      >
        <ExportForm
          source={source}
          exporting={exporting}
          onExportingChange={setExporting}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}
