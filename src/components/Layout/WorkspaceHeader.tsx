import {
  AlertTriangle,
  Check,
  Database,
  HelpCircle,
  LogOut,
  PanelLeft,
  PanelLeftClose,
  Undo2,
} from "lucide-react";
import { EnvironmentBadge } from "@/components/EnvironmentBadge";
import { Button } from "@/components/ui/button";
import type { ConnectionStatus } from "@/types/connection";
import { describeTarget } from "./connectionIdentity";

interface WorkspaceHeaderProps {
  connection: ConnectionStatus;
  inTransaction: boolean;
  busy: boolean;
  sidebarVisible: boolean;
  onToggleSidebar: () => void;
  onCommit: () => void;
  onRollback: () => void;
  onDisconnect: () => void;
  onHelp: () => void;
}

export function WorkspaceHeader({
  connection,
  inTransaction,
  busy,
  sidebarVisible,
  onToggleSidebar,
  onCommit,
  onRollback,
  onDisconnect,
  onHelp,
}: WorkspaceHeaderProps) {
  const { profileName, environment } = connection;
  const target = describeTarget(connection);
  const toggleLabel = `${sidebarVisible ? "Ocultar" : "Mostrar"} el explorador`;

  return (
    <header className="shrink-0">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <Button
          variant="ghost"
          size="sm"
          className="px-2"
          aria-label={toggleLabel}
          aria-expanded={sidebarVisible}
          title={`${toggleLabel} (Ctrl+B)`}
          onClick={onToggleSidebar}
        >
          {sidebarVisible ? <PanelLeftClose aria-hidden /> : <PanelLeft aria-hidden />}
        </Button>
        <Database aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
        <h1 className="min-w-0 truncate font-medium" title={target}>
          {profileName ?? target}
        </h1>
        {environment && <EnvironmentBadge environment={environment} className="shrink-0" />}
        {profileName && (
          <span className="min-w-0 truncate text-xs text-muted-foreground" title={target}>
            {target}
          </span>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-2">
          {inTransaction && (
            <div
              role="group"
              aria-label="Transacción"
              className="flex h-8 items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 pl-3 pr-px"
            >
              <span role="status" className="text-xs font-medium text-amber-300">
                Transacción abierta
              </span>
              <Button size="sm" className="h-7" disabled={busy} onClick={onCommit}>
                <Check aria-hidden />
                Confirmar
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-7"
                disabled={busy}
                onClick={onRollback}
              >
                <Undo2 aria-hidden />
                Revertir
              </Button>
            </div>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="px-2"
            aria-label="Ayuda"
            title="Ayuda (F1)"
            onClick={onHelp}
          >
            <HelpCircle aria-hidden />
          </Button>
          <Button
            variant="outline"
            size="sm"
            title="Desconectar y elegir otra conexión"
            disabled={busy}
            onClick={onDisconnect}
          >
            <LogOut aria-hidden />
            Desconectar
          </Button>
        </div>
      </div>
      {environment === "production" && (
        <p
          role="note"
          className="flex items-center gap-2 border-b border-red-500/50 bg-red-500/15 px-3 py-1 text-xs text-red-200"
        >
          <AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0" />
          <span>
            <strong className="font-semibold">Estás en PRODUCCIÓN.</strong> Los cambios afectan datos
            reales.
          </span>
        </p>
      )}
    </header>
  );
}
