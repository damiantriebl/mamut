import { Component, type ReactNode } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

interface ErrorBoundaryProps {
  /** Qué parte se rompió, por ejemplo "La aplicación" o "Consulta 1". */
  name: string;
  children: ReactNode;
}

/**
 * Contiene el error de una parte de la pantalla. No muestra el mensaje original:
 * podría traer datos de la base.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        role="alert"
        className="flex h-full min-h-0 flex-col items-center justify-center gap-3 p-6 text-center text-sm"
      >
        <AlertTriangle aria-hidden className="h-6 w-6 text-amber-400" />
        <div className="space-y-1">
          <p className="font-medium">{this.props.name} tuvo un problema y no se puede mostrar.</p>
          <p className="text-muted-foreground">
            El error es de la pantalla, no de la base de datos.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => this.setState({ failed: false })}>
          <RefreshCw aria-hidden />
          Reintentar
        </Button>
      </div>
    );
  }
}
