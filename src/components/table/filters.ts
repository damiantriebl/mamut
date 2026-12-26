import type { ColumnInfo, Filter, FilterOperator } from "@/types/database";
import { isTextColumn } from "./columns";

export const OPERATOR_LABELS: Record<FilterOperator, string> = {
  "=": "es igual a",
  "<>": "es distinto de",
  ">": "es mayor que",
  "<": "es menor que",
  ">=": "es mayor o igual que",
  "<=": "es menor o igual que",
  CONTAINS: "contiene",
  LIKE: "cumple el patrón (LIKE)",
  ILIKE: "cumple el patrón, sin mirar mayúsculas (ILIKE)",
  "IS NULL": "es NULL",
  "IS NOT NULL": "no es NULL",
};

export const OPERATORS = Object.keys(OPERATOR_LABELS) as FilterOperator[];

export const needsValue = (operator: FilterOperator) =>
  operator !== "IS NULL" && operator !== "IS NOT NULL";

/** Buscar texto vacío solo tiene sentido en columnas de texto. */
export const canApply = (operator: FilterOperator, value: string, column?: ColumnInfo) =>
  !needsValue(operator) || value !== "" || (column !== undefined && isTextColumn(column));

/** `email contiene "gmail"`, `borrado_en es NULL` */
export function describeFilter({ column, operator, value }: Filter) {
  const label = `${column} ${OPERATOR_LABELS[operator]}`;
  return needsValue(operator) ? `${label} "${value}"` : label;
}
