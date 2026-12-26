import { useEffect, useRef } from "react";

export interface Shortcut {
  /** Por ejemplo "ctrl+t" o "f1". */
  keys: string;
  action: () => void;
}

export function useKeyboardShortcuts(shortcuts: Shortcut[]) {
  const latest = useRef(shortcuts);
  latest.current = shortcuts;

  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      const pressed = [
        (event.ctrlKey || event.metaKey) && "ctrl",
        event.altKey && "alt",
        event.shiftKey && "shift",
        event.key.toLowerCase(),
      ]
        .filter(Boolean)
        .join("+");
      const shortcut = latest.current.find((s) => s.keys === pressed);
      if (shortcut) {
        event.preventDefault();
        shortcut.action();
      }
    };
    document.addEventListener("keydown", handle);
    return () => document.removeEventListener("keydown", handle);
  }, []);
}
