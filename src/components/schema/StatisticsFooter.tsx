import type { DatabaseStatistics } from "@/types/database";
import { formatBytes, plural } from "@/utils/format";
import { LoadError } from "./Section";
import type { Loaded } from "./useLoad";

export function StatisticsFooter({ loaded }: { loaded: Loaded<DatabaseStatistics> }) {
  const { data, error } = loaded;
  return (
    <footer className="border-t text-xs text-muted-foreground">
      {error && <LoadError message="No se pudieron leer las estadísticas." loaded={loaded} />}
      {data && (
        <p className="px-3 py-2 tabular-nums" aria-label="Estadísticas de la base">
          {[
            formatBytes(data.database_size),
            plural(data.table_count, "tabla"),
            plural(data.index_count, "índice"),
            plural(data.schema_count, "esquema"),
          ].join(" · ")}
        </p>
      )}
    </footer>
  );
}
