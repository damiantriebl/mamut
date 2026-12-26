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
                // Para Postgres también termina con un retorno de carro solo.
                let length = bytes[i..].iter().position(|b| matches!(b, b'\n' | b'\r'));
                (length.map_or(bytes.len(), |length| i + length), b' ')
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

/// Palabra en mayúsculas y cantidad de paréntesis que la encierran.
struct Word {
    text: String,
    depth: usize,
}

impl PartialEq<&str> for Word {
    fn eq(&self, text: &&str) -> bool {
        self.text == *text
    }
}

fn words(statement: &[u8]) -> Vec<Word> {
    let mut words = Vec::new();
    let mut depth = 0_usize;
    let mut start = 0;
    for end in 0..=statement.len() {
        let byte = statement.get(end).copied().unwrap_or(b' ');
        if is_ident_byte(byte) {
            continue;
        }
        if start < end {
            let text = String::from_utf8_lossy(&statement[start..end]).to_uppercase();
            words.push(Word { text, depth });
        }
        start = end + 1;
        match byte {
            b'(' => depth += 1,
            b')' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    words
}

/// Palabras de cada sentencia, sin textos ni comentarios.
fn statement_words(sql: &str) -> Vec<Vec<Word>> {
    let mut statements: Vec<Vec<Word>> = Vec::new();
    // El cuerpo `BEGIN ATOMIC ... END` de una función tiene sus propios `;`.
    let mut inside_body = false;
    for part in mask(sql).split(|b| *b == b';') {
        let words = words(part);
        let Some(first) = words.first() else { continue };
        if inside_body {
            inside_body = *first != "END";
            statements
                .last_mut()
                .expect("la que abrió el cuerpo")
                .extend(words);
            continue;
        }
        inside_body = *first == "CREATE"
            && words
                .windows(2)
                .position(|w| w[0] == "BEGIN" && w[1] == "ATOMIC")
                .is_some_and(|i| words.get(i + 2).is_none_or(|w| *w != "END"));
        statements.push(words);
    }
    statements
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
            let has = |text: &str| words.iter().any(|w| *w == text);
            // COMMIT AND CHAIN cierra una y abre otra en el momento.
            let chains = has("CHAIN") && !has("NO");
            match words[0].text.as_str() {
                "BEGIN" => true,
                "START" if has("TRANSACTION") => true,
                "COMMIT" | "END" | "ABORT" => open && chains,
                "ROLLBACK" => open && (has("TO") || chains),
                "PREPARE" if words.get(1).is_some_and(|w| *w == "TRANSACTION") => false,
                _ => open,
            }
        })
}

/// La transacción que ya estaba abierta termina con un pedido de confirmarla, y no
/// con un ROLLBACK. Lo que venga después es de otra transacción.
pub fn confirms_open_transaction(sql: &str) -> bool {
    statement_words(sql)
        .iter()
        .find_map(|words| match words[0].text.as_str() {
            "COMMIT" | "END" => Some(true),
            "PREPARE" if words.get(1).is_some_and(|w| *w == "TRANSACTION") => Some(true),
            "ROLLBACK" | "ABORT" => Some(false),
            _ => None,
        })
        .unwrap_or(false)
}

/// Después de ejecutar `sql`, la sesión tiene ajustes, un rol o tablas temporales
/// que se pierden al reconectar. No ve lo que cambie una función por dentro.
pub fn customized_after(sql: &str, already: bool) -> bool {
    statement_words(sql).iter().fold(already, |already, words| {
        let next_is = |i: usize, options: &[&str]| {
            words
                .get(i)
                .is_some_and(|w| options.contains(&w.text.as_str()))
        };
        const TEMPORARY: &[&str] = &["TEMP", "TEMPORARY"];
        let changes = match words[0].text.as_str() {
            "DISCARD" if next_is(1, &["ALL"]) => return false,
            // Estos valen solo para la transacción.
            "SET" => !next_is(1, &["LOCAL", "TRANSACTION", "CONSTRAINTS"]),
            "CREATE" => {
                let kind = words[1..]
                    .iter()
                    .position(|w| !["OR", "REPLACE", "LOCAL", "GLOBAL"].contains(&w.text.as_str()));
                kind.is_some_and(|i| next_is(i + 1, TEMPORARY))
                    || words.iter().any(|w| *w == "PG_TEMP")
            }
            "SELECT" | "WITH" => {
                let into_temporary =
                    (0..words.len()).any(|i| words[i] == "INTO" && next_is(i + 1, TEMPORARY));
                // El tercer argumento dice si vale solo para la transacción.
                let sets = words.iter().enumerate().any(|(i, word)| {
                    *word == "SET_CONFIG"
                        && !words[i + 1..]
                            .iter()
                            .take_while(|w| w.depth > word.depth)
                            .any(|w| *w == "TRUE")
                });
                into_temporary || sets
            }
            _ => false,
        };
        already || changes
    })
}

/// `COPY ... FROM stdin` necesita datos fuera del SQL y no se puede ejecutar así.
pub fn has_copy_from_stdin(sql: &str) -> bool {
    statement_words(sql).iter().any(|words| {
        words[0] == "COPY" && words.windows(2).any(|w| w[0] == "FROM" && w[1] == "STDIN")
    })
}

/// `COPY ... TO STDOUT` devuelve los datos por fuera del resultado de la consulta.
pub fn has_copy_to_stdout(sql: &str) -> bool {
    statement_words(sql).iter().any(|words| {
        words[0] == "COPY"
            && words
                .windows(2)
                .any(|w| w[0].depth == 0 && w[0] == "TO" && w[1] == "STDOUT")
    })
}

/// El SQL confirma cambios por su cuenta.
pub fn commits(sql: &str) -> bool {
    statement_words(sql)
        .iter()
        .any(|words| words[0] == "COMMIT" || words[0] == "END")
}

/// Un archivo que falla pudo dejar algo aplicado. Además de los COMMIT a la vista,
/// una sentencia que va sola puede confirmar por dentro; acompañada no puede.
pub fn may_apply_in_part(sql: &str) -> bool {
    let commits_inside = match &statement_words(sql)[..] {
        [only] => only[0] == "DO" || only[0] == "CALL" || only.iter().any(|w| *w == "CONCURRENTLY"),
        _ => false,
    };
    commits_inside || commits(sql)
}

/// Deja la sesión como recién abierta. PostgreSQL solo lo acepta sin nada más al lado.
pub fn discards_session(sql: &str) -> bool {
    matches!(&statement_words(sql)[..], [only]
        if only[0] == "DISCARD" && only.get(1).is_some_and(|w| *w == "ALL"))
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

/// Hay un UPDATE o DELETE sin su propio WHERE. El de una subconsulta no limita las
/// filas que se modifican.
fn affects_every_row(words: &[Word], verb: &str) -> bool {
    words.iter().enumerate().any(|(i, word)| {
        // FOR UPDATE, FOR NO KEY UPDATE y ON CONFLICT DO UPDATE no son sentencias. Lo
        // que está dentro de un paréntesis anterior, como `GROUP BY key)`, no cuenta.
        let is_clause = verb == "UPDATE"
            && i > 0
            && words[i - 1].depth == word.depth
            && ["FOR", "KEY", "DO"].iter().any(|w| words[i - 1] == *w);
        *word == verb
            && !is_clause
            && !words[i..]
                .iter()
                .take_while(|w| w.depth >= word.depth)
                .any(|w| w.depth == word.depth && *w == "WHERE")
    })
}

pub fn analyze(sql: &str) -> QueryAnalysis {
    let mut analysis = QueryAnalysis {
        query_type: String::new(),
        is_write: false,
        is_destructive: false,
        warnings: Vec::new(),
    };
    for words in statement_words(sql) {
        let first = words[0].text.as_str();
        if analysis.query_type.is_empty() {
            analysis.query_type = first.to_string();
        }
        let has = |text: &str| words.iter().any(|w| *w == text);
        let mut warn = |message: &str| {
            analysis.is_destructive = true;
            if !analysis.warnings.iter().any(|w| w == message) {
                analysis.warnings.push(message.to_string());
            }
        };

        // WITH, EXPLAIN ANALYZE y CREATE TABLE ... AS WITH pueden esconder una
        // modificación adentro.
        let explains = first == "EXPLAIN";
        let creates_from_with =
            first == "CREATE" && words.windows(2).any(|w| w[0] == "AS" && w[1] == "WITH");
        let nested = first == "WITH"
            || creates_from_with
            || (explains && (has("ANALYZE") || has("ANALYSE")));

        if (nested || first == "DELETE") && affects_every_row(&words, "DELETE") {
            warn("DELETE sin WHERE: borra todas las filas de la tabla.");
        }
        if (nested || first == "UPDATE") && affects_every_row(&words, "UPDATE") {
            warn("UPDATE sin WHERE: modifica todas las filas de la tabla.");
        }
        match first {
            "TRUNCATE" => warn("TRUNCATE vacía la tabla por completo."),
            "DROP" => warn("DROP elimina el objeto y todo lo que contiene."),
            "ALTER" if has("DROP") => {
                warn("ALTER ... DROP puede eliminar columnas o restricciones.")
            }
            _ => {}
        }

        let read_only = match first {
            "SELECT" => !has("INTO"),
            "COMMIT" | "ROLLBACK" if has("PREPARED") => false,
            "SHOW" | "VALUES" | "TABLE" | "SET" | "RESET" | "BEGIN" | "START" | "COMMIT"
            | "END" | "ROLLBACK" | "ABORT" | "SAVEPOINT" | "RELEASE" => true,
            "WITH" | "EXPLAIN" => {
                const WRITES: &[&str] = &[
                    "INSERT", "UPDATE", "DELETE", "MERGE", "INTO", "CREATE", "EXECUTE",
                ];
                !nested || !WRITES.iter().any(|w| has(w))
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
        assert!(analyze("SELECT 1 -- nota\r; DROP TABLE t").is_destructive);
    }

    #[test]
    fn a_where_inside_a_subquery_does_not_count() {
        for all_rows in [
            "UPDATE t SET a = (SELECT b FROM u WHERE u.id = 1)",
            "DELETE FROM t USING (SELECT id FROM u WHERE id > 5) x",
            "WITH x AS (SELECT 1 WHERE true) DELETE FROM t",
            "WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x WHERE id = 1",
        ] {
            assert!(analyze(all_rows).is_destructive, "{all_rows}");
        }
        for some_rows in [
            "UPDATE t SET a = (SELECT max(b) FROM u) WHERE id = 1",
            "DELETE FROM t WHERE id IN (SELECT id FROM u)",
            "WITH x AS (UPDATE t SET a = 1 WHERE id = 1 RETURNING *) SELECT * FROM x",
            "WITH x AS (SELECT 1) UPDATE t SET a = 1 FROM x WHERE t.id = 1",
            "WITH x AS (SELECT 1) SELECT * FROM t WHERE id = 1 FOR UPDATE",
            "WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x ON CONFLICT (id) DO UPDATE SET a = 1",
        ] {
            assert!(!analyze(some_rows).is_destructive, "{some_rows}");
        }
    }

    #[test]
    fn finds_the_statements_that_hide_a_total_delete() {
        for all_rows in [
            "WITH d AS (SELECT key FROM t GROUP BY key) DELETE FROM t",
            "WITH d AS (SELECT id FROM t ORDER BY key) UPDATE t SET a = 1",
            "CREATE TABLE copia AS WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d",
        ] {
            assert!(analyze(all_rows).is_destructive, "{all_rows}");
        }
        for harmless in [
            "CREATE TABLE t (id int REFERENCES u ON DELETE CASCADE ON UPDATE CASCADE)",
            "CREATE TRIGGER x BEFORE DELETE ON t FOR EACH ROW EXECUTE FUNCTION f()",
            "CREATE TABLE copia AS WITH d AS (SELECT 1) SELECT * FROM d",
            "WITH x AS (SELECT 1) SELECT * FROM t FOR NO KEY UPDATE",
        ] {
            assert!(!analyze(harmless).is_destructive, "{harmless}");
        }
    }

    #[test]
    fn knows_what_a_failed_import_may_have_left_applied() {
        for partial in [
            "SELECT 1; COMMIT",
            "DO $$ BEGIN COMMIT; END $$",
            "CALL cargar()",
            "CREATE INDEX CONCURRENTLY i ON t (a);",
        ] {
            assert!(may_apply_in_part(partial), "{partial}");
        }
        // Junto con otras sentencias, PostgreSQL no las deja confirmar por dentro.
        for whole in ["INSERT INTO t VALUES (1)", "SELECT 1; DO $$ BEGIN END $$"] {
            assert!(!may_apply_in_part(whole), "{whole}");
        }
    }

    #[test]
    fn the_body_of_a_sql_function_belongs_to_its_statement() {
        let function = "CREATE FUNCTION f(a int) RETURNS int BEGIN ATOMIC
            DELETE FROM t; SELECT CASE WHEN a > 1 THEN 1 END; END; SELECT 2";
        assert_eq!(statement_count(function), 2);
        assert!(transaction_after(function, true), "su END no cierra nada");
        assert!(!commits(function));
        assert!(!analyze(function).is_destructive);
        let empty = "CREATE PROCEDURE f() BEGIN ATOMIC END; SELECT 2; COMMIT";
        assert_eq!(statement_count(empty), 3);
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
        assert!(analyze("WITH x AS (SELECT 1) SELECT * INTO nueva FROM x").is_write);
        assert!(analyze("EXPLAIN ANALYZE CREATE TABLE nueva AS SELECT 1").is_write);
        assert!(analyze("COMMIT PREPARED 'x'").is_write);
        assert!(analyze("ROLLBACK PREPARED 'x'").is_write);
        assert!(!analyze("COMMIT").is_write);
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
        assert!(transaction_after("COMMIT AND CHAIN", true));
        assert!(transaction_after("ROLLBACK AND CHAIN", true));
        assert!(!transaction_after("COMMIT AND NO CHAIN", true));
        assert!(!transaction_after("PREPARE TRANSACTION 'x'", true));
    }

    #[test]
    fn tells_what_happens_to_the_open_transaction() {
        for confirms in [
            "COMMIT",
            "end",
            "SELECT 1; COMMIT",
            "COMMIT; ROLLBACK",
            "PREPARE TRANSACTION 'x'",
        ] {
            assert!(confirms_open_transaction(confirms), "{confirms}");
        }
        for does_not in [
            "ROLLBACK",
            "ROLLBACK; BEGIN; COMMIT",
            "ROLLBACK TO a; COMMIT",
            "ABORT; COMMIT",
            "SELECT 'COMMIT'",
            "PREPARE consulta AS SELECT 1",
        ] {
            assert!(!confirms_open_transaction(does_not), "{does_not}");
        }
    }

    #[test]
    fn knows_what_a_reconnection_would_lose() {
        for changes in [
            "SET search_path TO otro",
            "set role ana",
            "SET SESSION AUTHORIZATION ana",
            "SET app.tenant = '5'",
            "SELECT set_config('search_path', 'otro', false)",
            "SELECT set_config('a.b', '1', false) WHERE true",
            "CREATE TEMP TABLE t (id int)",
            "CREATE LOCAL TEMPORARY TABLE t (id int)",
            "CREATE OR REPLACE TEMP VIEW v AS SELECT 1",
            "CREATE TABLE pg_temp.t (id int)",
            "SELECT * INTO TEMP t FROM u",
            "SELECT 1; SET search_path TO otro; SELECT 2",
        ] {
            assert!(customized_after(changes, false), "{changes}");
        }
        for does_not in [
            "SELECT * FROM t",
            "UPDATE t SET a = 1",
            "SET LOCAL search_path TO otro",
            "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE",
            "SET CONSTRAINTS ALL DEFERRED",
            "SELECT set_config('a.b', '1', true)",
            "CREATE TABLE temp (id int)",
            "CREATE INDEX i ON temp (id)",
            "INSERT INTO temp VALUES (1)",
            "SELECT 'SET search_path'",
        ] {
            assert!(!customized_after(does_not, false), "{does_not}");
            assert!(customized_after(does_not, true), "{does_not}");
        }
        assert!(!customized_after("DISCARD ALL", true));
        assert!(customized_after("DISCARD PLANS", true));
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
