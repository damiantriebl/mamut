import { useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";

const ITEM = '[role="treeitem"]';

const level = (item: Element) => Number(item.getAttribute("aria-level"));

/**
 * Árbol con teclado: flechas para moverse, izquierda y derecha para plegar y
 * desplegar (lo hace cada `TreeItem`), Inicio y Fin. Se entra con Tab una sola
 * vez y se vuelve a la última fila usada.
 */
export function Tree({ label, children }: { label: string; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const last = useRef<Element | null>(null);
  const [focusInside, setFocusInside] = useState(false);

  const items = () => Array.from(root.current?.querySelectorAll<HTMLElement>(ITEM) ?? []);

  const onFocus = (event: FocusEvent) => {
    if (event.target !== root.current) {
      if (!root.current?.contains(event.target)) return;
      last.current = event.target.closest(ITEM) ?? last.current;
      setFocusInside(true);
      return;
    }
    const all = items();
    (all.find((item) => item === last.current) ?? all[0])?.focus();
  };

  const onBlur = (event: FocusEvent) => {
    if (!root.current?.contains(event.relatedTarget)) setFocusInside(false);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
    const all = items();
    // Las teclas de los menús, que se dibujan en otro lado, también llegan acá.
    const index = all.indexOf((event.target as Element).closest<HTMLElement>(ITEM)!);
    if (index < 0) return;

    const parent = () => all.slice(0, index).reverse().find((i) => level(i) < level(all[index]));
    const child = () => {
      const next = all[index + 1];
      return next && level(next) > level(all[index]) ? next : undefined;
    };
    const target: Record<string, () => HTMLElement | undefined> = {
      ArrowDown: () => all[index + 1],
      ArrowUp: () => all[index - 1],
      ArrowRight: child,
      ArrowLeft: parent,
      Home: () => all[0],
      End: () => all[all.length - 1],
    };
    if (!(event.key in target)) return;
    event.preventDefault();
    target[event.key]()?.focus();
  };

  return (
    <div
      ref={root}
      role="tree"
      aria-label={label}
      // Con el foco adentro no recibe Tab: si no, Mayús+Tab no podría salir.
      tabIndex={focusInside ? -1 : 0}
      onFocus={onFocus}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
      className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden py-1 focus:outline-none"
    >
      {children}
    </div>
  );
}
