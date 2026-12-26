import { useCallback } from "react";
import { Copy, FileCode2, Key, Link2, Trash2, Zap } from "lucide-react";
import type { ColumnInfo, IndexInfo, TableMetadata, TableRef } from "@/types/database";
import type { VectorColumn } from "@/types/vectors";
import { formatBytes } from "@/utils/format";
import type { ExplorerActions } from "./actions";
import { LoadError, TreeNote } from "./Section";
import { TreeItem } from "./TreeItem";
import { useLoad } from "./useLoad";
import { VectorMark } from "./vectors";

/** Lecturas por tabla, recordadas hasta que se actualiza la estructura. */
export interface TableLoaders {
  metadata: (table: TableRef) => Promise<TableMetadata>;
  indexes: (table: TableRef) => Promise<IndexInfo[]>;
}

interface TableDetailsProps {
  table: TableRef;
  level: number;
  loaders: TableLoaders;
  vectors: VectorColumn[];
  actions: ExplorerActions;
}

const VECTOR_INDEXES = ["hnsw", "ivfflat"];

const ICON = "h-3.5 w-3.5 shrink-0 text-muted-foreground";

function columnFacts(column: ColumnInfo) {
  return [
    column.name,
    column.data_type,
    column.is_primary_key && "clave primaria",
    column.is_foreign_key && "clave foránea",
    !column.is_nullable && "obligatoria",
    column.is_generated && "generada",
  ].filter(Boolean);
}

function Column({
  column,
  level,
  onOpenVectors,
}: {
  column: ColumnInfo;
  level: number;
  /** Solo en columnas vectoriales. */
  onOpenVectors?: () => void;
}) {
  const facts = columnFacts(column);
  const extra = [
    column.default_value !== null && `por defecto: ${column.default_value}`,
    column.enum_values && `valores: ${column.enum_values.join(", ")}`,
    onOpenVectors && "Clic para analizar sus vectores",
  ].filter(Boolean);
  return (
    <TreeItem
      level={level}
      label={facts.join(", ")}
      title={[...facts, ...extra].join("\n")}
      icon={
        column.is_primary_key ? (
          <Key className={ICON} />
        ) : column.is_foreign_key ? (
          <Link2 className={ICON} />
        ) : onOpenVectors ? (
          <VectorMark />
        ) : (
          <span className="w-3.5 shrink-0" />
        )
      }
      onActivate={onOpenVectors}
      content={
        <>
          <span className="max-w-[70%] shrink-0 truncate font-mono text-xs">{column.name}</span>
          {!column.is_nullable && <span className="-ml-1 text-xs text-muted-foreground">*</span>}
          <span className="ml-auto min-w-0 truncate font-mono text-xs text-muted-foreground">
            {column.data_type}
          </span>
        </>
      }
    />
  );
}

function Index({
  index,
  level,
  actions,
}: {
  index: IndexInfo;
  level: number;
  actions: ExplorerActions;
}) {
  const columns = index.columns.join(", ");
  const facts = [
    index.index_type,
    index.is_primary ? "clave primaria" : index.is_unique && "único",
    index.size_bytes !== null && formatBytes(index.size_bytes),
  ].filter(Boolean);
  return (
    <TreeItem
      level={level}
      label={`Índice ${index.name} en ${columns}, ${facts.join(", ")}`}
      title={[index.name, `(${columns})`, ...facts].join("\n")}
      icon={index.is_primary ? <Key className={ICON} /> : <Zap className={ICON} />}
      content={
        <>
          <span className="truncate font-mono text-xs">{index.name}</span>
          {index.is_unique && !index.is_primary && (
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">único</span>
          )}
          {VECTOR_INDEXES.includes(index.index_type) && (
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">
              {index.index_type}
            </span>
          )}
        </>
      }
      menuLabel={`Acciones del índice ${index.name}`}
      menu={[
        {
          label: "Ver definición",
          icon: FileCode2,
          onSelect: () => actions.openQuery(`${index.definition};`, index.name),
        },
        { label: "Copiar nombre", icon: Copy, onSelect: () => actions.copyName(index.name) },
        // La clave primaria no se puede quitar borrando su índice.
        ...(index.is_primary
          ? []
          : [
              {
                label: "Borrar índice…",
                icon: Trash2,
                destructive: true,
                onSelect: () => actions.dropIndex(index),
              },
            ]),
      ]}
    />
  );
}

/** Columnas, relaciones e índices de una tabla desplegada. */
export function TableDetails({ table, level, loaders, vectors, actions }: TableDetailsProps) {
  const { schema, name } = table;
  const metadata = useLoad(
    useCallback(() => loaders.metadata({ schema, name }), [loaders, schema, name]),
  );
  const indexes = useLoad(
    useCallback(() => loaders.indexes({ schema, name }), [loaders, schema, name]),
  );
  const relations = metadata.data?.foreign_keys ?? [];
  const note = level - 1;

  return (
    <div className="pb-1">
      {metadata.error && (
        <LoadError message="No se pudieron leer las columnas." loaded={metadata} />
      )}
      {!metadata.data && metadata.loading && <TreeNote level={note}>Cargando…</TreeNote>}
      {metadata.data?.columns.map((column) => (
        <Column
          key={column.name}
          column={column}
          level={level}
          onOpenVectors={
            vectors.some((v) => v.column === column.name)
              ? () => actions.openVectors(table, column.name)
              : undefined
          }
        />
      ))}

      {relations.length > 0 && <TreeNote level={note}>Relaciones</TreeNote>}
      {relations.map((relation) => {
        const target = {
          schema: relation.referenced_schema,
          name: relation.referenced_table,
        };
        const targetName = target.schema === schema ? target.name : `${target.schema}.${target.name}`;
        const from = relation.columns.join(", ");
        const to = `${targetName} (${relation.referenced_columns.join(", ")})`;
        return (
          <TreeItem
            key={relation.name}
            level={level}
            label={`Relación de ${from} con ${to}`}
            title={`${relation.name}\n${from} → ${to}\nClic para abrir ${targetName}`}
            icon={<Link2 className={ICON} />}
            onActivate={() => actions.openTable(target, { isView: false })}
            content={
              <span className="truncate font-mono text-xs">
                {from} <span className="text-muted-foreground">→</span> {targetName}
              </span>
            }
          />
        );
      })}

      {indexes.error && <LoadError message="No se pudieron leer los índices." loaded={indexes} />}
      {indexes.data && (
        <TreeNote level={note}>{indexes.data.length > 0 ? "Índices" : "Sin índices"}</TreeNote>
      )}
      {indexes.data?.map((index) => (
        <Index key={index.name} index={index} level={level} actions={actions} />
      ))}
    </div>
  );
}
