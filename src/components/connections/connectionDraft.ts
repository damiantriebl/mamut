import type {
  ConnectionConfig,
  ConnectionInput,
  ConnectionProfile,
  Environment,
  ProfileDetails,
  SslMode,
} from "@/types/connection";

/** Lo que se está escribiendo en el formulario. Solo cuenta la pestaña activa (`mode`). */
export interface ConnectionDraft {
  mode: "url" | "fields";
  url: string;
  host: string;
  port: string;
  database: string;
  username: string;
  password: string;
  sslMode: SslMode;
  name: string;
  environment: Environment;
  isFavorite: boolean;
  autoConnect: boolean;
}

export type DraftErrors = Partial<Record<keyof ConnectionDraft, string>>;

const DEFAULT_PORT = 5432;
const SSL_STRENGTH: Record<SslMode, number> = { disable: 0, prefer: 1, require: 2 };

export const emptyDraft = (): ConnectionDraft => ({
  mode: "url",
  url: "",
  host: "localhost",
  port: String(DEFAULT_PORT),
  database: "",
  username: "",
  password: "",
  sslMode: "prefer",
  name: "",
  environment: "development",
  isFavorite: false,
  autoConnect: false,
});

/** El motor nunca devuelve la contraseña guardada, así que queda vacía. */
export const draftFrom = ({ config, ...profile }: ConnectionProfile): ConnectionDraft => ({
  mode: "fields",
  url: "",
  host: config.host,
  port: String(config.port),
  database: config.database,
  username: config.username,
  password: "",
  sslMode: config.sslMode,
  name: profile.name,
  environment: profile.environment,
  isFavorite: profile.isFavorite,
  autoConnect: profile.autoConnect,
});

type ParsedUrl = Required<Omit<ConnectionConfig, "options">> & { hasPassword: boolean };

/**
 * Lee una URL con el mismo criterio que el motor, para mostrar a dónde apunta sin
 * destapar la contraseña. `null` si no se entiende: la última palabra es del motor.
 */
export function parseConnectionUrl(text: string): ParsedUrl | null {
  const parts = text
    .trim()
    .match(/^postgres(?:ql)?:\/\/([^@?]*)@(\[[^\]]+\]|[^@:/?,[\]]+)(?::(\d+))?(?:\/([^@?]*))?(?:\?(.*))?$/);
  if (!parts) return null;
  const [, credentials, host, port, database, query = ""] = parts;
  const [, user, password] = credentials.match(/^([^:]*):?(.*)$/s) ?? [];
  if (!user) return null;
  const params = new Map(query.split("&").map((pair) => pair.split("=", 2) as [string, string]));
  try {
    const username = decodeURIComponent(user);
    return {
      host: decodeURIComponent(host.replace(/^\[|\]$/g, "")),
      port: port ? Number(port) : DEFAULT_PORT,
      username,
      database: database ? decodeURIComponent(database) : username,
      sslMode: urlSslMode(params.get("sslmode")),
      requireChannelBinding: params.get("channel_binding") === "require",
      hasPassword: Boolean(password),
    };
  } catch {
    return null; // Un % suelto: no se puede decodificar.
  }
}

function urlSslMode(value: string | undefined): SslMode {
  if (value === "disable") return "disable";
  return value === "require" || value?.startsWith("verify-") ? "require" : "prefer";
}

/** Errores en los datos de acceso, por campo. La contraseña no se exige: puede no hacer falta. */
export function validateAccess(draft: ConnectionDraft): DraftErrors {
  if (draft.mode === "url") {
    const error = urlError(draft.url.trim());
    return error ? { url: error } : {};
  }
  const errors: DraftErrors = {};
  if (!draft.host.trim()) errors.host = "Falta el host.";
  const port = Number(draft.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.port = "Va de 1 a 65535.";
  }
  if (!draft.database.trim()) errors.database = "Falta la base de datos.";
  if (!draft.username.trim()) errors.username = "Falta el usuario.";
  return errors;
}

function urlError(url: string): string | undefined {
  if (!url) return "Pegá la URL de conexión.";
  if (!/^postgres(ql)?:\/\//.test(url)) return "Tiene que empezar con postgresql://";
  // Con un @ de más, el resto de la contraseña se leería como parte del host.
  if (url.split("?")[0].split("@").length > 2) {
    return "Hay más de un @. Si es parte de la contraseña, escribilo como %40 o cargá los datos por campos.";
  }
}

/**
 * Qué cambió respecto de la conexión guardada para que el motor no reutilice su
 * contraseña: la mandaría a otro servidor o por un canal menos seguro.
 */
export function accessChanges(saved: ConnectionConfig, draft: ConnectionDraft): string[] {
  const next =
    draft.mode === "url"
      ? parseConnectionUrl(draft.url)
      : {
          host: draft.host.trim(),
          port: Number(draft.port),
          username: draft.username.trim(),
          sslMode: draft.sslMode,
          requireChannelBinding: saved.requireChannelBinding,
          hasPassword: draft.password !== "",
        };
  if (!next || next.hasPassword) return [];

  const weaker =
    SSL_STRENGTH[next.sslMode] < SSL_STRENGTH[saved.sslMode] ||
    (saved.requireChannelBinding && !next.requireChannelBinding);
  const changes: [boolean | undefined, string][] = [
    [next.host.toLowerCase() !== saved.host.trim().toLowerCase(), "el host"],
    [next.port !== saved.port, "el puerto"],
    [next.username !== saved.username.trim(), "el usuario"],
    [weaker, "la seguridad SSL"],
  ];
  return changes.filter(([changed]) => changed).map(([, label]) => label);
}

/** `saved` aporta lo que el formulario no muestra: opciones de arranque y channel binding. */
export function toInput(draft: ConnectionDraft, saved: ConnectionConfig | null): ConnectionInput {
  if (draft.mode === "url") return { connectionString: draft.url.trim() };
  return {
    config: {
      ...saved,
      host: draft.host.trim(),
      port: Number(draft.port),
      database: draft.database.trim(),
      username: draft.username.trim(),
      sslMode: draft.sslMode,
    },
    password: draft.password || undefined,
  };
}

export const detailsOf = (profile: ConnectionProfile): ProfileDetails => ({
  name: profile.name,
  description: profile.description,
  folder: profile.folder,
  tags: profile.tags,
  environment: profile.environment,
  isFavorite: profile.isFavorite,
  autoConnect: profile.autoConnect,
});

export const toDetails = (
  draft: ConnectionDraft,
  saved: ConnectionProfile | null,
): ProfileDetails => ({
  ...(saved && detailsOf(saved)),
  name: draft.name.trim(),
  environment: draft.environment,
  isFavorite: draft.isFavorite,
  autoConnect: draft.autoConnect,
});

/** `usuario@host/base`, con el puerto solo si no es el habitual. */
export const describeAccess = ({
  username,
  host,
  port,
  database,
}: Pick<ConnectionConfig, "username" | "host" | "port" | "database">) =>
  `${username}@${host}${port === DEFAULT_PORT ? "" : `:${port}`}/${database}`;
