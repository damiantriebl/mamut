import type { VectorMap } from "@/types/vectors";
import { formatNumber, plural } from "@/utils/format";

const percent = new Intl.NumberFormat("es-AR", { style: "percent", maximumFractionDigits: 1 });

/** Qué parte de la tabla se está viendo y cómo leer el dibujo. */
export function MapFooter({ map, filtered }: { map: VectorMap; filtered: boolean }) {
  const { points, total, nulls, other_dimensions, dimensions, explained } = map;
  const isSample = points.length + other_dimensions < total - nulls;
  const facts = [
    `${formatNumber(points.length)} de ${plural(total, "fila")}${filtered ? " con estos filtros" : ""}${isSample ? ", elegidas como muestra" : ""}`,
    nulls > 0 && `${plural(nulls, "fila")} sin dibujar: su vector es NULL`,
    other_dimensions > 0 &&
      `${plural(other_dimensions, "fila")}${isSample ? " de la muestra" : ""} sin dibujar: su vector no es de ${dimensions === null ? "la misma dimensión" : `${dimensions} dimensiones`}`,
  ].filter(Boolean);
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-0.5 border-t px-3 py-1.5 text-xs text-muted-foreground">
      <p className="tabular-nums">{facts.join(" · ")}</p>
      {points.length === 1 ? (
        <p>Con un solo vector no hay con qué compararlo.</p>
      ) : explained ? (
        <p>
          El eje horizontal muestra el {percent.format(explained[0])} de la variación y el vertical,
          el {percent.format(explained[1])}. Dos puntos que acá están juntos pueden ser distintos en
          la parte que no se ve.
        </p>
      ) : (
        <p>
          Cerca significa parecido. El tamaño de un grupo y la distancia entre grupos no dicen nada.
        </p>
      )}
    </div>
  );
}
