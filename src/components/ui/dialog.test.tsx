import { useState } from "react";
import { screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { renderApp } from "@/test/render";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./dialog";

function Example() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button>otro</button>
      <button onClick={() => setOpen(true)}>abrir</button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>Título</DialogTitle>
          <DialogDescription>Texto</DialogDescription>
        </DialogContent>
      </Dialog>
    </>
  );
}

it("al cerrar devuelve el foco a lo que abrió el diálogo", async () => {
  const { user } = renderApp(<Example />);
  await user.click(screen.getByRole("button", { name: "abrir" }));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.getByRole("button", { name: "abrir" })).toHaveFocus());
});
