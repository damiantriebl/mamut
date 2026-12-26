import type { CellValue } from "@/types/database";

/** Más que esto no entra en una celda, y un JSON de varios MB trabaría la grilla. */
const MAX_LENGTH = 500;

/** Un valor en una sola línea, recortado. */
export function CellText({ value, alignRight }: { value: CellValue; alignRight?: boolean }) {
  return (
    <span
      className={`min-w-0 flex-1 truncate ${alignRight ? "text-right" : ""} ${
        value === null ? "italic text-muted-foreground/70" : ""
      }`}
    >
      {value === null ? "NULL" : String(value).slice(0, MAX_LENGTH)}
    </span>
  );
}
