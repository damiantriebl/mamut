import type { LucideIcon } from "lucide-react";

interface CellButtonProps {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
}

/**
 * Botón de ícono dentro de una fila. El ícono se ve siempre, pero solo la fila con foco
 * o bajo el mouse tiene el botón: si no, Tab tendría que pasar por todas las filas.
 */
export function CellButton({ label, icon: Icon, onClick }: CellButtonProps) {
  return (
    <span className="relative inline-flex h-5 w-5 shrink-0 items-center justify-center text-muted-foreground">
      <Icon className="h-3 w-3 opacity-60" aria-hidden />
      <button
        type="button"
        aria-label={label}
        title={label}
        className="invisible absolute inset-0 flex items-center justify-center rounded-sm bg-accent text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring group-focus-within/row:visible group-hover/row:visible"
        onClick={onClick}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        <Icon className="h-3 w-3" aria-hidden />
      </button>
    </span>
  );
}
