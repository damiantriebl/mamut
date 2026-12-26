import { useEffect, useRef } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useConfirm } from "@/components/ConfirmDialog";
import { useToast } from "@/components/Toast";
import { errorToString } from "@/utils/error";

/**
 * Pregunta antes de cerrar la ventana con una transacción abierta.
 *
 * Con alguien escuchando, Tauri deja de cerrarla por su cuenta y hay que hacerlo desde
 * acá, con el permiso `core:window:allow-destroy`. Se escucha siempre, y no solo con una
 * transacción: Tauri conserva a los que escuchaban antes de recargar la página (F5), y
 * sin nadie que respondiera por ellos la ventana no se podría cerrar más.
 */
export function useCloseGuard(inTransaction: boolean) {
  const confirm = useConfirm();
  const { addToast } = useToast();
  const mustAsk = useRef(inTransaction);
  mustAsk.current = inTransaction;

  useEffect(() => {
    const report = (title: string) => (error: unknown) =>
      addToast({ type: "error", title, message: errorToString(error) });

    const listen = async () => {
      const appWindow = getCurrentWindow();
      return appWindow.onCloseRequested(async (event) => {
        event.preventDefault();
        const accepted =
          !mustAsk.current ||
          (await confirm({
            title: "Hay una transacción abierta",
            description: "Si cerrás la aplicación, se pierden los cambios sin confirmar.",
            confirmLabel: "Cerrar igual",
            destructive: true,
          }));
        if (accepted) await appWindow.destroy().catch(report("No se pudo cerrar la ventana"));
      });
    };

    const listening = listen();
    listening.catch(report("Si cerrás la ventana, no vas a ver el aviso de transacción abierta"));
    return () => {
      // Si no llegó a escuchar, el error ya se mostró arriba.
      listening.then((stop) => stop()).catch(() => {});
    };
  }, [confirm, addToast]);
}
