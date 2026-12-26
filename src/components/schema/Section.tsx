import type { ReactNode } from "react";
import { ErrorNotice } from "@/components/files/ErrorNotice";
import { Button } from "@/components/ui/button";
import { formatNumber } from "@/utils/format";
import { TreeItem } from "./TreeItem";
import type { Loaded } from "./useLoad";
import type { OpenNodes } from "./useOpenNodes";

export function LoadError({ message, loaded }: { message: string; loaded: Loaded<unknown> }) {
  return (
    <ErrorNotice
      className="mx-2 my-1"
      message={`${message}\n${loaded.error}`}
      action={
        <Button
          variant="outline"
          size="sm"
          className="h-6 px-2"
          disabled={loaded.loading}
          onClick={loaded.retry}
        >
          Reintentar
        </Button>
      }
    />
  );
}

/** Texto suelto dentro del árbol, alineado con las filas de ese nivel. */
export function TreeNote({ level, children }: { level: number; children: ReactNode }) {
  return (
    <p
      style={{ paddingLeft: level * 12 + 18 }}
      className="pr-2 pt-1 text-xs leading-5 text-muted-foreground"
    >
      {children}
    </p>
  );
}

interface SectionProps<T> {
  title: string;
  loaded: Loaded<T[]>;
  /** Lo que coincide con la búsqueda. */
  shown: T[];
  searching: boolean;
  openByDefault: boolean;
  nodes: OpenNodes;
  empty: string;
  errorMessage: string;
  children: ReactNode;
}

export function Section<T>({
  title,
  loaded,
  shown,
  searching,
  openByDefault,
  nodes,
  empty,
  errorMessage,
  children,
}: SectionProps<T>) {
  const { data, error, loading } = loaded;
  if (searching && shown.length === 0 && !error) return null;
  const count = data && formatNumber(shown.length);

  return (
    <>
      <TreeItem
        level={1}
        label={count ? `${title}, ${count}` : title}
        open={nodes.isOpen(title, openByDefault)}
        onToggle={() => nodes.toggle(title, openByDefault)}
        content={
          <>
            <span className="font-medium">{title}</span>
            <span className="ml-auto text-xs tabular-nums text-muted-foreground">{count}</span>
          </>
        }
      >
        {!data && loading && <TreeNote level={1}>Cargando…</TreeNote>}
        {data?.length === 0 && <TreeNote level={1}>{empty}</TreeNote>}
        {children}
      </TreeItem>
      {/* Fuera de lo desplegable: un error se tiene que ver aunque esté plegada. */}
      {error && <LoadError message={errorMessage} loaded={loaded} />}
    </>
  );
}
