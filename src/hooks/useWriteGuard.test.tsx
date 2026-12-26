import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderApp } from "@/test/render";
import type { Environment } from "@/types/connection";
import { useWriteGuard } from "./useWriteGuard";

function Writer({
  environment,
  always,
  onAnswer,
}: {
  environment: Environment | null;
  always?: boolean;
  onAnswer: (accepted: boolean) => void;
}) {
  const guard = useWriteGuard(environment);
  const write = async () =>
    onAnswer(await guard({ title: "Borrar 1 fila", confirmLabel: "Borrar", always }));
  return <button onClick={write}>escribir</button>;
}

describe("useWriteGuard", () => {
  it("fuera de producción no pregunta", async () => {
    const onAnswer = vi.fn();
    const { user } = renderApp(<Writer environment="development" onAnswer={onAnswer} />);
    await user.click(screen.getByText("escribir"));
    expect(onAnswer).toHaveBeenCalledWith(true);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("en producción avisa y respeta la respuesta", async () => {
    const onAnswer = vi.fn();
    const { user } = renderApp(<Writer environment="production" onAnswer={onAnswer} />);
    await user.click(screen.getByText("escribir"));
    expect(screen.getByRole("dialog")).toHaveTextContent("PRODUCCIÓN");
    expect(onAnswer).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(onAnswer).toHaveBeenCalledWith(false);

    await user.click(screen.getByText("escribir"));
    await user.click(screen.getByRole("button", { name: "Borrar" }));
    expect(onAnswer).toHaveBeenLastCalledWith(true);
  });

  it("con `always` pregunta en cualquier entorno", async () => {
    const onAnswer = vi.fn();
    const { user } = renderApp(<Writer environment="testing" always onAnswer={onAnswer} />);
    await user.click(screen.getByText("escribir"));
    expect(screen.getByRole("dialog")).not.toHaveTextContent("PRODUCCIÓN");
  });

  it("sin entorno también pregunta: podría ser producción", async () => {
    const onAnswer = vi.fn();
    const { user } = renderApp(<Writer environment={null} onAnswer={onAnswer} />);
    await user.click(screen.getByText("escribir"));
    expect(screen.getByRole("dialog")).toHaveTextContent("no está guardada");
    expect(onAnswer).not.toHaveBeenCalled();
  });
});
