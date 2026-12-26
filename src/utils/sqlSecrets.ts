const PATTERNS = [
  // PASSWORD 'x', PASSWORD E'x', PASSWORD $$x$$, password=x y user_password = 'x'
  /password\s*(=|(e|u&)?'|\$)/i,
  // INSERT INTO usuarios (email, password) VALUES (...)
  /\binsert\s+into\b[^;]*\([^)]*password/i,
  // postgresql://usuario:clave@host
  /:\/\/[^\s:/@']+:[^\s@']+@/,
];

/** Ante la duda, sí: es preferible no recordar una consulta que dejar una clave en disco. */
export const hasSecret = (sql: string) => PATTERNS.some((pattern) => pattern.test(sql));
