import { useState } from "react";
import { Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { errorToString } from "@/utils/error";

interface ConnectionLostProps {
  /** `null` si la conexión no está guardada: sin la contraseña no se puede rehacer. */
  onReconnect: (() => Promise<void>) | null;
  onChoose: () => void;
}

export function ConnectionLost({ onReconnect, onChoose }: ConnectionLostProps) {
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reconnect = async (attempt: () => Promise<void>) => {
    setConnecting(true);
    setError(null);
    try {
      await attempt();
    } catch (reason) {
      setError(errorToString(reason));
    } finally {
      setConnecting(false);
    }
  };

  return (
    <div
      role="alert"
      className="flex shrink-0 items-center gap-3 border-b border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200"
    >
      <Unplug aria-hidden className="h-3.5 w-3.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p>
          <strong className="font-semibold">No hay conexión.</strong>{" "}
          {onReconnect
            ? "Las pestañas siguen abiertas."
            : "Como no está guardada, hay que escribir los datos de nuevo. Tus consultas se conservan."}
        </p>
        {error && <p className="select-text whitespace-pre-line break-words">{error}</p>}
      </div>
      <Button
        variant="outline"
        size="sm"
        className="h-7"
        disabled={connecting}
        onClick={() => (onReconnect ? void reconnect(onReconnect) : onChoose())}
      >
        {connecting ? "Reconectando…" : onReconnect ? "Reconectar" : "Elegir conexión"}
      </Button>
    </div>
  );
}
