import { useMemo } from "react";
import { formatNumber } from "@/utils/format";
import {
  formatComponent,
  vectorStats,
  type ParsedVector,
  type VectorStats,
} from "@/utils/vector";
import { VectorChart } from "./VectorChart";

function meaning({ norm, normalized }: VectorStats) {
  if (norm === 0) {
    return "Está todo en cero: no tiene dirección, así que la distancia coseno no existe. Suele ser un embedding que falló; conviene volver a generarlo.";
  }
  return normalized
    ? "Está normalizado (su norma es 1). Si toda la columna lo está, coseno, producto interno y distancia euclidiana dan el mismo orden."
    : "No está normalizado (su norma no es 1): para comparar solo la dirección, usá coseno.";
}

/** Lo que dice un vector de un vistazo: tamaño, extremos y forma. */
export function VectorDetail({ vector }: { vector: ParsedVector }) {
  const stats = useMemo(() => vectorStats(vector), [vector]);
  const facts = [
    { name: "Dimensiones", value: formatNumber(vector.dimensions) },
    { name: "Norma", value: formatComponent(stats.norm) },
    { name: "Mínimo", value: formatComponent(stats.min) },
    { name: "Máximo", value: formatComponent(stats.max) },
    { name: "Media", value: formatComponent(stats.mean) },
    { name: "Ceros", value: formatNumber(stats.zeros) },
  ];

  return (
    <div className="flex min-w-0 flex-col gap-3 text-xs">
      <dl className="flex flex-wrap gap-x-6 gap-y-2">
        {facts.map(({ name, value }) => (
          <div key={name}>
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="select-text text-sm tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-muted-foreground">{meaning(stats)}</p>
      {stats.norm > 0 && <VectorChart vector={vector} stats={stats} />}
    </div>
  );
}
