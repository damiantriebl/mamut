//! Conexiones guardadas. La contraseña nunca forma parte de estos datos: vive en
//! el administrador de credenciales del sistema (ver `credential_vault`).

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tokio_postgres::config::{ChannelBinding, Host, SslMode as PgSslMode};
use tokio_postgres::Config;

const APPLICATION_NAME: &str = "PostgressAdmin";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

/// Parámetros de URL que entiende el driver. Los demás (`schema`, `pgbouncer`,
/// `sslrootcert`...) son de otras herramientas y se ignoran.
const KNOWN_PARAMS: &[&str] = &["sslmode", "options", "channel_binding"];

#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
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
        let config: Config = normalize_url(text).parse().map_err(|_| {
            "La cadena de conexión no es válida. Si la clave tiene caracteres como @, / o #, cargá la conexión por campos."
                .to_string()
        })?;

        let host = match config.get_hosts() {
            [Host::Tcp(host)] if !host.is_empty() => host.clone(),
            [] => return Err("Falta el host en la cadena de conexión.".to_string()),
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
        if self.port == 0 {
            return Err("El puerto no es válido.".to_string());
        }
        Ok(())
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
