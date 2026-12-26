export type SslMode = "disable" | "prefer" | "require";
export type Environment = "development" | "testing" | "staging" | "production";

export interface ConnectionConfig {
  host: string;
  port: number;
  database: string;
  username: string;
  sslMode: SslMode;
  options?: string | null;
  requireChannelBinding?: boolean;
}

/** Lo que se puede editar de una conexión guardada, además de sus datos de acceso. */
export interface ProfileDetails {
  name: string;
  description?: string | null;
  folder?: string | null;
  tags?: string[];
  environment: Environment;
  isFavorite: boolean;
  autoConnect: boolean;
}

export interface ConnectionProfile extends ProfileDetails {
  id: string;
  config: ConnectionConfig;
  createdAt: string;
  updatedAt: string;
  lastUsed: string | null;
  useCount: number;
}

/** Una URL o los campos sueltos. La contraseña escrita acá gana sobre la de la URL. */
export interface ConnectionInput {
  connectionString?: string;
  config?: ConnectionConfig;
  password?: string;
}

export interface ConnectionStatus {
  connected: boolean;
  profileId: string | null;
  profileName: string | null;
  environment: Environment | null;
  host: string | null;
  port: number | null;
  database: string | null;
  username: string | null;
  inTransaction: boolean;
}

export interface ConnectionTest {
  serverVersion: string;
  latencyMs: number;
}

export const ENVIRONMENT_LABELS: Record<Environment, string> = {
  development: "Desarrollo",
  testing: "Pruebas",
  staging: "Preproducción",
  production: "Producción",
};
