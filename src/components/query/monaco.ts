import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
// `editor.all` no trae la paleta de comandos, que ocuparía F1.
import "monaco-editor/esm/vs/editor/editor.all";
import "monaco-editor/esm/vs/basic-languages/pgsql/pgsql.contribution";

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };

// Sin esto, @monaco-editor/react baja el editor de un CDN y no anda sin internet.
loader.config({ monaco });

export const THEME = "postgress";

// Monaco solo acepta hexadecimales: son los tokens de `.dark` en src/index.css.
monaco.editor.defineTheme(THEME, {
  base: "vs-dark",
  inherit: true,
  rules: [
    // El tema base pinta el SQL con rojo y fucsia puros.
    { token: "string.sql", foreground: "ce9178" },
    { token: "predefined.sql", foreground: "dcdcaa" },
    { token: "operator.sql", foreground: "9ca3af" },
  ],
  colors: {
    "editor.background": "#030711",
    "editor.foreground": "#e1e7ef",
    "editorLineNumber.foreground": "#6b7280",
    "editorLineNumber.activeForeground": "#e1e7ef",
    "editor.placeholder.foreground": "#9ca3af",
    "editorWidget.background": "#111827",
    "editorWidget.border": "#1f2937",
    "input.background": "#030711",
    "focusBorder": "#d1d5db",
  },
});
