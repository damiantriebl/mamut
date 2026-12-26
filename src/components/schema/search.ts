import type { TableRef } from "@/types/database";

const normalize = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();

/** Busca en el nombre. Con un punto también mira el esquema: "ventas.ped". */
export function matches({ schema, name }: TableRef, search: string) {
  const text = search.includes(".") ? `${schema}.${name}` : name;
  return normalize(text).includes(normalize(search));
}
