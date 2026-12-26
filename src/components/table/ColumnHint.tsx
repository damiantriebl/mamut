import { KeyRound, Link2 } from "lucide-react";
import type { TableMetadata } from "@/types/database";

/** Marca las columnas que son parte de la clave primaria o de una clave foránea. */
export function ColumnHint({ name, metadata }: { name: string; metadata: TableMetadata }) {
  const isPrimaryKey = metadata.columns.some((c) => c.name === name && c.is_primary_key);
  const targets = metadata.foreign_keys
    .filter((fk) => fk.columns.includes(name))
    .map((fk) => `${fk.referenced_schema}.${fk.referenced_table}`);

  return (
    <>
      {isPrimaryKey && (
        <span role="img" aria-label="Clave primaria" title="Clave primaria">
          <KeyRound className="h-3 w-3 text-muted-foreground" aria-hidden />
        </span>
      )}
      {targets.length > 0 && (
        <span
          role="img"
          aria-label="Clave foránea"
          title={`Clave foránea a ${targets.join(" y a ")}`}
        >
          <Link2 className="h-3 w-3 text-muted-foreground" aria-hidden />
        </span>
      )}
    </>
  );
}
