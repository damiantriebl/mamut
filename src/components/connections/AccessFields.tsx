import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { SslMode } from "@/types/connection";
import {
  describeAccess,
  parseConnectionUrl,
  type ConnectionDraft,
  type DraftErrors,
} from "./connectionDraft";
import { Field } from "./Field";
import { SecretInput } from "./SecretInput";

const SSL_LABELS: Record<SslMode, string> = {
  require: "Obligatorio",
  prefer: "Si el servidor lo ofrece",
  disable: "Sin SSL",
};

interface AccessFieldsProps {
  draft: ConnectionDraft;
  errors: DraftErrors;
  onChange: (patch: Partial<ConnectionDraft>) => void;
  readOnly: boolean;
  passwordHint?: string;
  /** Datos que cambiaron y dejan sin efecto la contraseña guardada. */
  changes: string[];
}

/** A dónde y cómo conectarse: una URL o los campos sueltos. */
export function AccessFields({
  draft,
  errors,
  onChange,
  readOnly,
  passwordHint,
  changes,
}: AccessFieldsProps) {
  const fromUrl = parseConnectionUrl(draft.url);
  const changed = changes.join(", ").replace(/, ([^,]*)$/, " y $1");

  return (
    <Tabs
      value={draft.mode}
      onValueChange={(mode) => onChange({ mode: mode as ConnectionDraft["mode"] })}
    >
      <TabsList className="grid w-full grid-cols-2" aria-label="Cómo cargar los datos">
        <TabsTrigger value="url">URL</TabsTrigger>
        <TabsTrigger value="fields">Campos</TabsTrigger>
      </TabsList>

      <TabsContent value="url" className="mt-3">
        <Field
          label="URL de conexión"
          error={errors.url}
          warning={
            changed &&
            `Cambia ${changed} y la URL no trae contraseña: agregala. La guardada solo se usa con los datos anteriores.`
          }
          hint={
            <>
              {fromUrl && (
                <span className="block break-all font-mono">{describeAccess(fromUrl)}</span>
              )}
              {passwordHint}
            </>
          }
        >
          {(control) => (
            <SecretInput
              {...control}
              what="URL"
              name="url"
              placeholder="postgresql://usuario:clave@host/base"
              value={draft.url}
              readOnly={readOnly}
              onChange={(e) => onChange({ url: e.target.value })}
            />
          )}
        </Field>
      </TabsContent>

      <TabsContent value="fields" className="mt-3 space-y-3">
        <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-3">
          <Field label="Host" error={errors.host}>
            {(control) => (
              <Input
                {...control}
                name="host"
                spellCheck={false}
                value={draft.host}
                readOnly={readOnly}
                onChange={(e) => onChange({ host: e.target.value })}
              />
            )}
          </Field>
          <Field label="Puerto" error={errors.port}>
            {(control) => (
              <Input
                {...control}
                name="port"
                inputMode="numeric"
                value={draft.port}
                readOnly={readOnly}
                onChange={(e) => onChange({ port: e.target.value })}
              />
            )}
          </Field>
        </div>
        <Field label="Base de datos" error={errors.database}>
          {(control) => (
            <Input
              {...control}
              name="database"
              spellCheck={false}
              value={draft.database}
              readOnly={readOnly}
              onChange={(e) => onChange({ database: e.target.value })}
            />
          )}
        </Field>
        <Field label="Usuario" error={errors.username}>
          {(control) => (
            <Input
              {...control}
              name="username"
              autoComplete="off"
              spellCheck={false}
              value={draft.username}
              readOnly={readOnly}
              onChange={(e) => onChange({ username: e.target.value })}
            />
          )}
        </Field>
        <Field
          label="Contraseña"
          warning={
            changed &&
            `Cambiaste ${changed}: escribí la contraseña de nuevo. La guardada solo se usa con los datos anteriores.`
          }
          hint={passwordHint}
        >
          {(control) => (
            <SecretInput
              {...control}
              what="contraseña"
              name="password"
              value={draft.password}
              readOnly={readOnly}
              onChange={(e) => onChange({ password: e.target.value })}
            />
          )}
        </Field>
        <Field label="SSL">
          {(control) => (
            <Select
              value={draft.sslMode}
              disabled={readOnly}
              onValueChange={(sslMode) => onChange({ sslMode: sslMode as SslMode })}
            >
              <SelectTrigger {...control}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(SSL_LABELS).map(([mode, label]) => (
                  <SelectItem key={mode} value={mode}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
      </TabsContent>
    </Tabs>
  );
}
