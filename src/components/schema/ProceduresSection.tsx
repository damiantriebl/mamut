import { Copy, FileCode2, FunctionSquare } from "lucide-react";
import type { StoredProcedureInfo } from "@/types/database";
import type { ExplorerActions } from "./actions";
import { matches } from "./search";
import { Section } from "./Section";
import { TreeItem } from "./TreeItem";
import type { Loaded } from "./useLoad";
import type { OpenNodes } from "./useOpenNodes";

interface ProceduresSectionProps {
  loaded: Loaded<StoredProcedureInfo[]>;
  search: string;
  nodes: OpenNodes;
  actions: ExplorerActions;
}

export function ProceduresSection({ loaded, search, nodes, actions }: ProceduresSectionProps) {
  const all = loaded.data ?? [];
  const shown = all.filter((p) => matches(p, search));
  const showSchema = new Set(all.map((p) => p.schema)).size > 1;

  return (
    <Section
      title="Funciones"
      loaded={loaded}
      shown={shown}
      searching={search !== ""}
      openByDefault={false}
      nodes={nodes}
      empty="La base no tiene funciones propias."
      errorMessage="No se pudieron leer las funciones."
    >
      {shown.map((procedure) => {
        const { schema, name, language, return_type } = procedure;
        const kind = procedure.is_procedure ? "procedimiento" : "función";
        const signature = `(${procedure.arguments})`;
        const showDefinition = () => actions.openQuery(procedure.definition, name);
        return (
          <TreeItem
            // Puede haber varias con el mismo nombre y distintos argumentos.
            key={JSON.stringify([schema, name, procedure.arguments])}
            level={2}
            label={`${showSchema ? `${schema}.` : ""}${name}${signature}, ${kind}, ${language}`}
            title={[
              `${schema}.${name}${signature}`,
              return_type && `Devuelve ${return_type}`,
              `${kind}, ${language}`,
            ]
              .filter(Boolean)
              .join("\n")}
            icon={<FunctionSquare className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
            content={
              <>
                <span className="truncate">
                  {showSchema && <span className="text-muted-foreground">{schema}.</span>}
                  {name}
                  <span className="text-xs text-muted-foreground">{signature}</span>
                </span>
                <span className="ml-auto shrink-0 text-xs text-muted-foreground">{language}</span>
              </>
            }
            onActivate={showDefinition}
            menuLabel={`Acciones de ${name}`}
            menu={[
              { label: "Ver definición", icon: FileCode2, onSelect: showDefinition },
              { label: "Copiar nombre", icon: Copy, onSelect: () => actions.copyName(name) },
            ]}
          />
        );
      })}
    </Section>
  );
}
