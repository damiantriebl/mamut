import { Copy, Loader2, MoreHorizontal, Pencil, Star, Trash2 } from "lucide-react";
import { useRef } from "react";
import { EnvironmentBadge } from "@/components/EnvironmentBadge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { ConnectionProfile } from "@/types/connection";
import { formatRelative } from "@/utils/format";
import { describeAccess } from "./connectionDraft";
import { ErrorNote } from "./ErrorNote";

export interface ConnectionRowActions {
  onConnect: (profile: ConnectionProfile) => void;
  onToggleFavorite: (profile: ConnectionProfile) => void;
  onEdit: (profile: ConnectionProfile) => void;
  onDuplicate: (profile: ConnectionProfile) => void;
  /** Termina cuando se borró o se canceló. */
  onDelete: (profile: ConnectionProfile) => Promise<void>;
}

interface ConnectionRowProps extends ConnectionRowActions {
  profile: ConnectionProfile;
  connecting: boolean;
  /** Hay otra operación en curso, en esta conexión o en cualquier otra. */
  disabled: boolean;
  editing: boolean;
  error: string | null;
}

export function ConnectionRow({
  profile,
  connecting,
  disabled,
  editing,
  error,
  onConnect,
  onToggleFavorite,
  onEdit,
  onDuplicate,
  onDelete,
}: ConnectionRowProps) {
  const { name, isFavorite } = profile;
  const access = describeAccess(profile.config);
  const notes = [
    profile.lastUsed ? `Último uso: ${formatRelative(profile.lastUsed)}` : "Sin usar",
    profile.autoConnect && "Se conecta al abrir",
    profile.folder,
    ...(profile.tags ?? []).map((tag) => `#${tag}`),
  ].filter(Boolean);

  const menuButton = useRef<HTMLButtonElement>(null);
  const remove = async () => {
    await onDelete(profile);
    menuButton.current?.focus();
  };

  return (
    <li className={cn("border-b px-3 py-2", editing && "bg-accent/50")}>
      <div className="flex items-center gap-2">
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 shrink-0 text-muted-foreground"
          aria-label={`Favorita: ${name}`}
          aria-pressed={isFavorite}
          title={
            editing
              ? "La estás editando: cambialo en el formulario"
              : isFavorite
                ? "Quitar de favoritas"
                : "Marcar como favorita"
          }
          disabled={disabled || editing}
          onClick={() => onToggleFavorite(profile)}
        >
          <Star className={cn(isFavorite && "fill-amber-400 text-amber-400")} />
        </Button>

        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-medium" title={name}>
              {name}
            </span>
            <EnvironmentBadge environment={profile.environment} className="shrink-0" />
          </div>
          <p className="truncate font-mono text-xs text-muted-foreground" title={access}>
            {access}
          </p>
          <p className="truncate text-xs text-muted-foreground">{notes.join(" · ")}</p>
        </div>

        <Button
          size="sm"
          variant="secondary"
          className="shrink-0"
          aria-label={`${connecting ? "Conectando a" : "Conectar a"} ${name}`}
          disabled={disabled}
          onClick={() => onConnect(profile)}
        >
          {connecting && <Loader2 className="animate-spin" />}
          {connecting ? "Conectando…" : "Conectar"}
        </Button>

        {/* No modal: al cerrarse no le saca el foco al formulario que abre Editar. */}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              ref={menuButton}
              variant="ghost"
              size="icon"
              className="h-8 w-8 shrink-0"
              aria-label={`Más acciones para ${name}`}
              title="Más acciones"
              disabled={disabled}
            >
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => onEdit(profile)}>
              <Pencil /> Editar
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onDuplicate(profile)}>
              <Copy /> Duplicar en el formulario
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-red-300 focus:text-red-200" onSelect={remove}>
              <Trash2 /> Borrar…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {error && <ErrorNote message={error} className="mt-2" />}
    </li>
  );
}
