import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle, Info, X, XCircle, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Toast as ToastData } from "./ToastContext";

const STYLES: Record<ToastData["type"], { icon: LucideIcon; color: string; border: string }> = {
  success: { icon: CheckCircle, color: "text-emerald-400", border: "border-emerald-500/40" },
  error: { icon: XCircle, color: "text-red-400", border: "border-red-500/50" },
  warning: { icon: AlertTriangle, color: "text-amber-400", border: "border-amber-500/40" },
  info: { icon: Info, color: "text-muted-foreground", border: "border-border" },
};

/** Los errores no se van solos: puede que nadie los haya leído todavía. */
const defaultDuration = (type: ToastData["type"]) => (type === "error" ? 0 : 5000);

interface ToastProps {
  toast: ToastData;
  onRemove: (id: string) => void;
}

export function Toast({ toast, onRemove }: ToastProps) {
  const { id, type, title, message, action } = toast;
  const [paused, setPaused] = useState(false);
  const duration = toast.duration ?? defaultDuration(type);
  const { icon: Icon, color, border } = STYLES[type];

  useEffect(() => {
    if (duration <= 0 || paused) return;
    const timer = setTimeout(() => onRemove(id), duration);
    return () => clearTimeout(timer);
  }, [duration, paused, id, onRemove]);

  return (
    <div
      role={type === "error" || type === "warning" ? "alert" : "status"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className={cn(
        "flex items-start gap-3 rounded-md border bg-popover p-3 text-sm text-popover-foreground",
        border,
      )}
    >
      <Icon aria-hidden className={cn("mt-0.5 h-4 w-4 shrink-0", color)} />
      <div className="min-w-0 flex-1">
        {title && <p className="break-words font-medium">{title}</p>}
        <p
          className={cn(
            "max-h-40 select-text overflow-y-auto whitespace-pre-line break-words",
            title && "mt-0.5 text-muted-foreground",
          )}
        >
          {message}
        </p>
        {action && (
          <Button variant="outline" size="sm" className="mt-2" onClick={action.onClick}>
            {action.label}
          </Button>
        )}
      </div>
      <button
        type="button"
        aria-label="Cerrar aviso"
        title="Cerrar aviso"
        onClick={() => onRemove(id)}
        className="rounded-sm p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <X aria-hidden className="h-4 w-4" />
      </button>
    </div>
  );
}
