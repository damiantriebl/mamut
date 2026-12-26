import { useCallback, useEffect, useRef, useState } from "react";
import { ConfirmProvider } from "@/components/ConfirmDialog";
import { ConnectionScreen } from "@/components/connections/ConnectionScreen";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { HelpDialog } from "@/components/HelpDialog";
import { connectionKey } from "@/components/Layout/connectionIdentity";
import { useCloseGuard } from "@/components/Layout/useCloseGuard";
import { whenNoDialog } from "@/components/Layout/whenNoDialog";
import { Workspace } from "@/components/Layout/Workspace";
import LoadingSpinner from "@/components/LoadingSpinner";
import { ToastContainer, ToastProvider, useToast } from "@/components/Toast";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { db } from "@/services/database";
import type { ConnectionStatus } from "@/types/connection";
import { errorToString } from "@/utils/error";

type Screen =
  | { kind: "opening" }
  | { kind: "connections"; error: string | null }
  | { kind: "workspace"; connection: ConnectionStatus };

async function firstScreen(): Promise<Screen> {
  try {
    // Si solo se recargó la ventana, el motor sigue conectado.
    const status = await db.status();
    const connection = status.connected ? status : await db.autoConnect();
    return connection ? { kind: "workspace", connection } : { kind: "connections", error: null };
  } catch (error) {
    return { kind: "connections", error: errorToString(error) };
  }
}

function Screens() {
  const [screen, setScreen] = useState<Screen>({ kind: "opening" });
  const [helpOpen, setHelpOpen] = useState(false);
  const [inTransaction, setInTransaction] = useState(false);
  const { clearToasts } = useToast();
  const opened = useRef(false);
  useCloseGuard(inTransaction);

  useEffect(() => {
    // `StrictMode` monta dos veces en desarrollo y se conectaría dos veces.
    if (opened.current) return;
    opened.current = true;
    void firstScreen().then(setScreen);
  }, []);

  const leaveWorkspace = useCallback(() => {
    // Los avisos eran de esa conexión. Los errores no se van solos y taparían el formulario.
    clearToasts();
    setScreen({ kind: "connections", error: null });
  }, [clearToasts]);

  useKeyboardShortcuts([{ keys: "f1", action: whenNoDialog(() => setHelpOpen(true)) }]);

  return (
    <>
      {screen.kind === "opening" && (
        <div className="flex h-full items-center justify-center">
          <LoadingSpinner text="Conectando…" />
        </div>
      )}
      {screen.kind === "connections" && (
        <ConnectionScreen
          initialError={screen.error}
          onConnected={(connection) => setScreen({ kind: "workspace", connection })}
        />
      )}
      {screen.kind === "workspace" && (
        // Con otra conexión se monta de cero: las pestañas no pasan de una base a otra.
        <Workspace
          key={connectionKey(screen.connection)}
          connection={screen.connection}
          onDisconnected={leaveWorkspace}
          onTransactionChange={setInTransaction}
          onHelp={() => setHelpOpen(true)}
        />
      )}
      <HelpDialog open={helpOpen} onOpenChange={setHelpOpen} />
    </>
  );
}

export function App() {
  return (
    <ErrorBoundary name="La aplicación">
      <ToastProvider>
        <ConfirmProvider>
          <Screens />
        </ConfirmProvider>
        <ToastContainer />
      </ToastProvider>
    </ErrorBoundary>
  );
}
