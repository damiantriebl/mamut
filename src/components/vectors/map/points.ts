import type { CellValue, RowValues } from "@/types/database";
import type { MapPoint } from "@/types/vectors";
import { describeKey } from "../rows";

/** Las claves del mapa y las de la búsqueda se comparan por contenido, no por orden. */
export const keyId = (key: RowValues) =>
  JSON.stringify(
    Object.entries(key)
      .map(([column, value]) => [column, value === null ? null : String(value)])
      .sort(([a], [b]) => (a! < b! ? -1 : 1)),
  );

/** Reconoce la misma fila en otro mapa. En una vista solo queda comparar lo que se ve. */
export const pointId = ({ key, x, y, label }: MapPoint) =>
  key ? keyId(key) : JSON.stringify([x, y, label]);

export const rowText = (label: CellValue, key: RowValues | null) =>
  label !== null && label !== ""
    ? String(label)
    : key
      ? describeKey(key)
      : "Fila sin texto";

export const valueText = (value: CellValue) =>
  value === null ? "NULL" : value === "" ? "(texto vacío)" : String(value);
