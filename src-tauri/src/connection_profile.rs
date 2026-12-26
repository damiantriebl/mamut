//! Conexiones guardadas. La contraseña nunca forma parte de estos datos: vive en
//! el administrador de credenciales del sistema (ver `credential_vault`).

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::net::IpAddr;
use std::time::Duration;
use tokio_postgres::config::{ChannelBinding, Host, SslMode as PgSslMode};
use tokio_postgres::Config;

const APPLICATION_NAME: &str = "PostgressAdmin";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// El valor habitual es de dos horas: si un router corta la conexión durante una
/// consulta larga, la pantalla esperaría todo ese tiempo.
const KEEPALIVE: Duration = Duration::from_secs(60);

const INVALID_HOST: &str = "El host no es válido. Escribí solo el nombre o la IP del servidor, sin usuario, puerto ni barras.";

/// Parámetros de URL que entiende el driver. Los demás (`schema`, `pgbouncer`,
/// `sslrootcert`...) son de otras herramientas y se ignoran.
const KNOWN_PARAMS: &[&str] = &["sslmode", "options", "channel_binding"];

/// De menos a más seguro: el orden se usa para comparar.
#[derive(Debug, Clone, Copy, PartialEq, PartialOrd, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SslMode {
    Disable,
    #[default]
    Prefer,
    Require,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Environment {
    #[default]
    Development,
    Testing,
    Staging,
    Production,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionConfig {
    pub host: String,
    pub port: u16,
    pub database: String,
    pub username: String,
    #[serde(default)]
    pub ssl_mode: SslMode,
    /// Opciones de arranque del servidor, por ejemplo `endpoint=...` en Neon.
    #[serde(default)]
    pub options: Option<String>,
    #[serde(default)]
    pub require_channel_binding: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionProfile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub folder: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub config: ConnectionConfig,
    #[serde(default)]
    pub environment: Environment,
    #[serde(default)]
    pub is_favorite: bool,
    #[serde(default)]
    pub auto_connect: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    #[serde(default)]
    pub last_used: Option<DateTime<Utc>>,
    #[serde(default)]
    pub use_count: u64,
}

/// Lo que se puede editar de una conexión guardada.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileDetails {
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub folder: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub environment: Environment,
    #[serde(default)]
    pub is_favorite: bool,
    #[serde(default)]
    pub auto_connect: bool,
}

impl ConnectionConfig {
    /// Interpreta una cadena de conexión y separa la contraseña del resto.
    pub fn parse(connection_string: &str) -> Result<(Self, Option<String>), String> {
        let text = connection_string.trim();
        if text.is_empty() {
            return Err("Ingresá una cadena de conexión.".to_string());
        }
        if !text.starts_with("postgres://") && !text.starts_with("postgresql://") {
            return Err(
                "La cadena tiene que empezar con postgresql:// (por ejemplo postgresql://usuario:clave@host/base)."
                    .to_string(),
            );
        }
        // Sin codificar, estos caracteres cortan la clave antes de tiempo y el resto
        // terminaría guardado a la vista como host o como base de datos.
        let encoding_error = |character: &str, code: &str| {
            Err(format!("Hay un {character} sin codificar. Si es parte de la contraseña o del usuario, escribilo como {code}, o cargá la conexión por campos."))
        };
        if text.matches('@').count() > 1 {
            return encoding_error("@", "%40");
        }
        if text
            .find('?')
            .zip(text.find('@'))
            .is_some_and(|(q, at)| q < at)
        {
            return encoding_error("?", "%3F");
        }
        let config: Config = normalize_url(text).parse().map_err(|_| {
            "La cadena de conexión no es válida. Revisala o cargá la conexión por campos."
                .to_string()
        })?;

        let host = match config.get_hosts() {
            [Host::Tcp(host)] if !host.is_empty() => host.clone(),
            [] => return Err("Falta el host en la cadena de conexión.".to_string()),
            [_] => return Err(INVALID_HOST.to_string()),
            _ => return Err("La cadena tiene que indicar un solo host.".to_string()),
        };
        let username = config
            .get_user()
            .filter(|u| !u.is_empty())
            .ok_or("Falta el usuario en la cadena de conexión.")?
            .to_string();
        let password = config
            .get_password()
            .map(|p| String::from_utf8_lossy(p).into_owned())
            .filter(|p| !p.is_empty());

        let parsed = Self {
            host,
            port: config.get_ports().first().copied().unwrap_or(5432),
            database: config
                .get_dbname()
                .filter(|d| !d.is_empty())
                .unwrap_or(&username)
                .to_string(),
            username,
            ssl_mode: match config.get_ssl_mode() {
                PgSslMode::Disable => SslMode::Disable,
                PgSslMode::Require => SslMode::Require,
                _ => SslMode::Prefer,
            },
            options: config.get_options().map(str::to_string),
            require_channel_binding: config.get_channel_binding() == ChannelBinding::Require,
        };
        parsed.validate()?;
        Ok((parsed, password))
    }

    pub fn validate(&self) -> Result<(), String> {
        for (value, label) in [
            (&self.host, "el host"),
            (&self.database, "la base de datos"),
            (&self.username, "el usuario"),
        ] {
            if value.trim().is_empty() {
                return Err(format!("Falta {label}."));
            }
        }
        let host = self.host.trim();
        let is_name = host
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '.' | '-' | '_'));
        if !is_name && host.parse::<IpAddr>().is_err() {
            return Err(INVALID_HOST.to_string());
        }
        if self.port == 0 {
            return Err("El puerto no es válido.".to_string());
        }
        Ok(())
    }

    fn same_server(&self, other: &Self) -> bool {
        self.host.trim().to_lowercase() == other.host.trim().to_lowercase()
            && self.port == other.port
    }

    pub fn same_database(&self, other: &Self) -> bool {
        self.same_server(other) && self.database.trim() == other.database.trim()
    }

    /// La contraseña guardada para `saved` también se puede usar con estos datos:
    /// va al mismo servidor, para el mismo usuario y por un canal igual de seguro.
    pub fn can_reuse_password_of(&self, saved: &Self) -> bool {
        self.same_server(saved)
            && self.username.trim() == saved.username.trim()
            && self.ssl_mode >= saved.ssl_mode
            && self.require_channel_binding >= saved.require_channel_binding
    }

    /// Arma la configuración del driver campo por campo. No pasa por una URL, así
    /// que la contraseña puede tener cualquier carácter.
    pub fn to_driver_config(&self, password: Option<&str>) -> Config {
        let mut config = Config::new();
        config
            .host(self.host.trim())
            .port(self.port)
            .dbname(self.database.trim())
            .user(self.username.trim())
            .application_name(APPLICATION_NAME)
            .connect_timeout(CONNECT_TIMEOUT)
            .keepalives_idle(KEEPALIVE)
            .ssl_mode(match self.ssl_mode {
                SslMode::Disable => PgSslMode::Disable,
                SslMode::Prefer => PgSslMode::Prefer,
                SslMode::Require => PgSslMode::Require,
            });
        if let Some(password) = password {
            config.password(password);
        }
        if let Some(options) = &self.options {
            config.options(options.as_str());
        }
        if self.require_channel_binding {
            config.channel_binding(ChannelBinding::Require);
        }
        config
    }
}

/// Deja solo los parámetros conocidos y traduce los `sslmode` que el driver no
/// acepta. `verify-ca` y `verify-full` pasan a `require` sin perder seguridad: el
/// conector TLS siempre valida el certificado y el nombre del host.
fn normalize_url(url: &str) -> String {
    let Some((base, query)) = url.split_once('?') else {
        return url.to_string();
    };
    let params: Vec<String> = query
        .split('&')
        .filter_map(|pair| {
            let (key, value) = pair.split_once('=')?;
            if !KNOWN_PARAMS.contains(&key) {
                return None;
            }
            let value = match (key, value) {
                ("sslmode", "verify-ca" | "verify-full") => "require",
                ("sslmode", "allow") => "prefer",
                _ => value,
            };
            Some(format!("{key}={value}"))
        })
        .collect();
    if params.is_empty() {
        base.to_string()
    } else {
        format!("{base}?{}", params.join("&"))
    }
}

impl ConnectionProfile {
    pub fn new(details: ProfileDetails, config: ConnectionConfig) -> Self {
        let now = Utc::now();
        let mut profile = Self {
            id: uuid::Uuid::new_v4().to_string(),
            name: String::new(),
            description: None,
            folder: None,
            tags: Vec::new(),
            config,
            environment: Environment::default(),
            is_favorite: false,
            auto_connect: false,
            created_at: now,
            updated_at: now,
            last_used: None,
            use_count: 0,
        };
        profile.apply(details);
        profile
    }

    pub fn apply(&mut self, details: ProfileDetails) {
        let clean =
            |text: Option<String>| text.map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
        self.name = details.name.trim().to_string();
        self.description = clean(details.description);
        self.folder = clean(details.folder);
        self.tags = details
            .tags
            .into_iter()
            .filter_map(|t| clean(Some(t)))
            .collect();
        self.environment = details.environment;
        self.is_favorite = details.is_favorite;
        self.auto_connect = details.auto_connect;
        self.updated_at = Utc::now();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_neon_url() {
        let (config, password) = ConnectionConfig::parse(
            "postgresql://ana:s3cr%40to@ep-x-123.us-east-2.aws.neon.tech/tienda?sslmode=require&channel_binding=require",
        )
        .unwrap();
        assert_eq!(config.host, "ep-x-123.us-east-2.aws.neon.tech");
        assert_eq!(config.port, 5432);
        assert_eq!(config.database, "tienda");
        assert_eq!(config.username, "ana");
        assert_eq!(config.ssl_mode, SslMode::Require);
        assert!(config.require_channel_binding);
        assert_eq!(password.as_deref(), Some("s3cr@to"));
    }

    #[test]
    fn accepts_ssl_modes_and_params_the_driver_rejects() {
        let parse = |s: &str| ConnectionConfig::parse(s).unwrap().0.ssl_mode;
        assert_eq!(
            parse("postgres://u:p@h/d?sslmode=verify-full"),
            SslMode::Require
        );
        assert_eq!(parse("postgres://u:p@h/d?sslmode=allow"), SslMode::Prefer);
        assert_eq!(
            parse("postgres://u:p@h/d?schema=public&pgbouncer=true&sslmode=disable"),
            SslMode::Disable
        );
    }

    #[test]
    fn rejects_invalid_strings_without_leaking_the_password() {
        for bad in [
            "",
            "mysql://u:p@h/d",
            "postgres://",
            "postgres://u:hunter2@h:99999999/d",
        ] {
            let error = ConnectionConfig::parse(bad).unwrap_err();
            assert!(!error.contains("hunter2"));
        }
    }

    #[test]
    fn rejects_urls_whose_password_would_end_up_somewhere_else() {
        // Con un @ sin codificar, el resto de la clave se leía como host o como base.
        for bad in [
            "postgresql://ana:hun@ter2@host/db",
            "postgresql://ana:hun@ter2/x@host/db",
            "postgresql://ana:hun@ter2?x@host/db",
            "postgresql://ana:hun@ter2#x@host/db?sslmode=require",
            "postgresql://ana@servidor:ter2@host/db",
        ] {
            let error = ConnectionConfig::parse(bad).unwrap_err();
            assert!(error.contains("%40"), "{bad}: {error}");
            assert!(
                !error.contains("ter2") && !error.contains("host/db"),
                "{error}"
            );
        }
        for bad in [
            "postgresql://ana:ter2?x@host/db",
            "postgresql://ana:5432?ter2@host/db?sslmode=require",
        ] {
            let error = ConnectionConfig::parse(bad).unwrap_err();
            assert!(error.contains("%3F"), "{bad}: {error}");
            assert!(
                !error.contains("ter2") && !error.contains("host/db"),
                "{error}"
            );
        }
        for bad in [
            "postgresql://ana:ter2@ho st/db",
            "postgresql://ana:ter2@ho%40st/db",
            "postgresql://ana:ter2@%2Ftmp/db",
        ] {
            let error = ConnectionConfig::parse(bad).unwrap_err();
            assert!(
                error.contains("host") && !error.contains("ter2"),
                "{bad}: {error}"
            );
        }
    }

    #[test]
    fn reads_the_password_when_the_url_is_not_ambiguous() {
        for (url, expected) in [
            ("postgres://ana:a/b#c:d@host/db", "a/b#c:d"),
            ("postgres://ana:a%40b%3Fc%2F@host/db", "a@b?c/"),
            ("postgres://ana:100%@host/db?sslmode=require", "100%"),
        ] {
            let (config, password) = ConnectionConfig::parse(url).unwrap();
            assert_eq!(password.as_deref(), Some(expected));
            assert_eq!(
                (config.host.as_str(), config.database.as_str()),
                ("host", "db")
            );
        }
    }

    #[test]
    fn the_host_is_only_a_name_or_an_address() {
        let (valid, _) = ConnectionConfig::parse("postgres://u@h/d").unwrap();
        let with_host = |host: &str| {
            ConnectionConfig {
                host: host.to_string(),
                ..valid.clone()
            }
            .validate()
        };
        for good in [
            "localhost",
            " db.ejemplo.com ",
            "mi_servidor",
            "ñandú.local",
            "10.0.0.1",
            "::1",
        ] {
            assert_eq!(with_host(good), Ok(()), "{good}");
        }
        for bad in [
            "ss@host",
            "host/db",
            "ho st",
            "host:5432",
            "/tmp",
            "a,b",
            "h?x",
            "h#x",
            "\\\\pc",
        ] {
            let error = with_host(bad).unwrap_err();
            assert!(!error.contains(bad), "{error}");
        }
    }

    #[test]
    fn database_defaults_to_the_username() {
        let (config, password) = ConnectionConfig::parse("postgres://ana@localhost").unwrap();
        assert_eq!(config.database, "ana");
        assert_eq!(password, None);
    }

    #[test]
    fn keeps_special_characters_in_the_password() {
        let (config, _) = ConnectionConfig::parse("postgres://u@h/d").unwrap();
        let driver = config.to_driver_config(Some("p@ss/w:rd#1"));
        assert_eq!(driver.get_password(), Some("p@ss/w:rd#1".as_bytes()));
    }
}
