/** Los comandos de Tauri rechazan con un texto, no con un `Error`. */
export const errorToString = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
