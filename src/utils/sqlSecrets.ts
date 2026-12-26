const NAME = "(?:password|passwd|pwd|contrase[ñn]a|clave|secret|token|api_?key)";

const PATTERNS = [
  // PASSWORD 'x', PASSWORD E'x', PASSWORD $$x$$, password=x, "password" = 'x',
  // (email, password) = ('a', 'x') y el JSON {"password": "x"}. No un cast: password::text
  new RegExp(`${NAME}[\\s"')]*(?:=|:(?!:)|(?:e|u&)?'|\\$)`, "i"),
  // INSERT INTO usuarios (email, password) VALUES (...)
  new RegExp(`\\binsert\\s+into\\b[^;]*\\([^)]*${NAME}`, "i"),
  // postgresql://usuario:clave@host
  /:\/\/[^\s:/@']+:[^\s@']+@/,
];

const COMMENTS = /--[^\n]*|\/\*[\s\S]*?\*\//g;

/** Ante la duda, sí: es preferible no recordar una consulta que dejar una clave en disco. */
export function hasSecret(sql: string) {
  // También sin quitar nada: lo que parece un comentario puede ser parte de una clave.
  const versions = [sql, sql.replace(COMMENTS, " ")];
  return versions.some((text) => PATTERNS.some((pattern) => pattern.test(text)));
}
