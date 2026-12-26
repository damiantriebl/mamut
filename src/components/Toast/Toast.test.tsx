import { useEffect } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastContainer, ToastProvider, useToast } from ".";

type ToastInput = Parameters<ReturnType<typeof useToast>["addToast"]>[0];
let addToast: (toast: ToastInput) => void;
const effect = vi.fn();

function Consumer() {
  const toast = useToast();
  addToast = toast.addToast;
  useEffect(() => effect(), [toast.addToast, toast.removeToast]);
  return null;
}

const show = (toast: ToastInput) => act(() => addToast(toast));
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
  render(
    <ToastProvider>
      <Consumer />
      <ToastContainer />
    </ToastProvider>,
  );
});
afterEach(() => vi.useRealTimers());

describe("avisos", () => {
  it("un aviso común se anuncia y se va solo", () => {
    show({ type: "success", title: "Listo", message: "Se guardó." });
    expect(screen.getByRole("status")).toHaveTextContent("ListoSe guardó.");
    wait(5000);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("un error queda hasta que se cierra", () => {
    show({ type: "error", message: "Falló." });
    wait(60_000);
    expect(screen.getByRole("alert")).toHaveTextContent("Falló.");
    fireEvent.click(screen.getByRole("button", { name: "Cerrar aviso" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("no se va mientras se lo está leyendo", () => {
    show({ type: "info", message: "Una ruta larga" });
    fireEvent.mouseEnter(screen.getByRole("status"));
    wait(60_000);
    expect(screen.getByRole("status")).toBeInTheDocument();
    fireEvent.mouseLeave(screen.getByRole("status"));
    wait(5000);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("cerrar uno no toca a los demás ni deja su temporizador", () => {
    show({ type: "info", message: "uno" });
    show({ type: "info", message: "dos" });
    fireEvent.click(screen.getAllByRole("button", { name: "Cerrar aviso" })[0]);
    expect(screen.getByRole("status")).toHaveTextContent("dos");
    expect(vi.getTimerCount()).toBe(1);
  });

  it("agregar avisos no vuelve a ejecutar los efectos que dependen de `addToast`", () => {
    show({ type: "info", message: "uno" });
    show({ type: "error", message: "dos" });
    expect(effect).toHaveBeenCalledTimes(1);
  });
});
