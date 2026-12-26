/** Los comandos de Tauri rechazan con un texto, no con un `Error`. */
export const errorToString = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** El motor avisa así que algo se cortó a propósito: no es una falla. */
export const isCancellation = (message: string) => message.startsWith("Consulta cancelada");
