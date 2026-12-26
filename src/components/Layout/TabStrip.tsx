import { useEffect, useRef, type KeyboardEvent } from "react";
import { Eye, Filter, Plus, ScatterChart, Table2, TerminalSquare, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Tab } from "@/hooks/useTabManager";
import { cn } from "@/lib/utils";

export const tabId = (id: string) => `pestaña-${id}`;
export const panelId = (id: string) => `panel-${id}`;

interface TabStripProps {
  tabs: Tab[];
  activeId: string | null;
  onActivate: (id: string) => void;
  /** Devuelve `false` si se decidió no cerrarla. */
  onClose: (id: string) => Promise<boolean>;
  onNewQuery: () => void;
}

export function TabStrip({ tabs, activeId, onActivate, onClose, onNewQuery }: TabStripProps) {
  const list = useRef<HTMLDivElement>(null);
  const activeTab = () =>
    list.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');

  // Al activarla y también si cambia el ancho. Se observa la lista y se mueve el
  // contenedor de la pestaña, para que entre su botón de cerrar.
  useEffect(() => {
    if (!list.current) return;
    const observer = new ResizeObserver(() =>
      activeTab()?.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" }),
    );
    observer.observe(list.current);
    return () => observer.disconnect();
  }, [activeId]);

  /** Al cerrar se va el botón que tenía el foco: pasa a la pestaña que quedó activa. */
  const closeAndRefocus = async (id: string) => {
    if (await onClose(id)) requestAnimationFrame(() => activeTab()?.focus());
  };

  const handleKeyDown = (event: KeyboardEvent, index: number) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key === "Delete") {
      event.preventDefault();
      void closeAndRefocus(tabs[index].id);
      return;
    }
    const next = {
      ArrowLeft: (index - 1 + tabs.length) % tabs.length,
      ArrowRight: (index + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    onActivate(tabs[next].id);
    document.getElementById(tabId(tabs[next].id))?.focus();
  };

  return (
    <div className="flex h-9 shrink-0 items-stretch border-b bg-muted/40">
      <div
        ref={list}
        role="tablist"
        aria-label="Pestañas abiertas"
        // La rueda común no se mueve de costado y la barra no entra en este alto.
        onWheel={(event) => (event.currentTarget.scrollLeft += event.deltaY)}
        className="flex min-w-0 overflow-x-auto [scrollbar-width:none]"
      >
        {tabs.map((tab, index) => {
          const active = tab.id === activeId;
          return (
            <div
              key={tab.id}
              role="presentation"
              // Sin esto, el clic del medio activa el desplazamiento automático.
              onMouseDown={(event) => event.button === 1 && event.preventDefault()}
              onAuxClick={(event) => event.button === 1 && void onClose(tab.id)}
              className={cn(
                "flex max-w-56 shrink-0 items-center border-r border-t-2 border-t-transparent pr-1.5 text-muted-foreground",
                active ? "border-t-foreground bg-background text-foreground" : "hover:bg-accent/50",
              )}
            >
              <button
                type="button"
                role="tab"
                id={tabId(tab.id)}
                aria-selected={active}
                aria-controls={panelId(tab.id)}
                tabIndex={active ? 0 : -1}
                title={describeTab(tab)}
                onClick={() => onActivate(tab.id)}
                onKeyDown={(event) => handleKeyDown(event, index)}
                className="flex h-full min-w-0 items-center gap-2 pl-3 pr-2 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <TabIcon tab={tab} />
                <span className="truncate">{tab.title}</span>
              </button>
              <button
                type="button"
                aria-label={`Cerrar ${tab.title}`}
                title="Cerrar (Ctrl+W)"
                tabIndex={active ? 0 : -1}
                onClick={() => void closeAndRefocus(tab.id)}
                className="shrink-0 rounded-sm p-0.5 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <X aria-hidden className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </div>
      <Button
        variant="ghost"
        size="sm"
        className="h-full shrink-0 rounded-none px-2.5 focus-visible:ring-inset"
        aria-label="Nueva consulta"
        title="Nueva consulta (Ctrl+T)"
        onClick={onNewQuery}
      >
        <Plus aria-hidden />
      </Button>
    </div>
  );
}

function TabIcon({ tab }: { tab: Tab }) {
  const Icon =
    tab.kind === "query"
      ? TerminalSquare
      : tab.kind === "vectors"
        ? ScatterChart
        : tab.filters.length > 0
          ? Filter
          : tab.isView
            ? Eye
            : Table2;
  return <Icon aria-hidden className="h-3.5 w-3.5 shrink-0" />;
}

/** Distingue dos pestañas con el mismo nombre: otro esquema u otro filtro. */
function describeTab(tab: Tab) {
  if (tab.kind === "query") return tab.title;
  if (tab.kind === "vectors") return `Vectores de ${tab.table.schema}.${tab.table.name}.${tab.column}`;
  const filters = tab.filters.map((f) => `${f.column} ${f.operator} ${f.value}`.trim());
  return [`${tab.table.schema}.${tab.table.name}`, ...filters].join("\n");
}
