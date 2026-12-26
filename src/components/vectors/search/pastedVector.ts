import { dimensionProblem, parseVector, type NumericVectorType } from "@/utils/vector";

export type PastedVector =
  /** `text` es lo que se le manda a Postgres. */
  { text: string; dimensions: number } | { problem: string };

/**
 * Lo que se pega para buscar: lo mismo que se guarda en la columna y, además, una lista sin
 * corchetes o una lista común en un `sparsevec`. Devuelve `null` si no hay nada escrito.
 * Los números van a Postgres tal como se pegaron: convertirlos acá podría cambiarles los
 * últimos dígitos.
 */
export function readPasted(
  input: string,
  type: NumericVectorType,
  expected: number | null,
): PastedVector | null {
  const written = input.trim();
  if (written === "") return null;
  if (written.startsWith("{") && type !== "sparsevec") {
    return { problem: "Ese es el formato de sparsevec. En esta columna va una lista: [1, 2, 3]." };
  }
  const isBare = !/^[[{]|[\]}]$/.test(written);
  const text = isBare ? `[${written}]` : written;
  const isList = !text.startsWith("{");

  const vector = parseVector(text, isList && type === "sparsevec" ? "vector" : type);
  if ("problem" in vector) return vector;
  const { dimensions } = vector;
  const problem = dimensionProblem(vector, expected);
  if (problem) return { problem };

  // Ya se sabe que cada componente es un número: los espacios solo están alrededor.
  const compact = text.replace(/\s+/g, "");
  if (!isList || type !== "sparsevec") return { text: compact, dimensions };
  const pairs = compact.slice(1, -1).split(",").map((value, i) => `${i + 1}:${value}`);
  return { text: `{${pairs.join(",")}}/${dimensions}`, dimensions };
}
