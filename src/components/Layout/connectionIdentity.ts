import type { ConnectionStatus } from "@/types/connection";

const DEFAULT_PORT = 5432;

/** `usuario@host/base`, con el puerto si no es el habitual: otro puerto es otro servidor. */
export const describeTarget = ({ username, host, port, database }: ConnectionStatus) =>
  `${username}@${host}${port && port !== DEFAULT_PORT ? `:${port}` : ""}/${database}`;

/** Separa pestañas, historial y favoritas de cada conexión. */
export const connectionKey = (status: ConnectionStatus) =>
  status.profileId ?? describeTarget(status);
