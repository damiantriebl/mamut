import { db } from "@/services/database";

/** Corta una lectura que ya nadie espera. Si no se puede, termina sola: no hay qué avisar. */
export async function stopRead(runId: string) {
  try {
    await db.cancel(runId);
  } catch {
    // Pudo terminar justo antes.
  }
}
