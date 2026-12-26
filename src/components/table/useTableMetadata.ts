import { useEffect, useState } from "react";
import { db } from "@/services/database";
import type { TableMetadata, TableRef } from "@/types/database";
import { errorToString } from "@/utils/error";

export function useTableMetadata({ schema, name }: TableRef, refreshKey: number) {
  const [version, setVersion] = useState(0);
  const [metadata, setMetadata] = useState<TableMetadata | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    db.tableMetadata({ schema, name }).then(
      (next) => {
        if (!current) return;
        setMetadata(next);
        setError(null);
      },
      (reason) => {
        if (current) setError(errorToString(reason));
      },
    );
    return () => {
      current = false;
    };
  }, [schema, name, version, refreshKey]);

  return { metadata, error, reload: () => setVersion((v) => v + 1) };
}
