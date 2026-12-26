import { useState } from "react";
import LoadingSpinner from "@/components/LoadingSpinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ENVIRONMENT_LABELS, type ConnectionProfile } from "@/types/connection";
import { ConnectionRow, type ConnectionRowActions } from "./ConnectionRow";
import { ErrorNote } from "./ErrorNote";

/** Con menos conexiones se encuentran más rápido mirando que escribiendo. */
const SEARCH_FROM = 6;

interface SavedConnectionsProps extends ConnectionRowActions {
  profiles: ConnectionProfile[] | null;
  loadError: string | null;
  onReload: () => void;
  busy: boolean;
  connectingId: string | null;
  editingId: string | null;
  rowError: { id: string; message: string } | null;
}

export function SavedConnections({
  profiles,
  loadError,
  onReload,
  busy,
  connectingId,
  editingId,
  rowError,
  ...actions
}: SavedConnectionsProps) {
  const [search, setSearch] = useState("");
  const canSearch = (profiles?.length ?? 0) >= SEARCH_FROM;
  // Si se borran varias y el buscador se va, su texto no tiene que seguir filtrando.
  const visible = canSearch ? profiles?.filter((p) => matches(p, search)) : profiles;

  return (
    <section aria-labelledby="saved-title" className="flex flex-col md:h-full md:min-h-0">
      <div className="flex min-h-12 items-center gap-2 border-b px-3 py-2">
        <h2 id="saved-title" className="flex-1 text-sm font-medium">
          Conexiones guardadas
        </h2>
        {canSearch && (
          <Input
            type="search"
            aria-label="Buscar conexiones"
            placeholder="Buscar por nombre, host, base, entorno…"
            className="h-8 max-w-72"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        )}
      </div>

      <div className="min-h-0 flex-1 md:overflow-y-auto">
        {loadError && (
          <ErrorNote
            className="m-3"
            message={`No se pudieron cargar las conexiones guardadas.\n${loadError}`}
          >
            <Button size="sm" variant="outline" onClick={onReload}>
              Reintentar
            </Button>
          </ErrorNote>
        )}
        {!profiles && !loadError && (
          <div role="status" className="p-3">
            <LoadingSpinner size="sm" text="Cargando conexiones…" />
          </div>
        )}
        {profiles?.length === 0 && (
          <p className="p-3 text-sm text-muted-foreground">
            Todavía no guardaste ninguna conexión. Cargá los datos en el formulario: queda guardada
            al conectar y la próxima vez entrás con un clic.
          </p>
        )}
        {profiles && profiles.length > 0 && visible?.length === 0 && (
          <p role="status" className="p-3 text-sm text-muted-foreground">
            Ninguna conexión coincide con «{search.trim()}».
          </p>
        )}
        <ul aria-labelledby="saved-title">
          {visible?.map((profile) => (
            <ConnectionRow
              key={profile.id}
              profile={profile}
              connecting={connectingId === profile.id}
              disabled={busy}
              editing={editingId === profile.id}
              error={rowError?.id === profile.id ? rowError.message : null}
              {...actions}
            />
          ))}
        </ul>
      </div>
    </section>
  );
}

/** Sin mayúsculas ni tildes: "produccion" encuentra "Producción". */
const normalize = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

function matches(profile: ConnectionProfile, search: string): boolean {
  const text = normalize(
    [
      profile.name,
      profile.config.host,
      profile.config.database,
      ENVIRONMENT_LABELS[profile.environment],
      profile.folder ?? "",
      ...(profile.tags ?? []),
    ].join("\n"),
  );
  return normalize(search)
    .split(/\s+/)
    .every((word) => text.includes(word));
}
