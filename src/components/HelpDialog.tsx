import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const SECTIONS: { title: string; shortcuts: [keys: string[], action: string][] }[] = [
  {
    title: "Pestañas y ventana",
    shortcuts: [
      [["Ctrl", "T"], "Nueva consulta"],
      [["Ctrl", "W"], "Cerrar la pestaña"],
      [["Ctrl", "Tab"], "Pestaña siguiente"],
      [["Ctrl", "Mayús", "Tab"], "Pestaña anterior"],
      [["Ctrl", "B"], "Mostrar u ocultar el explorador"],
      [["F1"], "Abrir esta ayuda"],
    ],
  },
  {
    title: "Consulta",
    shortcuts: [[["Ctrl", "Enter"], "Ejecutar todo, o solo el texto seleccionado"]],
  },
  {
    title: "Tabla",
    shortcuts: [
      [["Flechas"], "Moverse entre celdas"],
      [["Enter"], "Editar la celda (también con doble clic)"],
      [["Ctrl", "Enter"], "Guardar la celda"],
      [["Escape"], "Cancelar la edición"],
      [["Ctrl", "C"], "Copiar la celda"],
    ],
  },
];

const NOTES = [
  "Las consultas que dejás abiertas vuelven al entrar a la misma conexión, salvo las que llevan una contraseña.",
  "Con BEGIN abrís una transacción; Confirmar y Revertir aparecen arriba.",
  "En una conexión marcada como Producción, cada escritura pide confirmación.",
];

interface HelpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function HelpDialog({ open, onOpenChange }: HelpDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100vh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Ayuda</DialogTitle>
          <DialogDescription>Atajos de teclado y algunas cosas para saber.</DialogDescription>
        </DialogHeader>
        {SECTIONS.map(({ title, shortcuts }) => (
          <section key={title} className="space-y-1.5">
            <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
            <dl className="space-y-1 text-sm">
              {shortcuts.map(([keys, action]) => (
                <div key={action} className="flex items-center justify-between gap-4">
                  <dt>{action}</dt>
                  <dd className="flex shrink-0 gap-1">
                    {keys.map((key) => (
                      <kbd
                        key={key}
                        className="rounded border bg-muted/40 px-1.5 py-0.5 font-mono text-xs"
                      >
                        {key}
                      </kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <ul className="list-disc space-y-1 border-t pl-4 pt-3 text-xs text-muted-foreground">
          {NOTES.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
