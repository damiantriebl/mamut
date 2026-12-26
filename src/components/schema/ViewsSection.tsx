import { Copy, Eye, FileCode2, Layers } from "lucide-react";
import type { ViewInfo } from "@/types/database";
import { formatBytes } from "@/utils/format";
import type { ExplorerActions } from "./actions";
import { matches } from "./search";
import { Section } from "./Section";
import { viewDefinitionSql } from "./sql";
import { TreeItem } from "./TreeItem";
import { tableKey, type Loaded } from "./useLoad";
import type { OpenNodes } from "./useOpenNodes";
import {
  describeVectors,
  vectorActions,
  VectorMark,
  vectorsOf,
  type VectorsByTable,
} from "./vectors";

interface ViewsSectionProps {
  loaded: Loaded<ViewInfo[]>;
  search: string;
  nodes: OpenNodes;
  vectors: VectorsByTable;
  actions: ExplorerActions;
}

export function ViewsSection({ loaded, search, nodes, vectors, actions }: ViewsSectionProps) {
  const all = loaded.data ?? [];
  const shown = all.filter((v) => matches(v, search));
  const showSchema = new Set(all.map((v) => v.schema)).size > 1;

  return (
    <Section
      title="Vistas"
      loaded={loaded}
      shown={shown}
      searching={search !== ""}
      openByDefault={false}
      nodes={nodes}
      empty="La base no tiene vistas."
      errorMessage="No se pudieron leer las vistas."
    >
      {shown.map((view) => {
        const kind = view.is_materialized ? "vista materializada" : "vista";
        const Icon = view.is_materialized ? Layers : Eye;
        const vectorColumns = vectorsOf(vectors, view);
        const hasVectors = vectorColumns.length > 0;
        const open = () => actions.openTable(view, { isView: true });
        return (
          <TreeItem
            key={tableKey(view)}
            level={2}
            label={`${showSchema ? `${view.schema}.` : ""}${view.name}, ${kind}${hasVectors ? ", con vectores" : ""}`}
            title={[`${view.schema}.${view.name}`, kind, hasVectors && describeVectors(vectorColumns)]
              .filter(Boolean)
              .join("\n")}
            icon={<Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
            content={
              <>
                <span className="truncate">
                  {showSchema && <span className="text-muted-foreground">{view.schema}.</span>}
                  {view.name}
                </span>
                {hasVectors && <VectorMark />}
                {view.size_bytes !== null && (
                  <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
                    {formatBytes(view.size_bytes)}
                  </span>
                )}
              </>
            }
            onActivate={open}
            menuLabel={`Acciones de ${view.name}`}
            menu={[
              { label: "Abrir", icon: Icon, onSelect: open },
              ...vectorActions(view, vectorColumns, actions),
              {
                label: "Ver definición",
                icon: FileCode2,
                onSelect: () => actions.openQuery(viewDefinitionSql(view), view.name),
              },
              { label: "Copiar nombre", icon: Copy, onSelect: () => actions.copyName(view.name) },
            ]}
          />
        );
      })}
    </Section>
  );
}
