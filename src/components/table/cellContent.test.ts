import { expect, it, vi } from "vitest";
import { vectorSummary } from "@/utils/vector";
import { cellContent } from "./cellContent";

vi.mock("@/utils/vector", { spy: true });

it("resume cada vector una sola vez por fila, aunque se dibuje muchas", () => {
  const row = ["[1,2,3,4]", "[5]"];
  for (let i = 0; i < 3; i++) {
    expect(cellContent(row, 0, "vector")).toBe("4 d · [1, 2, 3, …]");
    expect(cellContent(row, 1, "vector")).toBe("1 d · [5]");
  }
  expect(vectorSummary).toHaveBeenCalledTimes(2);
  expect(cellContent(["[9]", "[5]"], 0, "vector")).toBe("1 d · [9]");
});

it("no toca lo demás", () => {
  const row = [null, "[1,2]", "raro", 7];
  expect(cellContent(row, 0, "vector")).toBeNull();
  expect(cellContent(row, 1, "text")).toBe("[1,2]");
  expect(cellContent(row, 1, undefined)).toBe("[1,2]");
  expect(cellContent(row, 2, "vector")).toBe("raro");
  expect(cellContent(row, 3, "int4")).toBe(7);
});
