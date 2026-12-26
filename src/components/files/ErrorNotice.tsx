import type { ReactNode } from "react";
import { AlertCircle } from "lucide-react";
import { cn } from "@/lib/utils";

/** Un error del motor completo: con sus saltos de línea y seleccionable. */
export function ErrorNotice({
  message,
  action,
  className,
}: {
  message: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      role="alert"
      className={cn(
        "flex items-start gap-2 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300",
        className,
      )}
    >
      <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="max-h-48 select-text overflow-auto whitespace-pre-wrap break-words">
          {message}
        </p>
        {action}
      </div>
    </div>
  );
}
