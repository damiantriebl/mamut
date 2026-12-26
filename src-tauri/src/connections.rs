//! Conexiones guardadas y conexión activa.

use crate::connection_profile::{ConnectionConfig, ConnectionProfile, Environment, ProfileDetails};
use crate::connection_profile_store::ConnectionProfileStore;
use crate::credential_vault::CredentialVault;
use crate::simple_db::{open_client, query_text, SimpleDatabase};
use serde::{Deserialize, Serialize};
use std::path::Path;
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
    profile_id: Option<String>,
}

pub struct Connections {
    pub db: SimpleDatabase,
    store: ConnectionProfileStore,
    vault: CredentialVault,
    active: Mutex<Option<Active>>,
}

impl Connections {
    pub fn open(profiles_path: &Path, vault_service: &str) -> Result<Self, String> {
        Ok(Self {
            db: SimpleDatabase::default(),
            store: ConnectionProfileStore::open(profiles_path)?,
            vault: CredentialVault::new(vault_service),
            active: Mutex::new(None),
        })
    }

    pub fn list(&self) -> Vec<ConnectionProfile> {
        self.store.list()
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
        self.store.delete(id)?;
        if let Some(active) = self.active.lock().unwrap().as_mut() {
            if active.profile_id.as_deref() == Some(id) {
                active.profile_id = None;
            }
        }
        Ok(())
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
            password = self.vault.get(id)?;
        }
        let start = Instant::now();
        let client = open_client(&config.to_driver_config(password.as_deref())).await?;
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
        self.activate(profile.config, password, Some(profile.id))
            .await
    }

    async fn activate(
        &self,
        config: ConnectionConfig,
        password: Option<String>,
        profile_id: Option<String>,
    ) -> Result<ConnectionStatus, String> {
        self.db
            .connect(config.to_driver_config(password.as_deref()))
            .await?;
        if let Some(id) = &profile_id {
            // Ya hay conexión: no poder anotar la fecha de uso no es motivo para fallar.
            if let Err(e) = self.store.mark_used(id) {
                log::warn!("{e}");
            }
        }
        *self.active.lock().unwrap() = Some(Active { config, profile_id });
        Ok(self.status().await)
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

    pub async fn disconnect(&self) {
        self.db.disconnect().await;
        *self.active.lock().unwrap() = None;
    }

    pub async fn status(&self) -> ConnectionStatus {
        if !self.db.is_connected().await {
            return ConnectionStatus::default();
        }
        let active = self.active.lock().unwrap();
        let Some(active) = active.as_ref() else {
            return ConnectionStatus::default();
        };
        let profile = active
            .profile_id
            .as_deref()
            .and_then(|id| self.store.get(id).ok());
        ConnectionStatus {
            connected: true,
            profile_id: profile.as_ref().map(|p| p.id.clone()),
            profile_name: profile.as_ref().map(|p| p.name.clone()),
            environment: profile.map(|p| p.environment),
            host: Some(active.config.host.clone()),
            database: Some(active.config.database.clone()),
            username: Some(active.config.username.clone()),
            in_transaction: self.db.in_transaction(),
        }
    }
}
