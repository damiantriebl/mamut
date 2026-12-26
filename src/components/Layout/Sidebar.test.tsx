import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { Sidebar } from "./Sidebar";

const separator = () => screen.getByRole("separator");
const width = () => Number(separator().getAttribute("aria-valuenow"));

beforeEach(() => {
  // jsdom no tiene captura del puntero.
  Element.prototype.setPointerCapture = vi.fn();
});

it("se ajusta con el teclado dentro de los límites y se recuerda", () => {
  const { unmount } = render(<Sidebar visible>árbol</Sidebar>);
  const initial = width();
  fireEvent.keyDown(separator(), { key: "ArrowRight" });
  expect(width()).toBeGreaterThan(initial);
  fireEvent.keyDown(separator(), { key: "Home" });
  const smallest = width();
  fireEvent.keyDown(separator(), { key: "ArrowLeft" });
  expect(width()).toBe(smallest);

  unmount();
  render(<Sidebar visible>árbol</Sidebar>);
  expect(width()).toBe(smallest);
});

it("se ajusta arrastrando y para al soltar", () => {
  render(<Sidebar visible>árbol</Sidebar>);
  const initial = width();
  fireEvent.pointerMove(separator(), { clientX: 400 });
  expect(width()).toBe(initial);
  fireEvent.pointerDown(separator(), { button: 0, pointerId: 1 });
  fireEvent.pointerMove(separator(), { clientX: 400 });
  expect(width()).toBe(400);
  fireEvent.lostPointerCapture(separator());
  fireEvent.pointerMove(separator(), { clientX: 300 });
  expect(width()).toBe(400);
});

it("un ancho guardado inválido no lo rompe", () => {
  localStorage.setItem("sidebar:width", '"ancho"');
  render(<Sidebar visible>árbol</Sidebar>);
  expect(width()).toBeGreaterThan(0);
});

it("oculto sigue montado", () => {
  render(<Sidebar visible={false}>árbol</Sidebar>);
  expect(screen.getByText("árbol")).not.toBeVisible();
});
