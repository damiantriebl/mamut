import { createEvent, fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "@/test/render";
import { SplitPane } from "./SplitPane";

const position = () => Number(screen.getByRole("separator").getAttribute("aria-valuenow"));

describe("SplitPane", () => {
  beforeEach(() => {
    renderApp(<SplitPane label="Alto del editor" top={<p>arriba</p>} bottom={<p>abajo</p>} />);
  });

  it("se mueve con las flechas y respeta los límites", () => {
    const separator = screen.getByRole("separator", { name: "Alto del editor" });
    expect(separator).toHaveAttribute("tabindex", "0");

    const start = position();
    fireEvent.keyDown(separator, { key: "ArrowDown" });
    expect(position()).toBeGreaterThan(start);
    fireEvent.keyDown(separator, { key: "ArrowUp" });
    fireEvent.keyDown(separator, { key: "ArrowUp" });
    expect(position()).toBeLessThan(start);

    fireEvent.keyDown(separator, { key: "Home" });
    const min = position();
    fireEvent.keyDown(separator, { key: "ArrowUp" });
    expect(position()).toBe(min);
    fireEvent.keyDown(separator, { key: "End" });
    const max = position();
    fireEvent.keyDown(separator, { key: "ArrowDown" });
    expect(position()).toBe(max);
    expect(min).toBeGreaterThan(0);
    expect(max).toBeLessThan(100);
  });

  it("sigue al puntero solo mientras se arrastra", () => {
    const separator = screen.getByRole("separator");
    let captured = false;
    separator.setPointerCapture = () => (captured = true);
    separator.hasPointerCapture = () => captured;
    vi.spyOn(separator.parentElement!, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 100, 800, 1000),
    );
    // jsdom no pasa las coordenadas a los eventos de puntero.
    const move = (clientY: number) => {
      const event = createEvent.pointerMove(separator);
      Object.defineProperty(event, "clientY", { value: clientY });
      fireEvent(separator, event);
    };

    const start = position();
    move(400);
    expect(position()).toBe(start);

    fireEvent.pointerDown(separator);
    move(400);
    expect(position()).toBe(30);
  });
});
