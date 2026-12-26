import type { CellValue, ForeignKeyInfo, RowValues, TableMetadata } from "@/types/database";

/**
 * Valores de la clave primaria de una fila. Es `null` si la tabla no tiene, o si a los datos
 * les falta alguna de sus columnas: una clave incompleta alcanzaría a muchas filas.
 */
export function rowKey(
  row: CellValue[],
  columns: string[],
  metadata: TableMetadata,
): RowValues | null {
  const names = metadata.columns.filter((c) => c.is_primary_key).map((c) => c.name);
  if (names.length === 0 || names.some((name) => !columns.includes(name))) return null;
  return Object.fromEntries(names.map((name) => [name, row[columns.indexOf(name)]]));
}

/** Las dos claves salen de `rowKey`, así que sus columnas vienen en el mismo orden. */
export const isSameKey = (a: RowValues | null, b: RowValues) =>
  JSON.stringify(a) === JSON.stringify(b);

/** NULL y texto vacío se tienen que distinguir también en los mensajes. */
export const describeValue = (value: CellValue) =>
  value === null ? "NULL" : value === "" ? "(texto vacío)" : String(value);

/** Una línea por columna: `id = 7`. */
export const describeValues = (values: RowValues) =>
  Object.entries(values)
    .map(([column, value]) => `${column} = ${describeValue(value)}`)
    .join("\n");

export interface Reference {
  foreignKey: ForeignKeyInfo;
  /** Valores de la clave en la tabla referenciada. */
  values: RowValues;
}

/** Filas relacionadas desde una celda. Con algún NULL en la clave no hay relación. */
export function referencesFrom(
  column: string,
  row: CellValue[],
  columns: string[],
  foreignKeys: ForeignKeyInfo[],
): Reference[] {
  return foreignKeys
    .filter((foreignKey) => foreignKey.columns.includes(column))
    .map((foreignKey) => ({
      foreignKey,
      values: Object.fromEntries(
        foreignKey.referenced_columns.map((referenced, i) => [
          referenced,
          row[columns.indexOf(foreignKey.columns[i])] ?? null,
        ]),
      ),
    }))
    .filter(({ values }) => Object.values(values).every((value) => value !== null));
}
