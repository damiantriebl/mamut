import { useEffect, useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Un error en su lugar, con las acciones que ayuden a resolverlo. */
export function ErrorNote({
  message,
  children,
  className,
}: {
  message: string;
  children?: ReactNode;
  className?: string;
}) {
  const note = useRef<HTMLDivElement>(null);

  // El botón que se apretó quedó deshabilitado mientras trabajaba y soltó el foco:
  // sin esto, quien usa el teclado vuelve a empezar desde arriba.
  useEffect(() => {
    if (document.activeElement === document.body) note.current?.focus();
  }, [message]);

  return (
    <div
      ref={note}
      role="alert"
      tabIndex={-1}
      className={cn(
        "flex items-start gap-2 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        className,
      )}
    >
      <p className="min-w-0 flex-1 whitespace-pre-line break-words">{message}</p>
      {children}
    </div>
  );
}
