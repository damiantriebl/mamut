import { useState } from "react";

export interface OpenNodes {
  isOpen: (key: string, byDefault: boolean) => boolean;
  toggle: (key: string, byDefault: boolean) => void;
}

/**
 * Secciones y esquemas desplegados. Una búsqueda abre todo, y lo que se pliega
 * mientras tanto vale solo para ella: al borrarla vuelve lo que había antes.
 */
export function useOpenNodes(search: string): OpenNodes {
  const [changed, setChanged] = useState<Record<string, boolean>>({});
  const scoped = (key: string) => `${search}|${key}`;
  const isOpen = (key: string, byDefault: boolean) =>
    changed[scoped(key)] ?? (search !== "" || byDefault);

  return {
    isOpen,
    toggle: (key, byDefault) =>
      setChanged((previous) => ({ ...previous, [scoped(key)]: !isOpen(key, byDefault) })),
  };
}
