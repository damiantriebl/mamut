import { useId, type ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

interface ControlProps {
  id: string;
  "aria-invalid": boolean;
  "aria-describedby": string;
}

interface FieldProps {
  label: string;
  error?: string;
  /** Algo que conviene saber antes de seguir, pero que no impide probar. */
  warning?: string;
  hint?: ReactNode;
  className?: string;
  children: (control: ControlProps) => ReactNode;
}

/** Etiqueta, control y, debajo, un solo mensaje: el error, el aviso o la ayuda. */
export function Field({ label, error, warning, hint, className, children }: FieldProps) {
  const id = useId();
  const messageId = `${id}-message`;
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children({ id, "aria-invalid": Boolean(error), "aria-describedby": messageId })}
      <div id={messageId} className="text-xs text-muted-foreground">
        <span aria-live="polite" className={error ? "text-red-300" : "text-amber-300"}>
          {error || warning}
        </span>
        {!error && !warning && hint}
      </div>
    </div>
  );
}
