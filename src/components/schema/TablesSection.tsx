import { useState } from "react";
import { Copy, Download, FileCode2, ListPlus, Star, StarOff, Table2 } from "lucide-react";
import type { TableInfo } from "@/types/database";
import { formatNumber, plural } from "@/utils/format";
import type { ExplorerActions } from "./actions";
import { matches } from "./search";
import { Section } from "./Section";
import { selectSql } from "./sql";
import { TableDetails, type TableLoaders } from "./TableDetails";
import { TreeItem } from "./TreeItem";
import type { useFavorites } from "./useFavorites";
import { tableKey, type Loaded } from "./useLoad";
import type { OpenNodes } from "./useOpenNodes";
import { describeVectors, vectorActions, VectorMark, vectorsOf, type VectorsByTable } from "./vectors";

interface TablesSectionProps {
  loaded: Loaded<TableInfo[]>;
  search: string;
  nodes: OpenNodes;
  favorites: ReturnType<typeof useFavorites>;
  loaders: TableLoaders;
  vectors: VectorsByTable;
  actions: ExplorerActions;
}

const FAVORITES = { key: "favorites", title: "Favoritas", label: "Favoritas" };

export function TablesSection({
  loaded,
  search,
  nodes,
  favorites: { isFavorite, toggleFavorite },
  loaders,
  vectors,
  actions,
}: TablesSectionProps) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const toggleTable = (key: string) =>
    setExpanded((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const all = loaded.data ?? [];
  const schemas = [...new Set(all.map((t) => t.schema))];
  const shown = all.filter((t) => matches(t, search));
  const favorites = shown.filter(isFavorite);
  const others = shown.filter((t) => !isFavorite(t));

  const row = (table: TableInfo, level: number, showSchema: boolean) => {
    const key = tableKey(table);
    const favorite = isFavorite(table);
    const rows = table.row_count;
    const vectorColumns = vectorsOf(vectors, table);
    const Icon = favorite ? Star : Table2;
    return (
      <TreeItem
        key={key}
        level={level}
        label={[
          showSchema ? `${table.schema}.${table.name}` : table.name,
          rows !== null && `unas ${plural(rows, "fila")}`,
          vectorColumns.length > 0 && "con vectores",
        ]
          .filter(Boolean)
          .join(", ")}
        title={`${table.schema}.${table.name}\n${
          rows === null
            ? "Sin estimación de filas: la tabla nunca se analizó"
            : `Unas ${plural(rows, "fila")}, según la última estimación`
        }${vectorColumns.length > 0 ? `\n${describeVectors(vectorColumns)}` : ""}`}
        icon={
          <Icon
            className={`h-3.5 w-3.5 shrink-0 text-muted-foreground ${favorite ? "fill-current" : ""}`}
          />
        }
        content={
          <>
            <span className="truncate">
              {showSchema && <span className="text-muted-foreground">{table.schema}.</span>}
              {table.name}
            </span>
            {vectorColumns.length > 0 && <VectorMark />}
            <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
              {rows === null ? "—" : `~${formatNumber(rows)}`}
            </span>
          </>
        }
        open={expanded.has(key)}
        onToggle={() => toggleTable(key)}
        onActivate={() => actions.openTable(table, { isView: false })}
        menuLabel={`Acciones de ${table.name}`}
        menu={[
          {
            label: "Abrir",
            icon: Table2,
            onSelect: () => actions.openTable(table, { isView: false }),
          },
          ...vectorActions(table, vectorColumns, actions),
          {
            label: "Nueva consulta",
            icon: FileCode2,
            onSelect: () => actions.openQuery(selectSql(table), table.name),
          },
          { label: "Copiar nombre", icon: Copy, onSelect: () => actions.copyName(table.name) },
          { label: "Exportar…", icon: Download, onSelect: () => actions.exportTable(table) },
          { label: "Crear índice…", icon: ListPlus, onSelect: () => actions.createIndex(table) },
          {
            label: favorite ? "Quitar de favoritas" : "Marcar como favorita",
            icon: favorite ? StarOff : Star,
            onSelect: () => toggleFavorite(table),
          },
        ]}
      >
        <TableDetails
          table={table}
          level={level + 1}
          loaders={loaders}
          vectors={vectorColumns}
          actions={actions}
        />
      </TreeItem>
    );
  };

  const group = (
    { key, title, label }: { key: string; title: string; label: string },
    tables: TableInfo[],
    byDefault: boolean,
  ) => {
    if (tables.length === 0) return null;
    const count = formatNumber(tables.length);
    return (
      <TreeItem
        key={key}
        level={2}
        label={`${label}, ${count}`}
        open={nodes.isOpen(key, byDefault)}
        onToggle={() => nodes.toggle(key, byDefault)}
        content={
          <>
            <span className="truncate text-muted-foreground">{title}</span>
            <span className="ml-auto text-xs tabular-nums text-muted-foreground">{count}</span>
          </>
        }
      >
        {tables.map((table) => row(table, 3, key === FAVORITES.key))}
      </TreeItem>
    );
  };

  // Con muchos esquemas (Supabase trae una docena) se abre solo el principal.
  const mainSchema = schemas.includes("public") ? "public" : schemas[0];

  return (
    <Section
      title="Tablas"
      loaded={loaded}
      shown={shown}
      searching={search !== ""}
      openByDefault
      nodes={nodes}
      empty="La base no tiene tablas."
      errorMessage="No se pudieron leer las tablas."
    >
      {schemas.length > 1 ? (
        <>
          {group(FAVORITES, favorites, true)}
          {schemas.map((schema) =>
            group(
              { key: `schema:${schema}`, title: schema, label: `Esquema ${schema}` },
              others.filter((t) => t.schema === schema),
              schema === mainSchema,
            ),
          )}
        </>
      ) : (
        [...favorites, ...others].map((table) => row(table, 2, false))
      )}
    </Section>
  );
}
