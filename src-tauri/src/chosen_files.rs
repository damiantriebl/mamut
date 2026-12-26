//! Archivos que el usuario eligió en un diálogo del sistema.
//!
//! La página solo puede leer y escribir esas rutas: si algún día se colara código
//! ajeno en ella, no alcanzaría el resto del disco.
//!
//! Cada elección sirve para una operación que termine bien. Si falla, se puede
//! reintentar con la misma ruta. Después de un éxito hay que elegir de nuevo,
//! porque el permiso para reemplazar un archivo valía para lo que había entonces.
//! Mientras una operación usa la ruta, otra no puede tomarla.

use crate::export::Format;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::Window;
use tauri_plugin_dialog::{
    DialogExt, FileDialogBuilder, FilePath, MessageDialogButtons, MessageDialogKind,
};
use tokio::sync::oneshot;

/// Una ruta elegida para importar no sirve para exportar, ni al revés.
#[derive(Default)]
pub struct ChosenFiles {
    pub exports: ChosenPaths,
    pub imports: ChosenPaths,
}

#[derive(Default)]
pub struct ChosenPaths(Mutex<HashSet<PathBuf>>);

impl ChosenPaths {
    fn allow(&self, path: PathBuf) {
        self.0.lock().unwrap().insert(path);
    }

    /// Toma una ruta elegida. Si no se llega a `complete`, vuelve a quedar disponible.
    pub fn claim(&self, path: &Path) -> Result<Claim<'_>, String> {
        let chosen = self.0.lock().unwrap().take(path);
        match chosen {
            Some(path) => Ok(Claim { from: self, path }),
            None => Err(
                "Elegí el archivo de nuevo: cada elección sirve para una sola operación."
                    .to_string(),
            ),
        }
    }
}

pub struct Claim<'a> {
    from: &'a ChosenPaths,
    path: PathBuf,
}

impl Claim<'_> {
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// La operación terminó bien: la elección ya se usó.
    pub fn complete(mut self) {
        self.path = PathBuf::new();
    }
}

impl Drop for Claim<'_> {
    fn drop(&mut self) {
        if !self.path.as_os_str().is_empty() {
            self.from.allow(std::mem::take(&mut self.path));
        }
    }
}

/// Agrega la extensión si falta. El segundo valor avisa que la ruta resultante es
/// otra y ya existe: el diálogo no pudo preguntar si se reemplaza.
fn with_extension(chosen: PathBuf, extension: &str) -> (PathBuf, bool) {
    if chosen.extension().is_some_and(|e| !e.is_empty()) {
        return (chosen, false);
    }
    let path = chosen.with_extension(extension);
    let replaces = path.exists();
    (path, replaces)
}

/// Pregunta dónde guardar. `None` si se cancela.
pub async fn pick_export_path(
    window: &Window,
    files: &ChosenFiles,
    default_name: &str,
    format: Format,
) -> Result<Option<String>, String> {
    let (label, extension) = match format {
        Format::Csv => ("CSV", "csv"),
        Format::Json => ("JSON", "json"),
        Format::SqlInsert | Format::SqlSeed | Format::SqlBackup => ("SQL", "sql"),
    };
    loop {
        let dialog = window
            .dialog()
            .file()
            .set_parent(window)
            .set_title("Exportar")
            .set_file_name(default_name)
            .add_filter(label, &[extension]);
        let Some(chosen) = ask(dialog, FileDialogBuilder::save_file).await? else {
            return Ok(None);
        };
        let (path, replaces) = with_extension(chosen, extension);
        if !replaces || confirm_replace(window, &path).await {
            return remember(&files.exports, path).map(Some);
        }
    }
}

/// Pregunta qué archivo importar. `None` si se cancela.
pub async fn pick_import_file(
    window: &Window,
    files: &ChosenFiles,
) -> Result<Option<String>, String> {
    let dialog = window
        .dialog()
        .file()
        .set_parent(window)
        .set_title("Importar SQL")
        .add_filter("SQL", &["sql"]);
    match ask(dialog, FileDialogBuilder::pick_file).await? {
        Some(path) => remember(&files.imports, path).map(Some),
        None => Ok(None),
    }
}

fn remember(paths: &ChosenPaths, path: PathBuf) -> Result<String, String> {
    let text = path
        .to_str()
        .ok_or("La ruta tiene caracteres que no se pueden usar. Elegí otra.")?
        .to_string();
    paths.allow(path);
    Ok(text)
}

/// Espera la respuesta sin ocupar un hilo: el diálogo puede quedar abierto mucho rato.
async fn ask(
    dialog: FileDialogBuilder<tauri::Wry>,
    show: impl FnOnce(FileDialogBuilder<tauri::Wry>, Box<dyn FnOnce(Option<FilePath>) + Send>),
) -> Result<Option<PathBuf>, String> {
    let (send, answer) = oneshot::channel();
    show(
        dialog,
        Box::new(move |path| {
            let _ = send.send(path);
        }),
    );
    let answer = answer
        .await
        .map_err(|_| "No se pudo abrir el diálogo del sistema. Intentá de nuevo.")?;
    answer
        .map(|path| path.simplified().into_path().map_err(|e| e.to_string()))
        .transpose()
}

async fn confirm_replace(window: &Window, path: &Path) -> bool {
    let (send, answer) = oneshot::channel();
    window
        .dialog()
        .message(format!("{} ya existe. ¿Reemplazarlo?", path.display()))
        .title("Exportar")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Reemplazar".to_string(),
            "Cancelar".to_string(),
        ))
        .parent(window)
        .show(move |replace| {
            let _ = send.send(replace);
        });
    answer.await.unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_accepts_paths_chosen_for_that_operation() {
        let files = ChosenFiles::default();
        files.exports.allow("/datos/salida.csv".into());
        files.imports.allow("/datos/entrada.sql".into());

        assert!(files.exports.claim(Path::new("/datos/otra.csv")).is_err());
        assert!(files.exports.claim(Path::new("/datos")).is_err());
        let sneaky = Path::new("/datos/x/../salida.csv");
        assert!(files.exports.claim(sneaky).is_err());
        assert!(files
            .exports
            .claim(Path::new("/datos/entrada.sql"))
            .is_err());
        assert!(files.imports.claim(Path::new("/datos/salida.csv")).is_err());

        assert!(files.exports.claim(Path::new("/datos/salida.csv")).is_ok());
        assert!(files.imports.claim(Path::new("/datos/entrada.sql")).is_ok());
    }

    #[test]
    fn a_choice_can_be_retried_until_it_succeeds() {
        let paths = ChosenPaths::default();
        let path = Path::new("/datos/salida.csv");
        paths.allow(path.into());

        for _ in 0..2 {
            let claim = paths.claim(path).unwrap();
            assert_eq!(claim.path(), path);
            assert!(paths.claim(path).is_err(), "ya la está usando otra");
            // Se suelta sin `complete`, como cuando la operación falla.
        }
        paths.claim(path).unwrap().complete();
        assert!(paths.claim(path).is_err(), "ya se usó");
    }

    #[test]
    fn adds_the_extension_only_when_it_is_missing() {
        let add = |name: &str| with_extension(PathBuf::from(name), "csv").0;
        assert_eq!(add("/datos/ventas"), Path::new("/datos/ventas.csv"));
        assert_eq!(add("/datos/ventas."), Path::new("/datos/ventas.csv"));
        assert_eq!(add("/datos.d/ventas"), Path::new("/datos.d/ventas.csv"));
        assert_eq!(add("/datos/ventas.csv"), Path::new("/datos/ventas.csv"));
        assert_eq!(add("/datos/ventas.txt"), Path::new("/datos/ventas.txt"));
    }

    #[test]
    fn asks_before_replacing_a_file_the_dialog_did_not_see() {
        let dir = tempfile::tempdir().unwrap();
        let existing = dir.path().join("ventas.csv");
        let chosen = dir.path().join("ventas");
        assert!(!with_extension(chosen.clone(), "csv").1);

        std::fs::write(&existing, "anterior").unwrap();
        assert_eq!(with_extension(chosen, "csv"), (existing.clone(), true));
        // Este nombre lo escribió completo: el diálogo ya preguntó.
        assert!(!with_extension(existing, "csv").1);
    }
}
