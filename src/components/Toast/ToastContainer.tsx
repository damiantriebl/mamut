import { Toast } from "./Toast";
import { useToast } from "./ToastContext";

export function ToastContainer() {
  const { toasts, removeToast } = useToast();
  if (toasts.length === 0) return null;

  // Abajo a la derecha, por encima del paginador: arriba taparía Confirmar, Revertir y
  // Desconectar. Con un diálogo abierto, Radix apaga los clics de la página y hay que
  // reactivarlos.
  return (
    <div className="pointer-events-auto fixed bottom-14 right-4 z-[60] flex max-h-[calc(100vh-5rem)] w-96 max-w-[calc(100vw-2rem)] flex-col gap-2 overflow-y-auto">
      {toasts.map((toast) => (
        <Toast key={toast.id} toast={toast} onRemove={removeToast} />
      ))}
    </div>
  );
}
