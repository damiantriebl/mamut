import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { MamutLogo } from "@/components/MamutLogo";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { db } from "@/services/database";
import type { ConnectionProfile, ConnectionStatus } from "@/types/connection";
import { errorToString } from "@/utils/error";
import { detailsOf } from "./connectionDraft";
import { ConnectionForm, type FormSubmission, type FormTarget } from "./ConnectionForm";
import { ErrorNote } from "./ErrorNote";
import { SavedConnections } from "./SavedConnections";
import { useConnectionList } from "./useConnectionList";

export interface ConnectionScreenProps {
  onConnected: (status: ConnectionStatus) => void;
  /** Por qué no se pudo conectar sola al abrir la aplicación. */
  initialError?: string | null;
}

interface Busy {
  /** La conexión guardada que se tocó, o `null` si es el formulario. */
  id: string | null;
  action: "connect" | "save";
}

export function ConnectionScreen({ onConnected, initialError = null }: ConnectionScreenProps) {
  const { profiles, error: loadError, reload } = useConnectionList();
  const [form, setForm] = useState<{ key: number; target: FormTarget; error: string | null }>({
    key: 0,
    target: { kind: "new" },
    error: null,
  });
  const [busy, setBusy] = useState<Busy | null>(null);
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const confirm = useConfirm();
  const { addToast } = useToast();

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const openForm = (target: FormTarget, error: string | null = null) =>
    setForm(({ key }) => ({ key: key + 1, target, error }));

  // Una operación por vez. El `ref` frena el segundo clic que llega antes de que
  // React alcance a deshabilitar los botones.
  const running = useRef(false);
  const exclusive = async (work: () => Promise<void>, next: Busy | null = null) => {
    if (running.current) return;
    running.current = true;
    setBusy(next);
    setRowError(null);
    try {
      await work();
    } finally {
      running.current = false;
      setBusy(null);
    }
  };

  /** Como `exclusive`, con el error a la vista en la conexión que se tocó. */
  const onRow = ({ id }: ConnectionProfile, work: () => Promise<void>, next?: Busy) =>
    exclusive(async () => {
      try {
        await work();
      } catch (e) {
        setRowError({ id, message: errorToString(e) });
      }
    }, next);

  const finish = (status: ConnectionStatus) => {
    if (!mounted.current) return;
    openForm({ kind: "new" }); // La contraseña escrita no queda en memoria.
    onConnected(status);
  };

  const connect = (profile: ConnectionProfile) => {
    setDismissed(initialError);
    return onRow(profile, async () => finish(await db.connectSaved(profile.id)), {
      id: profile.id,
      action: "connect",
    });
  };

  const toggleFavorite = (profile: ConnectionProfile) =>
    onRow(profile, async () => {
      const details = { ...detailsOf(profile), isFavorite: !profile.isFavorite };
      await db.saveConnection(profile.id, details, { config: profile.config });
      await reload();
    });

  const remove = async (profile: ConnectionProfile) => {
    const accepted = await confirm({
      title: `Borrar la conexión «${profile.name}»`,
      description:
        "También se borra la contraseña guardada. La base de datos y su contenido no se tocan.",
      confirmLabel: "Borrar",
      destructive: true,
    });
    if (!accepted) return;
    await onRow(profile, async () => {
      await db.deleteConnection(profile.id);
      if (editingId === profile.id) openForm({ kind: "new" });
      await reload();
    });
  };

  const submit = ({ input, details, connect }: FormSubmission) => {
    setDismissed(initialError);
    return exclusive(
      async () => {
        if (!details) return finish(await db.connect(input));

        const profile = await db.saveConnection(editingId, details, input);
        if (!connect) {
          addToast({ type: "success", message: `Se guardó «${profile.name}».` });
          openForm({ kind: "new" });
          return reload();
        }
        let status: ConnectionStatus;
        try {
          status = await db.connectSaved(profile.id);
        } catch (e) {
          // Ya existe: el formulario pasa a editarla para que reintentar no cree otra.
          openForm(
            { kind: "edit", profile },
            `«${profile.name}» quedó guardada, pero no se pudo conectar.\n${errorToString(e)}`,
          );
          return reload();
        }
        finish(status);
      },
      { id: null, action: connect ? "connect" : "save" },
    );
  };

  const editingId = form.target.kind === "edit" ? form.target.profile.id : null;

  return (
    <main className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <header className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
        <MamutLogo className="h-8 w-8" />
        <h1 className="text-lg font-semibold">
          Mamut<span className="sr-only">: conexiones</span>
        </h1>
      </header>
      {initialError && initialError !== dismissed && (
        <ErrorNote message={initialError} className="m-3 mb-0">
          <Button
            variant="ghost"
            size="icon"
            className="-my-1 h-6 w-6 shrink-0"
            aria-label="Descartar el aviso"
            title="Descartar"
            onClick={() => setDismissed(initialError)}
          >
            <X />
          </Button>
        </ErrorNote>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto md:grid md:grid-cols-[minmax(0,1fr)_26rem] md:overflow-hidden">
        <SavedConnections
          profiles={profiles}
          loadError={loadError}
          onReload={reload}
          busy={busy !== null}
          connectingId={busy?.id ?? null}
          editingId={editingId}
          rowError={rowError}
          onConnect={connect}
          onToggleFavorite={toggleFavorite}
          onEdit={(profile) => openForm({ kind: "edit", profile })}
          onDuplicate={(profile) => openForm({ kind: "duplicate", profile })}
          onDelete={remove}
        />
        <div className="border-t md:min-h-0 md:border-l md:border-t-0">
          <ConnectionForm
            key={form.key}
            target={form.target}
            initialError={form.error}
            focusOnOpen={form.key > 0}
            pending={busy?.id === null ? busy.action : null}
            busy={busy !== null}
            onSubmit={submit}
            onCancel={() => openForm({ kind: "new" })}
          />
        </div>
      </div>
    </main>
  );
}
