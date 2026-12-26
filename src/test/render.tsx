import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { ConfirmProvider } from "@/components/ConfirmDialog";
import { ToastContainer, ToastProvider } from "@/components/Toast";

/** Dibuja con los mismos proveedores que la aplicación. */
export function renderApp(ui: ReactElement) {
  const user = userEvent.setup();
  const view = render(ui, {
    wrapper: ({ children }) => (
      <ToastProvider>
        <ConfirmProvider>{children}</ConfirmProvider>
        <ToastContainer />
      </ToastProvider>
    ),
  });
  return { user, ...view };
}
