//! Contraseñas en el administrador de credenciales del sistema operativo.
//!
//! No hay una capa de cifrado propia: el sistema ya las cifra para el usuario, y
//! la clave de un cifrado adicional tendría que vivir en ese mismo lugar.

use keyring::{Entry, Error};
use std::sync::Mutex;

/// Windows puede perder un cambio que ya dio por bueno si otro hilo usa el
/// administrador al mismo tiempo, aunque sea para leer otra credencial. Todo va
/// de a uno.
static TURN: Mutex<()> = Mutex::new(());

pub struct CredentialVault {
    service: String,
}

impl CredentialVault {
    pub fn new(service: &str) -> Self {
        Self {
            service: service.to_string(),
        }
    }

    fn entry(&self, profile_id: &str) -> Result<Entry, String> {
        Entry::new(&self.service, &format!("profile_{profile_id}")).map_err(describe)
    }

    pub fn store(&self, profile_id: &str, password: &str) -> Result<(), String> {
        let entry = self.entry(profile_id)?;
        let _turn = TURN.lock().unwrap();
        entry.set_password(password).map_err(describe)
    }

    /// `None` si la conexión no tiene contraseña guardada.
    pub fn get(&self, profile_id: &str) -> Result<Option<String>, String> {
        let entry = self.entry(profile_id)?;
        let _turn = TURN.lock().unwrap();
        match entry.get_password() {
            Ok(password) => Ok(Some(password)),
            Err(Error::NoEntry) => Ok(None),
            Err(e) => Err(describe(e)),
        }
    }

    pub fn delete(&self, profile_id: &str) -> Result<(), String> {
        let entry = self.entry(profile_id)?;
        let _turn = TURN.lock().unwrap();
        match entry.delete_password() {
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(e) => Err(describe(e)),
        }
    }
}

fn describe(error: Error) -> String {
    format!("No se pudo usar el administrador de credenciales del sistema: {error}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_survives_a_restart() {
        let service = format!("postgressadmin_test_{}", uuid::Uuid::new_v4());
        let secret = "p@ss/w:rd#1 ñ";
        CredentialVault::new(&service).store("a", secret).unwrap();

        // Otra instancia equivale a volver a abrir la aplicación.
        let reopened = CredentialVault::new(&service);
        let read = reopened.get("a");
        let cleaned = reopened.delete("a");
        assert_eq!(read.unwrap().as_deref(), Some(secret));
        cleaned.unwrap();
        assert_eq!(reopened.get("a").unwrap(), None);
        reopened.delete("a").unwrap();
    }
}
