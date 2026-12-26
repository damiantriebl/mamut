import type { Metric } from "@/types/vectors";

export const METRIC_LABELS: Record<Metric, string> = {
  cosine: "Coseno",
  l2: "Euclidiana (L2)",
  inner_product: "Producto interno",
  l1: "Manhattan (L1)",
  hamming: "Hamming",
  jaccard: "Jaccard",
};

export const METRIC_HELP: Record<Metric, string> = {
  cosine: "Compara la dirección y no el tamaño. Es la habitual para textos. De 0 (igual) a 2.",
  l2: "Distancia en línea recta. Tiene en cuenta la dirección y el tamaño.",
  inner_product:
    "Equivale a coseno si los vectores están normalizados, y es más rápida. Es negativa: cuanto menor, más parecido.",
  l1: "Suma de las diferencias de cada componente. Le afectan menos los valores extremos.",
  hamming: "Cantidad de bits distintos.",
  jaccard: "Parte de los bits encendidos que no comparten.",
};

const distances = new Intl.NumberFormat("es-AR", { maximumSignificantDigits: 4 });

/** `null` es una distancia que no existe, como el coseno de un vector en cero. */
export const formatDistance = (distance: number | null) =>
  distance === null ? "sin distancia" : distances.format(distance);
