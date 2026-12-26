import type { IndexInfo, TableRef } from "@/types/database";

/** Lo que se puede hacer desde una fila del explorador. */
export interface ExplorerActions {
  openTable: (table: TableRef, options: { isView: boolean }) => void;
  openQuery: (sql: string, title?: string) => void;
  openVectors: (table: TableRef, column: string) => void;
  copyName: (name: string) => void;
  exportTable: (table: TableRef) => void;
  createIndex: (table: TableRef) => void;
  dropIndex: (index: IndexInfo) => void;
}
