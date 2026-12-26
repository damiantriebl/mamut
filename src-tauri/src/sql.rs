//! Utilidades de SQL: citar identificadores y valores, y separar y analizar
//! sentencias sin confundirse con comillas, comentarios o bloques `$$`.

use serde::Serialize;

/// Cita un identificador: `mi"tabla` -> `"mi""tabla"`.
pub fn quote_ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// Cita un valor de texto. Con barras invertidas usa la forma `E'...'`, que vale
/// lo mismo sea cual sea `standard_conforming_strings`.
pub fn quote_literal(value: &str) -> String {
    let escaped = value.replace('\'', "''");
    if escaped.contains('\\') {
        format!("E'{}'", escaped.replace('\\', "\\\\"))
    } else {
        format!("'{}'", escaped)
    }
}

/// `"esquema"."objeto"`
pub fn qualified(schema: &str, name: &str) -> String {
    format!("{}.{}", quote_ident(schema), quote_ident(name))
}

/// Convierte un valor JSON en un literal SQL. Va siempre entre comillas para que
/// Postgres lo interprete según el tipo de la columna.
pub fn json_literal(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::Null => "NULL".to_string(),
        serde_json::Value::String(s) => quote_literal(s),
        other => quote_literal(&other.to_string()),
    }
}

fn is_ident_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$' || b >= 0x80
}

/// Si en `i` empieza un delimitador `$tag$`, devuelve su largo.
fn dollar_tag_len(bytes: &[u8], i: usize) -> Option<usize> {
    if bytes[i] != b'$' || (i > 0 && is_ident_byte(bytes[i - 1])) {
        return None;
    }
    let mut j = i + 1;
    while j < bytes.len() && bytes[j] != b'$' {
        let b = bytes[j];
        let valid =
            b.is_ascii_alphabetic() || b == b'_' || b >= 0x80 || (j > i + 1 && b.is_ascii_digit());
        if !valid {
            return None;
        }
        j += 1;
    }
    (j < bytes.len()).then_some(j + 1 - i)
}

fn find_from(bytes: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    bytes[from.min(bytes.len())..]
        .windows(needle.len())
        .position(|w| w == needle)
        .map(|p| p + from)
}

/// Copia del SQL con el mismo largo en bytes, donde el contenido de textos,
/// identificadores citados y comentarios queda reemplazado. Los comentarios pasan
/// a espacios y lo demás a `_`.
fn mask(sql: &str) -> Vec<u8> {
    let bytes = sql.as_bytes();
    let mut out = bytes.to_vec();
    let mut i = 0;
    while i < bytes.len() {
        let (end, fill) = match bytes[i] {
            b'-' if bytes.get(i + 1) == Some(&b'-') => {
                (find_from(bytes, b"\n", i).unwrap_or(bytes.len()), b' ')
            }
            b'/' if bytes.get(i + 1) == Some(&b'*') => {
                // Los comentarios de bloque de Postgres se pueden anidar.
                let mut depth = 1;
                let mut j = i + 2;
                while j < bytes.len() && depth > 0 {
                    if bytes[j..].starts_with(b"/*") {
                        depth += 1;
                        j += 2;
                    } else if bytes[j..].starts_with(b"*/") {
                        depth -= 1;
                        j += 2;
                    } else {
                        j += 1;
                    }
                }
                (j, b' ')
            }
            quote @ (b'\'' | b'"') => {
                let escapes = quote == b'\''
                    && i > 0
                    && matches!(bytes[i - 1], b'e' | b'E')
                    && (i < 2 || !is_ident_byte(bytes[i - 2]));
                let mut j = i + 1;
                while j < bytes.len() {
                    if escapes && bytes[j] == b'\\' {
                        j += 2;
                    } else if bytes[j] == quote {
                        if bytes.get(j + 1) == Some(&quote) {
                            j += 2;
                        } else {
                            j += 1;
                            break;
                        }
                    } else {
                        j += 1;
                    }
                }
                (j, b'_')
            }
            b'$' => match dollar_tag_len(bytes, i) {
                Some(len) => {
                    let end = find_from(bytes, &bytes[i..i + len], i + len)
                        .map_or(bytes.len(), |p| p + len);
                    (end, b'_')
                }
                None => {
                    i += 1;
                    continue;
                }
            },
            _ => {
                i += 1;
                continue;
            }
        };
        let end = end.min(bytes.len());
        out[i..end].fill(fill);
        // Que `WHERE"id"` siga siendo dos palabras.
        out[i] = b' ';
        i = end;
    }
    out
}

/// Palabras en mayúsculas de cada sentencia, sin textos ni comentarios.
fn statement_words(sql: &str) -> Vec<Vec<String>> {
    mask(sql)
        .split(|b| *b == b';')
        .map(|statement| {
            statement
                .split(|b| !is_ident_byte(*b))
                .filter(|w| !w.is_empty())
                .map(|w| String::from_utf8_lossy(w).to_uppercase())
                .collect::<Vec<_>>()
        })
        .filter(|words| !words.is_empty())
        .collect()
}

/// Cantidad de sentencias reales (no cuenta vacías ni comentarios sueltos).
pub fn statement_count(sql: &str) -> usize {
    statement_words(sql).len()
}

/// Estado de la transacción explícita después de ejecutar `sql`.
pub fn transaction_after(sql: &str, already_open: bool) -> bool {
    statement_words(sql)
        .iter()
        .fold(already_open, |open, words| {
            let second = words.get(1).map(String::as_str);
            match words[0].as_str() {
                "BEGIN" => true,
                "START" if second == Some("TRANSACTION") => true,
                "COMMIT" | "END" | "ABORT" => false,
                "ROLLBACK" => open && words.iter().any(|w| w == "TO"),
                _ => open,
            }
        })
}

/// `COPY ... FROM stdin` necesita datos fuera del SQL y no se puede ejecutar así.
pub fn has_copy_from_stdin(sql: &str) -> bool {
    statement_words(sql).iter().any(|words| {
        words[0] == "COPY" && words.windows(2).any(|w| w[0] == "FROM" && w[1] == "STDIN")
    })
}

/// El SQL confirma cambios por su cuenta.
pub fn commits(sql: &str) -> bool {
    statement_words(sql)
        .iter()
        .any(|words| words[0] == "COMMIT" || words[0] == "END")
}

/// `pg_dump` agrega líneas `\restrict` que son para `psql` y acá sobran. Otros
/// comandos de `psql` sí cambian lo que hace el archivo, así que se rechazan.
pub fn without_psql_commands(sql: &str) -> Result<String, String> {
    let masked = mask(sql);
    let mut out = String::with_capacity(sql.len());
    let mut position = 0;
    for line in sql.split_inclusive('\n') {
        if masked[position] == b'\\' {
            let command = line.split_whitespace().next().unwrap_or_default();
            if command != "\\restrict" && command != "\\unrestrict" {
                return Err(format!(
                    "El archivo usa el comando «{command}», que solo funciona en psql."
                ));
            }
            // La línea queda vacía para no correr la numeración de los errores.
            out.push('\n');
        } else {
            out.push_str(line);
        }
        position += line.len();
    }
    Ok(out)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct QueryAnalysis {
    /// Primera palabra de la primera sentencia: SELECT, UPDATE...
    pub query_type: String,
    /// Modifica datos o estructura.
    pub is_write: bool,
    /// Puede perder datos y conviene confirmarla.
    pub is_destructive: bool,
    pub warnings: Vec<String>,
}

pub fn analyze(sql: &str) -> QueryAnalysis {
    let mut analysis = QueryAnalysis {
        query_type: String::new(),
        is_write: false,
        is_destructive: false,
        warnings: Vec::new(),
    };
    for words in statement_words(sql) {
        if analysis.query_type.is_empty() {
            analysis.query_type = words[0].clone();
        }
        let has = |w: &str| words.iter().any(|x| x == w);
        let mut warn = |message: &str| {
            analysis.is_destructive = true;
            if !analysis.warnings.iter().any(|w| w == message) {
                analysis.warnings.push(message.to_string());
            }
        };

        // WITH y EXPLAIN ANALYZE pueden esconder una modificación adentro.
        let explains = words[0] == "EXPLAIN";
        let nested = words[0] == "WITH" || (explains && (has("ANALYZE") || has("ANALYSE")));
        let runs = |w: &str| words[0] == w || (nested && has(w));

        if runs("DELETE") && !has("WHERE") {
            warn("DELETE sin WHERE: borra todas las filas de la tabla.");
        }
        if runs("UPDATE") && !has("WHERE") {
            warn("UPDATE sin WHERE: modifica todas las filas de la tabla.");
        }
        match words[0].as_str() {
            "TRUNCATE" => warn("TRUNCATE vacía la tabla por completo."),
            "DROP" => warn("DROP elimina el objeto y todo lo que contiene."),
            "ALTER" if has("DROP") => {
                warn("ALTER ... DROP puede eliminar columnas o restricciones.")
            }
            _ => {}
        }

        let read_only = match words[0].as_str() {
            "SELECT" => !has("INTO"),
            "SHOW" | "VALUES" | "TABLE" | "SET" | "RESET" | "BEGIN" | "START" | "COMMIT"
            | "END" | "ROLLBACK" | "ABORT" | "SAVEPOINT" | "RELEASE" => true,
            "WITH" | "EXPLAIN" => {
                !nested || !(has("INSERT") || has("UPDATE") || has("DELETE") || has("MERGE"))
            }
            _ => false,
        };
        analysis.is_write |= !read_only;
    }
    analysis
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_identifiers_and_literals() {
        assert_eq!(quote_ident(r#"a"b"#), r#""a""b""#);
        assert_eq!(quote_literal("O'Brien"), "'O''Brien'");
        assert_eq!(quote_literal(r"c:\x"), r"E'c:\\x'");
        assert_eq!(json_literal(&serde_json::json!("NULL")), "'NULL'");
        assert_eq!(json_literal(&serde_json::Value::Null), "NULL");
        assert_eq!(json_literal(&serde_json::json!(5)), "'5'");
    }

    #[test]
    fn counts_statements_ignoring_semicolons_inside_text() {
        assert_eq!(statement_count("SELECT 1"), 1);
        assert_eq!(statement_count("SELECT 1;"), 1);
        assert_eq!(statement_count("-- nota; con punto y coma\nSELECT 1;"), 1);
        assert_eq!(statement_count("SELECT 'a;b', \"c;d\"; SELECT 2"), 2);
        assert_eq!(statement_count("/* a /* b; */ c; */ SELECT 1"), 1);
        assert_eq!(statement_count("DO $x$ BEGIN PERFORM 1; END; $x$;"), 1);
        assert_eq!(statement_count(r"SELECT E'it\'s; ok'"), 1);
        assert_eq!(statement_count("SELECT 'ñandú; ü'; SELECT 2"), 2);
        assert_eq!(statement_count(" ; ;\n-- nada\n"), 0);
        assert_eq!(statement_count("SELECT 'sin cerrar; "), 1);
        assert_eq!(statement_count(r"SELECT E'\"), 1);
    }

    #[test]
    fn detects_dangerous_statements() {
        assert!(analyze("DELETE FROM t").is_destructive);
        assert!(analyze("update t set a = 1").is_destructive);
        assert!(!analyze("DELETE FROM t WHERE id = 1").is_destructive);
        assert!(analyze("DELETE FROM t -- WHERE id = 1").is_destructive);
        assert!(analyze("UPDATE t SET a = 'WHERE'").is_destructive);
        assert!(analyze("SELECT 1; DROP TABLE t").is_destructive);
        assert!(analyze("TRUNCATE t").is_destructive);
        assert!(analyze("EXPLAIN ANALYZE DELETE FROM t").is_destructive);
        assert!(!analyze("EXPLAIN DELETE FROM t").is_destructive);
        assert!(!analyze("SELECT 'DROP TABLE t'").is_destructive);
        assert!(!analyze("SELECT delete FROM t").is_destructive);
        assert!(!analyze("DELETE FROM t WHERE\"id\" = 1").is_destructive);
    }

    #[test]
    fn tells_reads_from_writes() {
        assert!(!analyze("SELECT * FROM t").is_write);
        assert!(!analyze("WITH x AS (SELECT 1) SELECT * FROM x").is_write);
        assert!(!analyze("EXPLAIN UPDATE t SET a = 1").is_write);
        assert!(analyze("WITH x AS (DELETE FROM t WHERE a RETURNING *) SELECT 1").is_write);
        assert!(analyze("INSERT INTO t VALUES (1)").is_write);
        assert!(analyze("CREATE TABLE t (id int)").is_write);
        assert!(analyze("SELECT * INTO nueva FROM t").is_write);
    }

    #[test]
    fn tracks_explicit_transactions() {
        assert!(transaction_after("BEGIN", false));
        assert!(transaction_after("SELECT 1", true));
        assert!(!transaction_after(
            "BEGIN; UPDATE t SET a = 1; COMMIT;",
            false
        ));
        assert!(transaction_after("ROLLBACK TO SAVEPOINT a", true));
        assert!(!transaction_after("ROLLBACK", true));
    }

    #[test]
    fn removes_only_the_psql_commands_pg_dump_adds() {
        let dump = "\\restrict abc\nSELECT 'x\n\\restrict no tocar';\n\\unrestrict abc\n";
        assert_eq!(
            without_psql_commands(dump).unwrap(),
            "\nSELECT 'x\n\\restrict no tocar';\n\n"
        );
        assert!(without_psql_commands("\\connect otra\nSELECT 1;").is_err());
    }

    #[test]
    fn detects_copy_from_stdin() {
        assert!(has_copy_from_stdin(
            "COPY public.t (a) FROM stdin;\n1\n\\.\n"
        ));
        assert!(!has_copy_from_stdin(
            "INSERT INTO t VALUES ('COPY x FROM stdin')"
        ));
    }
}
