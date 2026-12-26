//! Conexiones guardadas y conexión activa.

use crate::connection_profile::{ConnectionConfig, ConnectionProfile, Environment, ProfileDetails};
use crate::connection_profile_store::ConnectionProfileStore;
use crate::credential_vault::CredentialVault;
use crate::session::Session;
use crate::simple_db::{query_text, SimpleDatabase};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Instant;

/// Datos de conexión que llegan del formulario: una URL o los campos sueltos.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionInput {
    #[serde(default)]
    pub connection_string: Option<String>,
    #[serde(default)]
    pub config: Option<ConnectionConfig>,
    #[serde(default)]
    pub password: Option<String>,
}

impl ConnectionInput {
    fn resolve(&self) -> Result<(ConnectionConfig, Option<String>), String> {
        let typed = self.password.clone().filter(|p| !p.is_empty());
        if let Some(url) = self
            .connection_string
            .as_deref()
            .filter(|s| !s.trim().is_empty())
        {
            let (config, from_url) = ConnectionConfig::parse(url)?;
            return Ok((config, typed.or(from_url)));
        }
        let config = self
            .config
            .clone()
            .ok_or("Faltan los datos de la conexión.")?;
        config.validate()?;
        Ok((config, typed))
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionStatus {
    pub connected: bool,
    pub profile_id: Option<String>,
    pub profile_name: Option<String>,
    pub environment: Option<Environment>,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub database: Option<String>,
    pub username: Option<String>,
    pub in_transaction: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionTest {
    pub server_version: String,
    pub latency_ms: u64,
}

struct Active {
    config: ConnectionConfig,
    /// La conexión guardada que se usó, tal como estaba al conectar.
    profile: Option<ConnectionProfile>,
}

pub struct Connections {
    pub db: SimpleDatabase,
    store: ConnectionProfileStore,
    vault: CredentialVault,
    /// Se toma también para cambiar `db`: si hablaran de conexiones distintas, la
    /// pantalla mostraría "desarrollo" escribiendo en producción.
    active: Mutex<Option<Active>>,
    /// Número del último pedido de conectar o desconectar.
    requests: AtomicU64,
}

impl Connections {
    pub fn open(profiles_path: &Path, vault_service: &str) -> Result<Self, String> {
        Ok(Self {
            db: SimpleDatabase::default(),
            store: ConnectionProfileStore::open(profiles_path)?,
            vault: CredentialVault::new(vault_service),
            active: Mutex::new(None),
            requests: AtomicU64::new(0),
        })
    }

    pub fn list(&self) -> Vec<ConnectionProfile> {
        self.store.list()
    }

    /// Rechaza usar la contraseña guardada con datos que la mandarían a otro
    /// servidor o por un canal menos seguro. Si no hay contraseña guardada no hay
    /// nada que proteger.
    fn check_password_reuse(
        &self,
        saved: &ConnectionProfile,
        config: &ConnectionConfig,
    ) -> Result<(), String> {
        if config.can_reuse_password_of(&saved.config) || self.vault.get(&saved.id)?.is_none() {
            return Ok(());
        }
        Err("Cambiaste el host, el puerto, el usuario o la seguridad de la conexión. Escribí la contraseña de nuevo: la guardada solo se usa con los datos anteriores.".to_string())
    }

    /// Crea una conexión, o edita la que tenga ese `id`. Al editar, una
    /// contraseña vacía conserva la que ya estaba guardada.
    pub fn save(
        &self,
        id: Option<&str>,
        details: ProfileDetails,
        input: &ConnectionInput,
    ) -> Result<ConnectionProfile, String> {
        let (config, password) = input.resolve()?;
        let previous = id.map(|id| self.store.get(id)).transpose()?;
        if let (Some(previous), None) = (&previous, &password) {
            self.check_password_reuse(previous, &config)?;
        }
        let profile = match previous.clone() {
            Some(mut profile) => {
                profile.config = config;
                profile.apply(details);
                profile
            }
            None => ConnectionProfile::new(details, config),
        };
        let saved = self.store.save(profile)?;
        if let Some(password) = password {
            if let Err(error) = self.vault.store(&saved.id, &password) {
                // Sin su contraseña la conexión no sirve: se vuelve a como estaba.
                match previous {
                    Some(previous) => self.store.save(previous).map(|_| ())?,
                    None => self.store.delete(&saved.id)?,
                }
                return Err(error);
            }
        }
        Ok(saved)
    }

    pub fn delete(&self, id: &str) -> Result<(), String> {
        self.vault.delete(id)?;
        self.store.delete(id)
    }

    /// Prueba los datos sin cambiar la conexión activa. Con `id` puede usar la
    /// contraseña guardada si en el formulario no se escribió otra.
    pub async fn test(
        &self,
        id: Option<&str>,
        input: &ConnectionInput,
    ) -> Result<ConnectionTest, String> {
        let (config, mut password) = input.resolve()?;
        if let (None, Some(id)) = (&password, id) {
            self.check_password_reuse(&self.store.get(id)?, &config)?;
            password = self.vault.get(id)?;
        }
        let start = Instant::now();
        let client = Session::open(&config.to_driver_config(password.as_deref())).await?;
        let version = query_text(&client, "SHOW server_version").await?;
        Ok(ConnectionTest {
            server_version: version.rows[0][0].clone().unwrap_or_default(),
            latency_ms: start.elapsed().as_millis() as u64,
        })
    }

    pub async fn connect(&self, input: &ConnectionInput) -> Result<ConnectionStatus, String> {
        let (config, password) = input.resolve()?;
        self.activate(config, password, None).await
    }

    pub async fn connect_saved(&self, id: &str) -> Result<ConnectionStatus, String> {
        let profile = self.store.get(id)?;
        let password = self.vault.get(id)?;
        self.activate(profile.config.clone(), password, Some(profile))
            .await
    }

    async fn activate(
        &self,
        config: ConnectionConfig,
        password: Option<String>,
        profile: Option<ConnectionProfile>,
    ) -> Result<ConnectionStatus, String> {
        let request = self.requests.fetch_add(1, Ordering::SeqCst) + 1;
        let driver = config.to_driver_config(password.as_deref());
        let session = Session::open(&driver).await?;
        let profile_id = profile.as_ref().map(|p| p.id.clone());
        {
            let mut active = self.active.lock().unwrap();
            // Una conexión lenta no puede reemplazar a la que se pidió después.
            if self.requests.load(Ordering::SeqCst) != request {
                return Err(
                    "Esta conexión se descartó porque mientras tanto pediste otra.".to_string(),
                );
            }
            self.db.set_connection(session, driver);
            *active = Some(Active { config, profile });
        }
        if let Some(id) = profile_id {
            // Ya hay conexión: no poder anotar la fecha de uso no es motivo para fallar.
            if let Err(e) = self.store.mark_used(&id) {
                log::warn!("{e}");
            }
        }
        Ok(self.status())
    }

    /// Al abrir la aplicación: la última usada entre las que se conectan solas.
    pub async fn auto_connect(&self) -> Result<Option<ConnectionStatus>, String> {
        let last_used = self
            .store
            .list()
            .into_iter()
            .filter(|p| p.auto_connect)
            .max_by_key(|p| p.last_used);
        match last_used {
            Some(profile) => self
                .connect_saved(&profile.id)
                .await
                .map(Some)
                .map_err(|e| format!("No se pudo conectar a «{}».\n{e}", profile.name)),
            None => Ok(None),
        }
    }

    pub fn disconnect(&self) {
        let mut active = self.active.lock().unwrap();
        self.requests.fetch_add(1, Ordering::SeqCst);
        self.db.disconnect();
        *active = None;
    }

    pub fn status(&self) -> ConnectionStatus {
        let active = self.active.lock().unwrap();
        let Some(active) = active.as_ref() else {
            return ConnectionStatus::default();
        };
        let used = active.profile.as_ref();
        let current = used.and_then(|p| self.store.get(&p.id).ok());
        // Si la conexión guardada se borró o ahora apunta a otra base, la que está
        // abierta sigue siendo la de antes, y su entorno también.
        let describes_it = current
            .as_ref()
            .filter(|p| p.config.same_database(&active.config));
        ConnectionStatus {
            connected: true,
            environment: describes_it.or(used).map(|p| p.environment.clone()),
            profile_id: current.as_ref().map(|p| p.id.clone()),
            profile_name: current.as_ref().map(|p| p.name.clone()),
            host: Some(active.config.host.clone()),
            port: Some(active.config.port),
            database: Some(active.config.database.clone()),
            username: Some(active.config.username.clone()),
            in_transaction: self.db.in_transaction(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::net::TcpListener;

    /// Conexiones con un administrador de credenciales propio, que se vacía al terminar.
    struct Fixture {
        app: Connections,
        dir: tempfile::TempDir,
    }

    impl Fixture {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let vault = format!("postgressadmin_test_{}", uuid::Uuid::new_v4());
            let app = Connections::open(&dir.path().join("conexiones.json"), &vault).unwrap();
            Self { app, dir }
        }

        fn save(&self, name: &str, id: Option<&str>, url: &str) -> Result<String, String> {
            let details = serde_json::from_value(json!({ "name": name })).unwrap();
            self.app.save(id, details, &by_url(url)).map(|p| p.id)
        }

        fn file(&self) -> String {
            std::fs::read_to_string(self.dir.path().join("conexiones.json")).unwrap()
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            for profile in self.app.list() {
                let _ = self.app.vault.delete(&profile.id);
            }
        }
    }

    fn by_url(url: &str) -> ConnectionInput {
        ConnectionInput {
            connection_string: Some(url.to_string()),
            ..Default::default()
        }
    }

    /// Servidor que solo registra si alguien se conectó.
    struct Trap(TcpListener);

    impl Trap {
        fn new() -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            Self(listener)
        }

        fn port(&self) -> u16 {
            self.0.local_addr().unwrap().port()
        }

        fn was_reached(&self) -> bool {
            self.0.accept().is_ok()
        }
    }

    const ASKS_FOR_PASSWORD: &str = "Escribí la contraseña de nuevo";

    #[tokio::test]
    async fn the_saved_password_never_reaches_another_server() {
        let f = Fixture::new();
        let trap = Trap::new();
        let port = trap.port();
        let saved =
            "postgres://ana:s3creto@localhost:1/tienda?sslmode=require&channel_binding=require";
        let id = f.save("Tienda", None, saved).unwrap();
        let before = f.file();

        for changed in [
            format!(
                "postgres://ana@127.0.0.1:{port}/tienda?sslmode=require&channel_binding=require"
            ),
            format!(
                "postgres://ana@localhost:{port}/tienda?sslmode=require&channel_binding=require"
            ),
            "postgres://eva@localhost:1/tienda?sslmode=require&channel_binding=require".to_string(),
            "postgres://ana@localhost:1/tienda?sslmode=prefer&channel_binding=require".to_string(),
            "postgres://ana@localhost:1/tienda?sslmode=disable&channel_binding=require".to_string(),
            "postgres://ana@localhost:1/tienda?sslmode=require".to_string(),
        ] {
            let error = f.app.test(Some(&id), &by_url(&changed)).await.unwrap_err();
            assert!(error.contains(ASKS_FOR_PASSWORD), "{changed}: {error}");
            let error = f.save("Tienda", Some(&id), &changed).unwrap_err();
            assert!(error.contains(ASKS_FOR_PASSWORD), "{changed}: {error}");
        }
        assert!(!trap.was_reached(), "no se abrió ninguna conexión");
        assert_eq!(f.file(), before, "no se guardó nada");
        assert_eq!(f.app.vault.get(&id).unwrap().as_deref(), Some("s3creto"));
    }

    #[test]
    fn the_saved_password_is_kept_for_the_same_server() {
        let f = Fixture::new();
        let id = f
            .save(
                "Tienda",
                None,
                "postgres://ana:s3creto@Db.Ejemplo.com/tienda",
            )
            .unwrap();
        // Otra base, el host en minúsculas y un SSL más fuerte.
        let edited = "postgres://ana@db.ejemplo.com/otra?sslmode=require&channel_binding=require";
        f.save("Tienda", Some(&id), edited).unwrap();
        assert_eq!(f.app.vault.get(&id).unwrap().as_deref(), Some("s3creto"));
        assert_eq!(f.app.list()[0].config.database, "otra");
    }

    #[test]
    fn typing_a_password_allows_changing_the_server() {
        let f = Fixture::new();
        let id = f
            .save("Tienda", None, "postgres://ana:s3creto@viejo/tienda")
            .unwrap();
        f.save("Tienda", Some(&id), "postgres://ana:nueva@nuevo/tienda")
            .unwrap();
        assert_eq!(f.app.vault.get(&id).unwrap().as_deref(), Some("nueva"));
        assert_eq!(f.app.list()[0].config.host, "nuevo");
    }

    #[tokio::test]
    async fn without_a_saved_password_the_server_can_change_freely() {
        let f = Fixture::new();
        let trap = Trap::new();
        let id = f
            .save("Local", None, "postgres://ana@viejo/tienda")
            .unwrap();
        let changed = format!("postgres://ana@127.0.0.1:{}/tienda", trap.port());

        let error = tokio::time::timeout(
            std::time::Duration::from_millis(300),
            f.app.test(Some(&id), &by_url(&changed)),
        )
        .await;
        assert!(error.is_err(), "queda esperando al servidor: {error:?}");
        assert!(trap.was_reached());

        f.save("Local", Some(&id), &changed).unwrap();
        assert_eq!(f.app.list()[0].config.host, "127.0.0.1");
    }
}
