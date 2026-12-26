import type { ExportFormat } from "@/types/database";

interface FormatInfo {
  value: ExportFormat;
  label: string;
  description: string;
  extension: string;
  /** Necesita una tabla de origen: el resultado de una consulta no la tiene. */
  tableOnly: boolean;
}

export const EXPORT_FORMATS: FormatInfo[] = [
  {
    value: "csv",
    label: "CSV",
    description: "Para abrir en una planilla o cargar en otro programa.",
    extension: "csv",
    tableOnly: false,
  },
  {
    value: "json",
    label: "JSON",
    description: "Una lista con un objeto por fila, para usar desde código.",
    extension: "json",
    tableOnly: false,
  },
  {
    value: "sql_insert",
    label: "SQL: solo datos",
    description: "Agrega las filas a una tabla que ya existe.",
    extension: "sql",
    tableOnly: true,
  },
  {
    value: "sql_seed",
    label: "SQL: datos sin duplicar",
    description: "Agrega las filas y saltea las que ya estén (ON CONFLICT DO NOTHING).",
    extension: "sql",
    tableOnly: true,
  },
  {
    value: "sql_backup",
    label: "SQL: respaldo completo",
    description: "Estructura, índices y datos, para recrear la tabla en otra base.",
    extension: "sql",
    tableOnly: true,
  },
];

/** "clientes_2026-03-09.csv", con la fecha local. */
export function exportFileName(name: string, format: ExportFormat, date = new Date()): string {
  const extension = EXPORT_FORMATS.find((f) => f.value === format)?.extension;
  // Windows no acepta estos caracteres ni los de control.
  const safe = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_");
  // El formato sueco es AAAA-MM-DD; `toISOString` daría la fecha en UTC.
  return `${safe}_${date.toLocaleDateString("sv-SE")}.${extension}`;
}
