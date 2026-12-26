import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";

interface PanelErrorProps {
  title: string;
  message: string;
  action: { label: string; onClick: () => void };
}

/** Error que se queda en el panel hasta que se resuelve o se descarta. */
export function PanelError({ title, message, action }: PanelErrorProps) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 border-b border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-400"
    >
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium">{title}</p>
        <p className="max-h-24 select-text overflow-y-auto whitespace-pre-line break-words">
          {message}
        </p>
      </div>
      <Button size="sm" variant="outline" className="h-7 text-foreground" onClick={action.onClick}>
        {action.label}
      </Button>
    </div>
  );
}
