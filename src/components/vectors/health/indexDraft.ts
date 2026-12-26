import type {
  CreateVectorIndex,
  IndexMethod,
  IndexOption,
  Metric,
  VectorIndexes,
  VectorTarget,
  VectorType,
} from "@/types/vectors";
import { suggestIndexName } from "@/components/schema/sql";

/** Lo que se va eligiendo en el formulario. Los números, como se escribieron. */
export interface IndexDraft {
  method: IndexMethod;
  stored_as: VectorType;
  metric: Metric;
  m: string;
  ef_construction: string;
  lists: string;
  concurrently: boolean;
  /** `null` mientras no se toca: el nombre sigue a lo elegido. */
  name: string | null;
}

export type ParameterName = "m" | "ef_construction" | "lists";

export const PARAMETERS: Record<IndexMethod, ParameterName[]> = {
  hnsw: ["m", "ef_construction"],
  ivfflat: ["lists"],
};

/** Lo que usa pgvector si el índice se crea sin decirlo. */
export const DEFAULTS: Record<ParameterName, number> = { m: 16, ef_construction: 64, lists: 100 };

/** Los que acepta pgvector. */
const RANGES: Record<ParameterName, [min: number, max: number]> = {
  m: [2, 100],
  ef_construction: [4, 1000],
  lists: [1, 32768],
};

export const initialDraft = (
  { options, suggested_lists }: VectorIndexes,
  concurrently: boolean,
): IndexDraft => ({
  method: options[0].method,
  stored_as: options[0].stored_as,
  metric: options[0].metrics[0],
  m: String(DEFAULTS.m),
  ef_construction: String(DEFAULTS.ef_construction),
  lists: String(suggested_lists),
  concurrently,
  name: null,
});

/** Cambia algo y, si la combinación no existe, toma lo más recomendado que sí. */
export function change(draft: IndexDraft, part: Partial<IndexDraft>, options: IndexOption[]) {
  const next = { ...draft, ...part };
  const ofMethod = options.filter((o) => o.method === next.method);
  const option = ofMethod.find((o) => o.stored_as === next.stored_as) ?? ofMethod[0];
  return {
    ...next,
    stored_as: option.stored_as,
    metric: option.metrics.includes(next.metric) ? next.metric : option.metrics[0],
  };
}

export const draftName = (draft: IndexDraft, { table, column }: VectorTarget) =>
  draft.name ?? suggestIndexName(table.name, [column, draft.method, draft.metric]);

/** Por qué no sirve cada número; sin errores, está vacío. */
export function parameterErrors(draft: IndexDraft): Partial<Record<ParameterName, string>> {
  const errors: Partial<Record<ParameterName, string>> = {};
  for (const name of PARAMETERS[draft.method]) {
    const [min, max] = RANGES[name];
    const text = draft[name].trim();
    if (!/^\d+$/.test(text) || Number(text) < min || Number(text) > max) {
      errors[name] = `Tiene que ser un número entero entre ${min} y ${max}.`;
    }
  }
  if (draft.method === "hnsw" && !errors.m && !errors.ef_construction) {
    const least = Number(draft.m) * 2;
    if (Number(draft.ef_construction) < least) {
      errors.ef_construction = `Tiene que ser al menos el doble de m: ${least}.`;
    }
  }
  return errors;
}

export function toRequest(
  draft: IndexDraft,
  target: VectorTarget,
  dimensions: number,
): CreateVectorIndex {
  const isHnsw = draft.method === "hnsw";
  return {
    target,
    name: draftName(draft, target).trim(),
    method: draft.method,
    stored_as: draft.stored_as,
    metric: draft.metric,
    dimensions,
    m: isHnsw ? Number(draft.m) : null,
    ef_construction: isHnsw ? Number(draft.ef_construction) : null,
    lists: isHnsw ? null : Number(draft.lists),
    concurrently: draft.concurrently,
  };
}
