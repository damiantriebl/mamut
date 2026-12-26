import type { VectorColumn, VectorIndex } from "@/types/vectors";
import { formatDuration, formatNumber, plural } from "@/utils/format";
import { METRIC_LABELS } from "../metrics";
import type { FinishedSearch } from "./useVectorSearch";

export interface Statement {
  tone: "plain" | "good" | "warning";
  text: string;
}

type Method = VectorIndex["method"] | undefined;

const elapsed = (ms: number) => (ms < 1 ? "menos de 1 ms" : formatDuration(Math.round(ms)));

/** Cómo se buscó, cuánto acertó el índice y qué conviene hacer, en ese orden. */
export function describeSearch(
  search: FinishedSearch,
  column: VectorColumn,
  /** `undefined` si no se pudieron leer. */
  indexes: VectorIndex[] | undefined,
  /** La base cambió después: los índices de ahora no explican por qué no se usó ninguno. */
  outdated: boolean,
): Statement[] {
  const { response } = search;
  // Un índice sobre una vista es el de su tabla, y no figura entre los de la columna.
  const method = indexes?.find((index) => index.name === response.index)?.method;
  return [
    howItSearched(search),
    ...accuracy(search, method),
    ...fewerThanAsked(search, method),
    ...withoutDistance(search),
    ...(column.dimensions === null && response.dimensions !== null
      ? [
          plain(
            `La columna no tiene una dimensión fija: se compararon solo las filas de ${plural(response.dimensions, "dimensión", "dimensiones")}.`,
          ),
        ]
      : []),
    ...(column.relation !== "view" && response.index === null && indexes && !outdated
      ? whyNoIndex(search, indexes)
      : []),
  ];
}

const plain = (text: string): Statement => ({ tone: "plain", text });
const warning = (text: string): Statement => ({ tone: "warning", text });

function howItSearched({ response, options }: FinishedSearch): Statement {
  const { index, elapsed_ms, exact } = response;
  if (index === null) {
    const which = options.filters.length > 0 ? " que cumplen los filtros" : "";
    return plain(`Comparó todas las filas${which} y tardó ${elapsed(elapsed_ms)}: el resultado es exacto.`);
  }
  return plain(
    `Usó el índice ${index} y tardó ${elapsed(elapsed_ms)}. ` +
      (exact
        ? `Sin el índice, comparando todas las filas, tarda ${elapsed(exact.elapsed_ms)}.`
        : "Un índice puede saltearse filas cercanas: para saber cuántas, compará con la búsqueda exacta."),
  );
}

function accuracy({ response: { index, exact } }: FinishedSearch, method: Method): Statement[] {
  if (index === null || !exact || exact.expected === 0) return [];
  const { hits, expected } = exact;
  if (hits >= expected) {
    const all =
      expected === 1 ? "la fila más cercana" : `las ${formatNumber(expected)} más cercanas`;
    return [{ tone: "good", text: `El índice encontró ${all}.` }];
  }
  const some = hits === 0 ? "no encontró ninguna" : `encontró ${formatNumber(hits)}`;
  const where =
    expected - hits === 1
      ? "La que faltó está marcada en la lista."
      : "Las que faltaron están marcadas en la lista.";
  return [
    warning(
      `El índice ${some} de las ${formatNumber(expected)} más cercanas. ${where} ${howToImprove(method)}`,
    ),
  ];
}

function fewerThanAsked(
  { response, options, origin }: FinishedSearch,
  method: Method,
): Statement[] {
  const count = response.result.rows.length;
  if (count >= options.limit) return [];
  const { index, exact } = response;
  const filtered = options.filters.length > 0;

  if (index === null || (exact && count >= exact.expected)) {
    if (count === 0) {
      return [
        plain(
          filtered
            ? "Ninguna otra fila con vector cumple los filtros."
            : "No hay otra fila con vector para comparar.",
        ),
      ];
    }
    const without = origin.source.kind === "row" ? ", sin contar la de partida" : "";
    return [
      plain(
        `Se pidieron ${options.limit}, pero ${filtered ? "con estos filtros " : ""}solo hay ${plural(count, "fila")} para comparar${without}.`,
      ),
    ];
  }

  const looksAt =
    method === "hnsw"
      ? "Un índice hnsw revisa unas pocas filas (hnsw.ef_search, 40 si no se cambió)"
      : method === "ivfflat"
        ? "Un índice ivfflat revisa solo algunas listas (ivfflat.probes)"
        : "Un índice revisa solo una parte de las filas";
  const why = `${looksAt} ${filtered ? "y recién después aplica los filtros" : "y no puede devolver más que esas"}.`;
  return [
    warning(
      `El índice devolvió ${plural(count, "fila")} de las ${options.limit} pedidas. ${why}` +
        // Con la comparación, el consejo ya está en los aciertos.
        (exact ? "" : ` ${howToImprove(method)}`),
    ),
  ];
}

function howToImprove(method: Method) {
  const setting =
    method === "hnsw"
      ? "hnsw.ef_search"
      : method === "ivfflat"
        ? "ivfflat.probes"
        : "hnsw.ef_search o ivfflat.probes, según el índice";
  return `Para que encuentre más, subí ${setting}: tarda un poco más. En «Calidad e índices» se mide qué valor conviene.`;
}

function withoutDistance({ response, options }: FinishedSearch): Statement[] {
  const count = response.distances.filter((distance) => distance === null).length;
  if (count === 0 || options.metric !== "cosine") return [];
  if (count === response.distances.length) {
    return [
      warning(
        "Ninguna fila tiene distancia, así que el orden no significa nada: el coseno no puede comparar un vector en cero, y el de partida lo está, o lo están todos los demás. Probá con Euclidiana (L2).",
      ),
    ];
  }
  return [
    warning(
      count === 1
        ? "1 fila no tiene distancia y queda al final: su vector está en cero, y el coseno no lo puede comparar."
        : `${formatNumber(count)} filas no tienen distancia y quedan al final: su vector está en cero, y el coseno no lo puede comparar.`,
    ),
  ];
}

function whyNoIndex({ options }: FinishedSearch, indexes: VectorIndex[]): Statement[] {
  const label = METRIC_LABELS[options.metric];
  if (indexes.length === 0) {
    return [
      plain(
        "La columna no tiene un índice. Con pocas filas no hace falta; si la búsqueda tarda, creá uno en «Calidad e índices».",
      ),
    ];
  }
  const valid = indexes.filter((index) => index.valid);
  if (valid.length === 0) {
    return [
      warning(
        `El índice ${indexes[0].name} quedó a medio crear y no se usa. Borralo y volvé a crearlo en «Calidad e índices».`,
      ),
    ];
  }
  const usable = valid.find((index) => index.metric === options.metric);
  if (!usable) {
    const metrics = [...new Set(valid.map((index) => METRIC_LABELS[index.metric]))].join(", ");
    return [
      plain(
        `No hay un índice para ${label}: ${valid.length === 1 ? "el que hay es" : "los que hay son"} para ${metrics}. Elegí esa distancia o creá otro índice en «Calidad e índices».`,
      ),
    ];
  }
  return [
    plain(
      `Hay un índice para ${label} (${usable.name}), pero Postgres prefirió no usarlo. Es normal si la tabla es chica o los filtros dejan pocas filas` +
        (usable.predicate ? `, y este índice abarca solo las que cumplen ${usable.predicate}.` : "."),
    ),
  ];
}
