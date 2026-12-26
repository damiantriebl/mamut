//! Guarda las conexiones en un archivo JSON local.

use crate::connection_profile::ConnectionProfile;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const VERSION: u32 = 2;

#[derive(Serialize, Deserialize)]
struct StoredProfiles {
    version: u32,
    profiles: Vec<ConnectionProfile>,
}

pub struct ConnectionProfileStore {
    path: PathBuf,
    profiles: Mutex<Vec<ConnectionProfile>>,
}

impl ConnectionProfileStore {
    /// Abre el archivo y carga lo que haya. Si está dañado lo aparta con otro
    /// nombre en lugar de pisarlo, para no perder las conexiones.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, String> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("No se pudo crear la carpeta de conexiones: {e}"))?;
        }
        let profiles = match fs::read_to_string(&path) {
            Ok(content) => match serde_json::from_str::<StoredProfiles>(&content) {
                Ok(stored) if stored.version == VERSION => stored.profiles,
                _ => {
                    let aside = path.with_extension(format!(
                        "ilegible-{}.json",
                        Utc::now().format("%Y%m%d%H%M%S")
                    ));
                    log::warn!(
                        "Archivo de conexiones ilegible, se aparta en {}",
                        aside.display()
                    );
                    fs::rename(&path, &aside).map_err(|e| {
                        format!("El archivo de conexiones está dañado y no se pudo apartar: {e}")
                    })?;
                    Vec::new()
                }
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(format!("No se pudieron leer las conexiones guardadas: {e}")),
        };
        Ok(Self {
            path,
            profiles: Mutex::new(profiles),
        })
    }

    /// Favoritas primero y después las usadas más recientemente.
    pub fn list(&self) -> Vec<ConnectionProfile> {
        let mut profiles = self.profiles.lock().unwrap().clone();
        profiles.sort_by(|a, b| {
            b.is_favorite
                .cmp(&a.is_favorite)
                .then(b.last_used.cmp(&a.last_used))
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        profiles
    }

    pub fn get(&self, id: &str) -> Result<ConnectionProfile, String> {
        self.profiles
            .lock()
            .unwrap()
            .iter()
            .find(|p| p.id == id)
            .cloned()
            .ok_or_else(|| "Esa conexión ya no existe.".to_string())
    }

    /// Crea o reemplaza una conexión según su `id`.
    pub fn save(&self, profile: ConnectionProfile) -> Result<ConnectionProfile, String> {
        if profile.name.is_empty() {
            return Err("Poné un nombre para la conexión.".to_string());
        }
        profile.config.validate()?;
        self.change(|profiles| {
            let taken = profiles.iter().any(|p| {
                p.id != profile.id && p.name.to_lowercase() == profile.name.to_lowercase()
            });
            if taken {
                return Err(format!("Ya hay una conexión llamada «{}».", profile.name));
            }
            match profiles.iter_mut().find(|p| p.id == profile.id) {
                Some(existing) => *existing = profile.clone(),
                None => profiles.push(profile.clone()),
            }
            Ok(profile)
        })
    }

    pub fn delete(&self, id: &str) -> Result<(), String> {
        self.change(|profiles| {
            profiles.retain(|p| p.id != id);
            Ok(())
        })
    }

    pub fn mark_used(&self, id: &str) -> Result<(), String> {
        self.change(|profiles| {
            if let Some(profile) = profiles.iter_mut().find(|p| p.id == id) {
                profile.last_used = Some(Utc::now());
                profile.use_count += 1;
            }
            Ok(())
        })
    }

    /// Aplica un cambio y lo escribe. La memoria solo se actualiza si el archivo
    /// se pudo guardar, y el archivo se reemplaza de una sola vez.
    fn change<T>(
        &self,
        edit: impl FnOnce(&mut Vec<ConnectionProfile>) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut current = self.profiles.lock().unwrap();
        let mut next = current.clone();
        let result = edit(&mut next)?;

        let stored = StoredProfiles {
            version: VERSION,
            profiles: next,
        };
        let content = serde_json::to_string_pretty(&stored).map_err(|e| e.to_string())?;
        let temporary = self.path.with_extension("tmp");
        fs::write(&temporary, content)
            .and_then(|_| fs::rename(&temporary, &self.path))
            .map_err(|e| format!("No se pudo guardar la conexión: {e}"))?;

        *current = stored.profiles;
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connection_profile::{ConnectionConfig, ProfileDetails};
    use tempfile::tempdir;

    fn profile(name: &str) -> ConnectionProfile {
        let (config, _) = ConnectionConfig::parse("postgres://ana@localhost/tienda").unwrap();
        let details: ProfileDetails =
            serde_json::from_value(serde_json::json!({ "name": name })).unwrap();
        ConnectionProfile::new(details, config)
    }

    #[test]
    fn keeps_previous_profiles_after_reopening() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("perfiles.json");
        ConnectionProfileStore::open(&path)
            .unwrap()
            .save(profile("Uno"))
            .unwrap();

        // Antes, crear una conexión después de reiniciar borraba las anteriores.
        ConnectionProfileStore::open(&path)
            .unwrap()
            .save(profile("Dos"))
            .unwrap();

        let names: Vec<_> = ConnectionProfileStore::open(&path)
            .unwrap()
            .list()
            .into_iter()
            .map(|p| p.name)
            .collect();
        assert_eq!(names, ["Dos", "Uno"]);
    }

    #[test]
    fn rejects_repeated_and_empty_names() {
        let dir = tempdir().unwrap();
        let store = ConnectionProfileStore::open(dir.path().join("p.json")).unwrap();
        let first = store.save(profile("Tienda")).unwrap();
        assert!(store.save(profile("tienda")).is_err());
        assert!(store.save(profile("  ")).is_err());
        assert!(
            store.save(first).is_ok(),
            "volver a guardar la misma se permite"
        );
        assert_eq!(store.list().len(), 1);
    }

    #[test]
    fn orders_favorites_then_recent() {
        let dir = tempdir().unwrap();
        let store = ConnectionProfileStore::open(dir.path().join("p.json")).unwrap();
        store.save(profile("A")).unwrap();
        let recent = store.save(profile("B")).unwrap();
        let mut favorite = profile("C");
        favorite.is_favorite = true;
        store.save(favorite).unwrap();
        store.mark_used(&recent.id).unwrap();

        let names: Vec<_> = store.list().into_iter().map(|p| p.name).collect();
        assert_eq!(names, ["C", "B", "A"]);
        assert_eq!(store.get(&recent.id).unwrap().use_count, 1);
    }

    #[test]
    fn sets_a_damaged_file_aside_instead_of_overwriting_it() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("p.json");
        fs::write(&path, "{ esto no es json").unwrap();

        let store = ConnectionProfileStore::open(&path).unwrap();
        store.save(profile("Nueva")).unwrap();

        let saved_aside = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .find(|f| f.file_name().to_string_lossy().contains("ilegible"))
            .expect("el archivo dañado tiene que conservarse");
        assert_eq!(
            fs::read_to_string(saved_aside.path()).unwrap(),
            "{ esto no es json"
        );
    }

    #[test]
    fn never_writes_passwords() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("p.json");
        let (config, _) = ConnectionConfig::parse("postgres://ana:hunter2@h/d").unwrap();
        let mut with_secret = profile("Secreta");
        with_secret.config = config;
        ConnectionProfileStore::open(&path)
            .unwrap()
            .save(with_secret)
            .unwrap();
        assert!(!fs::read_to_string(&path).unwrap().contains("hunter2"));
    }
}
