import { CheckCircle2, Loader2 } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { db } from "@/services/database";
import {
  ENVIRONMENT_LABELS,
  type ConnectionInput,
  type ConnectionProfile,
  type Environment,
  type ProfileDetails,
} from "@/types/connection";
import { errorToString } from "@/utils/error";
import { formatDuration } from "@/utils/format";
import { AccessFields } from "./AccessFields";
import {
  accessChanges,
  draftFrom,
  emptyDraft,
  toDetails,
  toInput,
  validateAccess,
  type ConnectionDraft,
  type DraftErrors,
} from "./connectionDraft";
import { ErrorNote } from "./ErrorNote";
import { Field } from "./Field";

export type FormTarget =
  | { kind: "new" }
  | { kind: "edit" | "duplicate"; profile: ConnectionProfile };

export interface FormSubmission {
  input: ConnectionInput;
  /** `null` si no hay que guardarla. */
  details: ProfileDetails | null;
  connect: boolean;
}

interface ConnectionFormProps {
  target: FormTarget;
  /** Un error anterior a abrir el formulario, por ejemplo "se guardó pero no conectó". */
  initialError: string | null;
  focusOnOpen: boolean;
  /** Lo que está haciendo este formulario. */
  pending: "connect" | "save" | null;
  /** Hay una operación en curso, de este formulario o de la lista. */
  busy: boolean;
  /** Rechaza si no se pudo; el formulario muestra el motivo y conserva lo escrito. */
  onSubmit: (submission: FormSubmission) => Promise<void>;
  onCancel: () => void;
}

const initialDraft = (target: FormTarget): ConnectionDraft => {
  if (target.kind === "new") return emptyDraft();
  const draft = draftFrom(target.profile);
  return target.kind === "edit"
    ? draft
    : { ...draft, name: `${draft.name} (copia)`, isFavorite: false, autoConnect: false };
};

const PASSWORD_HINTS: Record<FormTarget["kind"], string | undefined> = {
  new: undefined,
  edit: "Si no escribís una contraseña, se conserva la guardada.",
  duplicate: "La contraseña guardada no se copia: escribila de nuevo.",
};

/** Se monta de nuevo (`key`) con cada destino: así se borran la contraseña y la URL escritas. */
export function ConnectionForm({
  target,
  initialError,
  focusOnOpen,
  pending,
  busy,
  onSubmit,
  onCancel,
}: ConnectionFormProps) {
  const [draft, setDraft] = useState(() => initialDraft(target));
  const [save, setSave] = useState(true);
  const [errors, setErrors] = useState<DraftErrors>({});
  const [failure, setFailure] = useState(initialError);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const latestTest = useRef(0);
  const form = useRef<HTMLFormElement>(null);
  const id = useId();

  const source = target.kind === "new" ? null : target.profile;
  const editing = target.kind === "edit" ? target.profile : null;
  const saves = save || editing !== null;

  useEffect(() => {
    if (focusOnOpen) form.current?.querySelector("input")?.focus();
  }, [focusOnOpen]);

  const change = (patch: Partial<ConnectionDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setErrors((current) => {
      const next = { ...current };
      for (const field of Object.keys(patch)) delete next[field as keyof ConnectionDraft];
      return next;
    });
    setFailure(null);
  };

  /** El resultado de una prueba vale solo para los datos con los que se hizo. */
  const discardTest = () => {
    latestTest.current++;
    setTesting(false);
    setTestResult(null);
  };

  const changeAccess = (patch: Partial<ConnectionDraft>) => {
    change(patch);
    discardTest();
  };

  const isValid = (found: DraftErrors) => {
    setErrors(found);
    const [first] = Object.keys(found);
    if (!first) return true;
    form.current?.querySelector<HTMLInputElement>(`input[name="${first}"]`)?.focus();
    return false;
  };

  const test = async () => {
    if (!isValid(validateAccess(draft))) return;
    discardTest();
    setFailure(null);
    setTesting(true);
    const request = latestTest.current;
    try {
      const result = await db.testConnection(
        editing?.id ?? null,
        toInput(draft, source?.config ?? null),
      );
      if (request !== latestTest.current) return;
      setTestResult(
        `La conexión funciona: PostgreSQL ${result.serverVersion}, ${formatDuration(result.latencyMs)}.`,
      );
    } catch (e) {
      if (request !== latestTest.current) return;
      setFailure(errorToString(e));
    }
    setTesting(false);
  };

  const submit = async (connect: boolean) => {
    const found = validateAccess(draft);
    if (saves && !draft.name.trim()) found.name = "Poné un nombre para reconocerla.";
    if (!isValid(found)) return;
    discardTest();
    setFailure(null);
    try {
      await onSubmit({
        input: toInput(draft, source?.config ?? null),
        details: saves ? toDetails(draft, source) : null,
        connect,
      });
    } catch (e) {
      setFailure(errorToString(e));
    }
  };

  const onFormSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submit(true);
  };

  return (
    <form
      ref={form}
      noValidate
      autoComplete="off"
      aria-labelledby={`${id}-title`}
      className="flex flex-col md:h-full md:min-h-0"
      onSubmit={onFormSubmit}
    >
      <div className="flex min-h-12 items-center border-b px-3 py-2">
        <h2 id={`${id}-title`} className="truncate text-sm font-medium">
          {editing ? `Editar «${editing.name}»` : "Nueva conexión"}
        </h2>
      </div>

      <div className="min-h-0 flex-1 space-y-4 p-3 md:overflow-y-auto">
        <AccessFields
          draft={draft}
          errors={errors}
          onChange={changeAccess}
          readOnly={busy}
          passwordHint={PASSWORD_HINTS[target.kind]}
          changes={editing ? accessChanges(editing.config, draft) : []}
        />

        <div className="space-y-3 border-t pt-4">
          {!editing && (
            <div className="space-y-1.5">
              <CheckboxLine
                label="Guardar esta conexión"
                checked={save}
                disabled={busy}
                onChange={setSave}
              />
              <p className="pl-6 text-xs text-muted-foreground">
                {save
                  ? "La contraseña queda en el administrador de credenciales del sistema."
                  : "Sin guardarla no tiene entorno, así que cada escritura va a pedir confirmación."}
              </p>
            </div>
          )}
          {saves && (
            <>
              <Field label="Nombre" error={errors.name}>
                {(control) => (
                  <Input
                    {...control}
                    name="name"
                    placeholder="Tienda (producción)"
                    value={draft.name}
                    readOnly={busy}
                    onChange={(e) => change({ name: e.target.value })}
                  />
                )}
              </Field>
              <Field
                label="Entorno"
                hint="En Producción se pide confirmación antes de cada escritura."
              >
                {(control) => (
                  <Select
                    value={draft.environment}
                    disabled={busy}
                    onValueChange={(environment) =>
                      change({ environment: environment as Environment })
                    }
                  >
                    <SelectTrigger {...control}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(ENVIRONMENT_LABELS).map(([environment, label]) => (
                        <SelectItem key={environment} value={environment}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </Field>
              <CheckboxLine
                label="Favorita"
                checked={draft.isFavorite}
                disabled={busy}
                onChange={(isFavorite) => change({ isFavorite })}
              />
              <CheckboxLine
                label="Conectar automáticamente al abrir"
                checked={draft.autoConnect}
                disabled={busy}
                onChange={(autoConnect) => change({ autoConnect })}
              />
            </>
          )}
        </div>
      </div>

      <div className="space-y-2 border-t px-3 py-2">
        {failure && <ErrorNote message={failure} />}
        {testResult && (
          <p role="status" className="flex items-start gap-2 text-xs text-emerald-300">
            <CheckCircle2 aria-hidden className="mt-px h-3.5 w-3.5 shrink-0" />
            {testResult}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || testing}
            onClick={test}
          >
            {testing && <Loader2 className="animate-spin" />}
            {testing ? "Probando…" : "Probar"}
          </Button>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {target.kind !== "new" && (
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
                Cancelar
              </Button>
            )}
            {editing && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => submit(false)}
              >
                {pending === "save" ? "Guardando…" : "Guardar"}
              </Button>
            )}
            <Button type="submit" size="sm" disabled={busy}>
              {pending === "connect" && <Loader2 className="animate-spin" />}
              {pending === "connect" ? "Conectando…" : saves ? "Guardar y conectar" : "Conectar"}
            </Button>
          </div>
        </div>
      </div>
    </form>
  );
}

function CheckboxLine({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => onChange(next === true)}
      />
      <Label htmlFor={id} className="font-normal">
        {label}
      </Label>
    </div>
  );
}
