import { AlertTriangle, Info } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface Action {
  label: string;
  onClick: () => void;
}

interface MapNoticeProps {
  tone: "error" | "info";
  title: string;
  message?: string;
  action: Action;
}

/** Aviso sobre el mapa que sigue a la vista. */
export function MapNotice({ tone, title, message, action }: MapNoticeProps) {
  const isError = tone === "error";
  const Icon = isError ? AlertTriangle : Info;
  return (
    <div
      role={isError ? "alert" : "status"}
      className={cn(
        "flex items-center gap-2 border-b px-3 py-1.5 text-xs",
        isError ? "border-red-500/40 bg-red-500/10 text-red-400" : "bg-muted/40",
      )}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className={cn(message && "font-medium")}>{title}</p>
        {message && (
          <p className="max-h-24 select-text overflow-y-auto whitespace-pre-line break-words">
            {message}
          </p>
        )}
      </div>
      <Button size="sm" variant="outline" className="h-7 text-foreground" onClick={action.onClick}>
        {action.label}
      </Button>
    </div>
  );
}

interface MapMessageProps {
  children: ReactNode;
  action?: Action;
}

/** Ocupa el lugar del mapa cuando no hay uno para mostrar. */
export function MapMessage({ children, action }: MapMessageProps) {
  return (
    <div
      role="status"
      className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground"
    >
      <div className="max-w-md space-y-1">{children}</div>
      {action && (
        <Button size="sm" variant="outline" className="text-foreground" onClick={action.onClick}>
          {action.label}
        </Button>
      )}
    </div>
  );
}
