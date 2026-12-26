import { Editor } from "@monaco-editor/react";
import { editor as monacoEditor, Range } from "monaco-editor/esm/vs/editor/editor.api";
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useState } from "react";
import { appendQuery } from "./appendQuery";
import { THEME } from "./monaco";

export interface SqlEditorHandle {
  /** Texto seleccionado, o vacío. */
  getSelectedText: () => string;
  /** Agrega la consulta al final y la deja seleccionada, lista para ejecutar. */
  append: (query: string) => void;
}

export interface SqlEditorProps {
  sql: string;
  onSqlChange: (sql: string) => void;
  onSelectionChange: (hasSelection: boolean) => void;
}

type CodeEditor = monacoEditor.IStandaloneCodeEditor;

const OPTIONS: monacoEditor.IStandaloneEditorConstructionOptions = {
  ariaLabel: "Consulta SQL",
  placeholder: "Escribí una consulta SQL. Se ejecuta con Ctrl+Enter.",
  fontSize: 13,
  tabSize: 2,
  minimap: { enabled: false },
  stickyScroll: { enabled: false },
  scrollBeyondLastLine: false,
  lineNumbersMinChars: 3,
  padding: { top: 8, bottom: 8 },
  // El panel recorta lo que se sale, y con poco alto taparía las sugerencias.
  fixedOverflowWidgets: true,
  // Preguntaría con `window.confirm` y cambiaría los datos que se pegaron.
  unusualLineTerminators: "off",
};

const toLf = (text: string) => text.replace(/\r\n?/g, "\n");

const selectedText = (editor: CodeEditor) => {
  const selection = editor.getSelection();
  return (selection && editor.getModel()?.getValueInRange(selection)) ?? "";
};

/** Reemplaza el texto como una edición más, así Ctrl+Z lo recupera. */
function replaceText(editor: CodeEditor, text: string) {
  const range = editor.getModel()?.getFullModelRange();
  if (!range) return;
  editor.pushUndoStop();
  editor.executeEdits("postgress", [{ range, text, forceMoveMarkers: true }]);
  editor.pushUndoStop();
}

export const SqlEditor = forwardRef<SqlEditorHandle, SqlEditorProps>(function SqlEditor(
  { sql, onSqlChange, onSelectionChange },
  ref,
) {
  const [editor, setEditor] = useState<CodeEditor | null>(null);

  const handleMount = (mounted: CodeEditor) => {
    // En Windows Monaco usa CRLF, que terminaría dentro de los textos que se guardan.
    mounted.getModel()?.setEOL(monacoEditor.EndOfLineSequence.LF);
    mounted.focus();
    setEditor(mounted);
  };

  useImperativeHandle(
    ref,
    () => ({
      getSelectedText: () => (editor ? selectedText(editor) : ""),
      append: (query) => {
        const model = editor?.getModel();
        if (!editor || !model) return;
        const added = toLf(query);
        const text = appendQuery(editor.getValue(), added);
        replaceText(editor, text);
        const range = Range.fromPositions(
          model.getPositionAt(text.length - added.length),
          model.getPositionAt(text.length),
        );
        editor.setSelection(range);
        editor.revealRangeInCenterIfOutsideViewport(range);
        editor.focus();
      },
    }),
    [editor],
  );

  // Solo cuando el cambio vino de afuera: volver a poner lo que se acaba de
  // escribir movería el cursor. Antes de pintar, para no pisar otra tecla.
  useLayoutEffect(() => {
    const text = toLf(sql);
    if (editor && editor.getValue() !== text) replaceText(editor, text);
  }, [editor, sql]);

  useEffect(() => {
    const subscription = editor?.onDidChangeCursorSelection(() =>
      onSelectionChange(selectedText(editor).trim() !== ""),
    );
    return () => subscription?.dispose();
  }, [editor, onSelectionChange]);

  return (
    <Editor
      language="pgsql"
      theme={THEME}
      options={OPTIONS}
      defaultValue={sql}
      loading={null}
      onMount={handleMount}
      onChange={(value) => onSqlChange(value ?? "")}
    />
  );
});
