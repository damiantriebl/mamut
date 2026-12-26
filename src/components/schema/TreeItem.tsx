import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronRight, MoreHorizontal, type LucideIcon } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

export interface MenuAction {
  label: string;
  icon: LucideIcon;
  onSelect: () => void;
  destructive?: boolean;
}

interface TreeItemProps {
  level: number;
  /** Lo que lee un lector de pantalla: nombre y datos de la fila. */
  label: string;
  /** Al pasar el mouse, cuando el texto no entra. */
  title?: string;
  icon?: ReactNode;
  /** Lo que se ve de la fila. */
  content: ReactNode;
  /** `undefined` si no se despliega. */
  open?: boolean;
  onToggle?: () => void;
  /** Clic o Enter. Si falta, despliega. */
  onActivate?: () => void;
  menu?: MenuAction[];
  menuLabel?: string;
  /** Lo que se ve al desplegar. */
  children?: ReactNode;
}

const MENU_BUTTON =
  "absolute right-1 top-1 flex h-5 w-6 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground focus:outline-none";

/** Se monta solo al abrirlo: uno por fila haría lento buscar entre cientos de tablas. */
function RowMenu({
  label,
  actions,
  onClose,
  returnFocus,
}: {
  label?: string;
  actions: MenuAction[];
  onClose: () => void;
  returnFocus: () => void;
}) {
  const chosen = useRef<() => void>();
  return (
    <DropdownMenu open onOpenChange={(open) => !open && onClose()}>
      <DropdownMenuTrigger tabIndex={-1} aria-label={label} className={MENU_BUTTON}>
        <MoreHorizontal className="h-4 w-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        // La acción espera a que el menú se cierre y devuelva el foco a la fila:
        // así, si abre un diálogo, también vuelve ahí al cerrarlo.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
          chosen.current?.();
        }}
      >
        {actions.map(({ label: text, icon: Icon, onSelect, destructive }) => (
          <DropdownMenuItem
            key={text}
            onSelect={() => (chosen.current = onSelect)}
            className={cn(destructive && "text-red-300 focus:text-red-300")}
          >
            <Icon className="h-4 w-4" />
            {text}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function TreeItem({
  level,
  label,
  title,
  icon,
  content,
  open,
  onToggle,
  onActivate,
  menu,
  menuLabel,
  children,
}: TreeItemProps) {
  const row = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const activate = onActivate ?? onToggle;

  const onKeyDown = (event: KeyboardEvent) => {
    // Con modificadores son atajos de la aplicación.
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const toggles =
      (event.key === "ArrowRight" && open === false) || (event.key === "ArrowLeft" && open === true);
    if (toggles && onToggle) {
      event.preventDefault();
      onToggle();
    } else if ((event.key === "Enter" || event.key === " ") && event.target === event.currentTarget) {
      event.preventDefault();
      activate?.();
    }
  };

  return (
    <>
      <div className="group relative">
        <div
          ref={row}
          role="treeitem"
          aria-level={level}
          aria-label={label}
          aria-expanded={open}
          tabIndex={-1}
          title={title}
          onClick={activate}
          onKeyDown={onKeyDown}
          onContextMenu={(event) => {
            if (!menu) return;
            event.preventDefault();
            setMenuOpen(true);
          }}
          style={{ paddingLeft: level * 12 - 4 }}
          className={cn(
            "flex h-7 select-none items-center gap-1.5 text-sm hover:bg-accent focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
            activate ? "cursor-pointer" : "cursor-default",
            menu ? "pr-8" : "pr-2",
            menuOpen && "bg-accent",
          )}
        >
          {open === undefined ? (
            <span className="w-4 shrink-0" />
          ) : (
            <button
              type="button"
              tabIndex={-1}
              aria-label={open ? "Plegar" : "Desplegar"}
              title={open ? "Plegar" : "Desplegar"}
              onClick={(event) => {
                event.stopPropagation();
                onToggle?.();
              }}
              className="flex h-5 w-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
            >
              <ChevronRight className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-90")} />
            </button>
          )}
          {icon}
          {content}
        </div>
        {menu && !menuOpen && (
          <button
            type="button"
            // Con teclado se abre desde la fila, con la tecla Menú o Mayús+F10.
            tabIndex={-1}
            aria-haspopup="menu"
            aria-label={menuLabel}
            title={menuLabel}
            onClick={() => setMenuOpen(true)}
            className={cn(MENU_BUTTON, "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100")}
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>
        )}
        {menu && menuOpen && (
          <RowMenu
            label={menuLabel}
            actions={menu}
            onClose={() => setMenuOpen(false)}
            returnFocus={() => row.current?.focus()}
          />
        )}
      </div>
      {open && (
        <div role="group" aria-label={label}>
          {children}
        </div>
      )}
    </>
  );
}
