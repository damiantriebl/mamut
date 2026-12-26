import type { VectorColumn, VectorIndexes, VectorQuality } from "@/types/vectors";
import { formatBytes, formatNumber, plural } from "@/utils/format";
import { formatNorm, formatPercent } from "./words";

export type Severity = "serious" | "warning" | "info";

export interface Finding {
  severity: Severity;
  title: string;
  meaning: string;
  action: string;
}

export interface Diagnosis {
  column: VectorColumn;
  /** `null` mientras no se analizaron. */
  quality: VectorQuality | null;
  indexes: VectorIndexes | null;
  /** Se está creando un índice: que falte o que todavía no valga no es un problema. */
  building: boolean;
}

/** Con menos filas, compararlas todas tarda unos milisegundos y no pierde ninguna. */
const LARGE_TABLE = 10_000;
export const HUGE_TABLE = 100_000;

/** Desde esta parte de las filas, un problema chico pasa a ser para revisar. */
const MANY = 0.05;

const ORDER: Record<Severity, number> = { serious: 0, warning: 1, info: 2 };

/**
 * Con todos del mismo tamaño, coseno, euclidiana y producto interno ordenan igual. Si solo
 * los separa el redondeo, el motor los junta en una barra.
 */
export const sameLength = ({ normalized, histogram }: NonNullable<VectorQuality["norms"]>) =>
  normalized || histogram.length < 2;

/** De más a menos grave. */
export function findProblems(diagnosis: Diagnosis): Finding[] {
  return [...indexFindings(diagnosis), ...dataFindings(diagnosis)].sort(
    (a, b) => ORDER[a.severity] - ORDER[b.severity],
  );
}

function indexFindings({ column, quality, indexes, building }: Diagnosis): Finding[] {
  if (!indexes) return [];
  const found: Finding[] = [];
  const valid = indexes.indexes.filter((index) => index.valid);
  const rows = quality?.total ?? column.row_count ?? 0;
  const empty = quality !== null && quality.nulls === quality.analyzed;

  if (!building) {
    for (const index of indexes.indexes.filter((index) => !index.valid)) {
      found.push({
        severity: "serious",
        title: `El índice ${index.name} quedó a medio crear`,
        meaning: `Ocupa ${formatBytes(index.size_bytes)} y puede hacer más lentas las escrituras, pero ninguna búsqueda lo usa.`,
        action: "Borralo y volvé a crearlo.",
      });
    }
    if (valid.length === 0 && column.relation !== "view" && rows >= LARGE_TABLE && !empty) {
      found.push({
        severity: rows >= HUGE_TABLE ? "serious" : "warning",
        title: "No hay índice y la tabla es grande",
        meaning: `Cada búsqueda compara las ${formatNumber(rows)} filas, y va a tardar más a medida que crezca.`,
        action:
          indexes.options.length > 0
            ? "Creá un índice más abajo, en Índices."
            : (indexes.note ?? "Filtrá las búsquedas por otra columna para comparar menos filas."),
      });
    }
  }

  for (const index of valid) {
    if (quality?.norms && !sameLength(quality.norms)) {
      if (index.metric === "inner_product") {
        found.push({
          severity: "warning",
          title: `El índice ${index.name} usa producto interno y los vectores no están normalizados`,
          meaning: "Los vectores más largos quedan primeros aunque se parezcan menos.",
          action: "Creá un índice de coseno, o normalizá los vectores con l2_normalize.",
        });
      } else if (index.metric === "l2") {
        found.push({
          severity: "info",
          title: `El índice ${index.name} usa distancia euclidiana y los vectores no están normalizados`,
          meaning:
            "Dos vectores con la misma dirección pueden quedar lejos solo porque uno es más largo.",
          action:
            "Si tu modelo recomienda coseno, como casi todos los de texto, creá un índice de coseno.",
        });
      }
    }
    if (index.scans === 0) {
      found.push({
        severity: "info",
        title: `El índice ${index.name} nunca se usó`,
        meaning: `Ocupa ${formatBytes(index.size_bytes)} y hace más lentas las escrituras. Si es nuevo, es normal.`,
        action:
          "Fijate que tus consultas ordenen por la misma distancia y tengan LIMIT. Si no lo necesitás, borralo.",
      });
    }
  }
  return found;
}

function dataFindings({ quality }: Diagnosis): Finding[] {
  if (!quality) return [];
  const { analyzed, sampled, nulls, zeros, duplicates, dimensions, norms } = quality;
  if (quality.total === 0) {
    return [
      {
        severity: "info",
        title: "La tabla está vacía",
        meaning: "Todavía no hay vectores para analizar.",
        action: "Cuando la cargues, volvé a analizar los datos.",
      },
    ];
  }
  if (nulls === analyzed) {
    return [
      {
        severity: "serious",
        title: `Ninguna fila ${sampled ? "de la muestra " : ""}tiene vector`,
        meaning: "Las búsquedas por parecido no tienen con qué comparar.",
        action: "Generá los embeddings y guardalos en esta columna.",
      },
    ];
  }

  const found: Finding[] = [];
  const share = (rows: number) =>
    `(${formatPercent(rows / analyzed)}${sampled ? " de la muestra" : ""})`;
  const gravity = (rows: number): Severity => (rows / analyzed >= MANY ? "warning" : "info");

  if (dimensions.length > 1) {
    const sizes = dimensions.map((d) => formatNumber(d.dimensions));
    const listed =
      sizes.length > 4
        ? `hay ${sizes.length}`
        : `${sizes.slice(0, -1).join(", ")} y ${sizes[sizes.length - 1]}`;
    found.push({
      severity: "warning",
      title: `Hay vectores de distinta dimensión: ${listed}`,
      meaning:
        "Suelen venir de modelos distintos. No se pueden comparar entre sí: una búsqueda que los mezcla falla.",
      action:
        "Volvé a generar los que sobran con un solo modelo, o filtrá cada búsqueda por dimensión.",
    });
  }
  if (zeros > 0) {
    found.push({
      severity: "warning",
      title: `${plural(zeros, "vector", "vectores")} en cero ${share(zeros)}`,
      meaning:
        "Con coseno no tienen distancia: quedan al final, y si se usa un índice no aparecen.",
      action: "Suelen ser textos vacíos o embeddings que fallaron. Volvé a generarlos.",
    });
  }
  if (duplicates.extra_rows > 0) {
    found.push({
      severity: gravity(duplicates.extra_rows),
      title: `${plural(duplicates.extra_rows, "fila repite", "filas repiten")} el vector de otra ${share(duplicates.extra_rows)}`,
      meaning:
        "En una búsqueda salen todas juntas, a la misma distancia, y dejan menos lugar para las demás.",
      action:
        "Mirá los grupos más abajo, en Datos. Si son copias del mismo contenido, dejá una sola fila de cada uno.",
    });
  }
  if (nulls > 0) {
    found.push({
      severity: gravity(nulls),
      title: `${plural(nulls, "fila")} sin vector ${share(nulls)}`,
      meaning: "No aparecen en ninguna búsqueda por parecido.",
      action: "Si tendrían que aparecer, generá sus embeddings.",
    });
  }
  if (norms && !norms.normalized && norms.min > 0 && norms.max / norms.min >= 10) {
    found.push({
      severity: "info",
      title: "Los vectores tienen tamaños muy distintos",
      meaning: `Miden entre ${formatNorm(norms.min)} y ${formatNorm(norms.max)}. Puede haber más de un modelo o errores al generarlos.`,
      action: "Mirá en Datos cómo se reparten. Con coseno el tamaño no influye.",
    });
  }
  return found;
}
