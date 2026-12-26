//! Una conexión abierta: cómo se llega al servidor, quién la usa en cada momento,
//! cómo se recupera si se cae y cómo se corta lo que está ejecutando.

use crate::simple_db::describe_error;
use std::collections::HashMap;
use std::net::SocketAddr;
use std::ops::Deref;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt, DuplexStream};
use tokio::net::TcpStream;
use tokio::sync::{watch, OwnedRwLockReadGuard, OwnedRwLockWriteGuard, RwLock};
use tokio_postgres::config::Host;
use tokio_postgres::error::SqlState;
use tokio_postgres::tls::MakeTlsConnect;
use tokio_postgres::{Client, Config};

const UNREACHABLE: &str = "No se pudo llegar al servidor. Revisá el host, el puerto y tu conexión.";
const INTERRUPT_TIMEOUT: Duration = Duration::from_secs(10);

const LOST_TRANSACTION: &str = "La conexión se cortó con una transacción abierta y sus cambios se descartaron. Ya hay conexión de nuevo: empezá la transacción otra vez.";
const LOST_SETTINGS: &str = "La conexión se cortó y se volvió a abrir. Se perdieron los ajustes que habías hecho en la sesión (SET, rol o tablas temporales) y esta operación no se ejecutó: podría haber usado otra tabla u otros permisos. Volvé a hacer esos ajustes antes de repetirla.";

/// TLS valida siempre el certificado y el nombre del host.
fn tls() -> Result<postgres_native_tls::MakeTlsConnector, String> {
    native_tls::TlsConnector::new()
        .map(postgres_native_tls::MakeTlsConnector::new)
        .map_err(|e| format!("No se pudo iniciar TLS: {e}"))
}

/// Cliente conectado que recuerda a qué servidor llegó.
pub struct Session {
    client: Client,
    address: SocketAddr,
    host: String,
}

impl Deref for Session {
    type Target = Client;
    fn deref(&self) -> &Client {
        &self.client
    }
}

impl Session {
    pub async fn open(config: &Config) -> Result<Self, String> {
        // El límite del driver cubre solo la llegada al puerto: si ahí escucha otro
        // programa que no contesta, esperaría para siempre.
        let limit = 2 * *config
            .get_connect_timeout()
            .unwrap_or(&Duration::from_secs(15));
        let session = tokio::time::timeout(limit, Self::connect(config))
            .await
            .map_err(|_| {
                format!(
                    "El servidor no respondió en {} segundos. Revisá el host y el puerto.",
                    limit.as_secs()
                )
            })??;
        // Formatos de texto fijos, aunque el servidor tenga otros configurados.
        session
            .batch_execute(
                "SET datestyle = ISO; SET intervalstyle = postgres; SET extra_float_digits = 3",
            )
            .await
            .map_err(|e| describe_error(&e))?;
        Ok(session)
    }

    async fn connect(config: &Config) -> Result<Self, String> {
        let (Some(Host::Tcp(host)), Some(port)) =
            (config.get_hosts().first(), config.get_ports().first())
        else {
            return Err("Falta el host.".to_string());
        };
        let addresses = tokio::net::lookup_host((host.as_str(), *port))
            .await
            .map_err(|e| format!("{UNREACHABLE}\n{e}"))?;
        let mut last_error = UNREACHABLE.to_string();
        for address in addresses {
            // Se fija la dirección para que un corte llegue al mismo servidor.
            let mut config = config.clone();
            config.hostaddr(address.ip());
            match config.connect(tls()?).await {
                Ok((client, connection)) => {
                    tokio::spawn(async move {
                        if let Err(e) = connection.await {
                            log::info!("La conexión terminó: {e}");
                        }
                    });
                    return Ok(Self {
                        client,
                        address,
                        host: host.clone(),
                    });
                }
                Err(e) => {
                    let answered = e.as_db_error().is_some();
                    last_error = describe_connect_error(e);
                    if answered {
                        break;
                    }
                }
            }
        }
        Err(last_error)
    }

    /// Corta lo que se esté ejecutando y vuelve cuando el servidor ya procesó el
    /// pedido, que es cuando cierra la conexión por la que llegó. El `cancel_query`
    /// del driver no espera eso, y el corte podría caer sobre la consulta siguiente.
    pub async fn interrupt(&self) -> Result<(), String> {
        let request = async {
            let mut server = TcpStream::connect(self.address)
                .await
                .map_err(|e| e.to_string())?;
            let mut tls = tls()?;
            let tls = MakeTlsConnect::<DuplexStream>::make_tls_connect(&mut tls, &self.host)
                .map_err(|e| e.to_string())?;
            // El driver descarta su lado al terminar de escribir; este relevo conserva
            // el del servidor para poder esperar el cierre.
            let (ours, theirs) = tokio::io::duplex(16 * 1024);
            let relay = async {
                let (mut from_server, mut to_server) = server.split();
                let (mut from_driver, mut to_driver) = tokio::io::split(theirs);
                let up = async {
                    let _ = tokio::io::copy(&mut from_driver, &mut to_server).await;
                    let _ = to_server.shutdown().await;
                };
                let down = async {
                    let mut buffer = [0; 4096];
                    while let Ok(read @ 1..) = from_server.read(&mut buffer).await {
                        let _ = to_driver.write_all(&buffer[..read]).await;
                    }
                };
                tokio::join!(up, down);
            };
            let token = self.client.cancel_token();
            let (sent, ()) = tokio::join!(token.cancel_query_raw(ours, tls), relay);
            sent.map_err(|e| describe_error(&e))
        };
        tokio::time::timeout(INTERRUPT_TIMEOUT, request)
            .await
            .unwrap_or_else(|_| Err("El servidor no respondió.".to_string()))
            .map_err(|e| {
                format!("No se pudo pedir que se corte la consulta. Intentá de nuevo.\n{e}")
            })
    }
}

fn describe_connect_error(error: tokio_postgres::Error) -> String {
    let help = match error.code() {
        Some(&SqlState::INVALID_PASSWORD) => "Usuario o contraseña incorrectos.",
        Some(&SqlState::INVALID_CATALOG_NAME) => "La base de datos no existe en ese servidor.",
        Some(&SqlState::TOO_MANY_CONNECTIONS) => "El servidor no acepta más conexiones.",
        _ => "",
    };
    let detail = describe_error(&error);
    let lower = detail.to_lowercase();
    let help = match help {
        "" if lower.contains("password missing") => "Falta la contraseña.",
        "" if lower.contains("certificate") || lower.contains("tls") => {
            "Falló la conexión segura (TLS). Revisá el modo SSL y el certificado del servidor."
        }
        "" if error.code().is_none() => UNREACHABLE,
        known => known,
    };
    if help.is_empty() {
        detail
    } else {
        format!("{help}\n{detail}")
    }
}

/// La conexión que eligió el usuario. Sobrevive a que el servidor cierre la sesión.
pub struct Connection {
    config: Config,
    session: RwLock<Arc<Session>>,
    /// Lo que se puede cancelar lo toma en exclusiva: mientras corre no hay otra cosa
    /// en la conexión y un corte solo puede caer sobre eso. Lo demás lo comparte y
    /// puede ir junto. Se respeta el orden de llegada.
    turn: Arc<RwLock<()>>,
    /// El usuario abrió una transacción con BEGIN desde el editor.
    in_transaction: AtomicBool,
    /// El usuario cambió ajustes que solo existen en esta sesión.
    customized: AtomicBool,
    /// Hay que abrir otra sesión aunque esta siga viva.
    worn_out: AtomicBool,
    /// Lo que se perdió al reconectar, hasta que se lo diga a algo que escribe.
    lost: Mutex<Option<String>>,
}

/// Para qué se pide la sesión.
#[derive(Clone, Copy, PartialEq)]
pub enum Purpose {
    /// Mostrar datos o estructura. No depende de los ajustes de la sesión.
    Read,
    /// Lo que escribe el usuario, en el editor o en la grilla.
    Write,
}

#[allow(dead_code)] // Solo importa cuándo se sueltan.
enum Turn {
    Shared(OwnedRwLockReadGuard<()>),
    Alone(OwnedRwLockWriteGuard<()>),
}

/// Sesión con el turno tomado para una operación de la pantalla. Cada una pide uno
/// solo: pedir otro con una consulta del editor esperando en el medio trabaría a los
/// dos. Se termina con `finish`.
pub struct Operation {
    session: Arc<Session>,
    _turn: Turn,
    /// Hay una transacción del usuario abierta y un SAVEPOINT para no arruinársela.
    protected: bool,
}

impl Deref for Operation {
    type Target = Session;
    fn deref(&self) -> &Session {
        &self.session
    }
}

impl Operation {
    /// Un error aborta la transacción entera, y con ella lo que el usuario todavía no
    /// confirmó. Acá se deshace solo lo de esta operación.
    pub async fn finish<T>(self, result: Result<T, String>) -> Result<T, String> {
        if !self.protected {
            return result;
        }
        let end = match result {
            Ok(_) => "RELEASE SAVEPOINT postgressadmin",
            Err(_) => "ROLLBACK TO SAVEPOINT postgressadmin; RELEASE SAVEPOINT postgressadmin",
        };
        match (self.session.batch_execute(end).await, result) {
            (Err(e), Ok(_)) => Err(describe_error(&e)),
            (_, result) => result,
        }
    }
}

impl Connection {
    pub fn new(session: Session, config: Config) -> Self {
        Self {
            config,
            session: RwLock::new(Arc::new(session)),
            turn: Arc::default(),
            in_transaction: AtomicBool::new(false),
            customized: AtomicBool::new(false),
            worn_out: AtomicBool::new(false),
            lost: Mutex::default(),
        }
    }

    pub fn config(&self) -> &Config {
        &self.config
    }

    pub fn in_transaction(&self) -> bool {
        self.in_transaction.load(Ordering::SeqCst)
    }

    pub fn set_in_transaction(&self, open: bool) {
        self.in_transaction.store(open, Ordering::SeqCst);
    }

    pub fn customized(&self) -> bool {
        self.customized.load(Ordering::SeqCst)
    }

    pub fn set_customized(&self, customized: bool) {
        self.customized.store(customized, Ordering::SeqCst);
    }

    /// La sesión actual se descarta y lo próximo abre otra.
    pub fn wear_out(&self) {
        self.worn_out.store(true, Ordering::SeqCst);
    }

    /// Turno para una operación de la pantalla. `check` se llama con el turno ya
    /// tomado: mientras se esperaba pudo cambiar todo.
    pub async fn operation(
        &self,
        purpose: Purpose,
        alone: bool,
        check: impl FnOnce() -> Result<(), String>,
    ) -> Result<Operation, String> {
        let mut turn = if alone {
            Turn::Alone(self.turn.clone().write_owned().await)
        } else {
            Turn::Shared(self.turn.clone().read_owned().await)
        };
        // Con otra operación en el medio, el SAVEPOINT de una abarcaría a las dos.
        if self.in_transaction() && matches!(turn, Turn::Shared(_)) {
            drop(turn);
            turn = Turn::Alone(self.turn.clone().write_owned().await);
        }
        check()?;
        let session = self.session_for(purpose).await?;
        let protected = self.in_transaction();
        if protected {
            session
                .batch_execute("SAVEPOINT postgressadmin")
                .await
                .map_err(|e| describe_error(&e))?;
        }
        Ok(Operation {
            session,
            _turn: turn,
            protected,
        })
    }

    /// Turno para una consulta del editor, sin nadie más en la conexión.
    pub async fn exclusive(
        &self,
        check: impl FnOnce() -> Result<(), String>,
    ) -> Result<(Arc<Session>, tokio::sync::RwLockWriteGuard<'_, ()>), String> {
        let turn = self.turn.write().await;
        check()?;
        Ok((self.session_for(Purpose::Write).await?, turn))
    }

    /// Después de reconectar, lo primero que quiera escribir no se ejecuta: contaba
    /// con una transacción o con ajustes que ya no están. Se avisa una sola vez.
    /// Leer no gasta ese aviso, pero si se perdió una transacción falla en el
    /// momento, porque sus cambios ya no se ven.
    async fn session_for(&self, purpose: Purpose) -> Result<Arc<Session>, String> {
        let had_transaction = self.in_transaction();
        let session = self.session().await?;
        // Con el turno tomado, solo una reconexión pudo cerrarla.
        let lost_transaction = had_transaction && !self.in_transaction();
        let mut lost = self.lost.lock().unwrap();
        let notice = match purpose {
            Purpose::Write => lost.take(),
            Purpose::Read if lost_transaction => lost.clone(),
            Purpose::Read => None,
        };
        notice.map_or(Ok(session), Err)
    }

    /// Sesión lista para usar. Si el servidor la cerró (Neon lo hace por
    /// inactividad) abre otra. Pasa *antes* de enviar nada, por lo que nunca se
    /// repite una consulta que ya había salido.
    async fn session(&self) -> Result<Arc<Session>, String> {
        let usable = |s: &Session| !s.is_closed() && !self.worn_out.load(Ordering::SeqCst);
        {
            let session = self.session.read().await;
            if usable(&session) {
                return Ok(session.clone());
            }
        }
        let mut session = self.session.write().await;
        if !usable(&session) {
            let opened = Session::open(&self.config)
                .await
                .map_err(|e| format!("La conexión se cortó y no se pudo restablecer.\n{e}"))?;
            *session = Arc::new(opened);
            self.worn_out.store(false, Ordering::SeqCst);
            let transaction = self.in_transaction.swap(false, Ordering::SeqCst);
            let settings = self.customized.swap(false, Ordering::SeqCst);
            let notice = match (transaction, settings) {
                (true, true) => format!("{LOST_TRANSACTION}\n{LOST_SETTINGS}"),
                (true, false) => LOST_TRANSACTION.to_string(),
                (false, true) => LOST_SETTINGS.to_string(),
                (false, false) => return Ok(session.clone()),
            };
            *self.lost.lock().unwrap() = Some(notice);
        }
        Ok(session.clone())
    }
}

/// Consultas y lecturas de tablas en curso o esperando su turno, por el id que les
/// puso la interfaz.
#[derive(Default)]
pub struct Runs(Mutex<HashMap<String, Handle>>);

#[derive(Clone)]
struct Handle {
    cancel: Arc<watch::Sender<bool>>,
    answer: watch::Receiver<Result<(), String>>,
}

/// Quien ejecuta la consulta tiene esto y es el único que manda el corte. Así no
/// puede salir uno después de que la consulta terminó y soltó el turno.
pub struct Run<'a> {
    runs: &'a Runs,
    id: Option<&'a str>,
    cancel: Arc<watch::Sender<bool>>,
    answer: watch::Sender<Result<(), String>>,
}

impl Runs {
    pub fn start<'a>(&'a self, id: Option<&'a str>) -> Result<Run<'a>, String> {
        let cancel = Arc::new(watch::Sender::new(false));
        let answer = watch::Sender::new(Ok(()));
        if let Some(id) = id {
            let mut runs = self.0.lock().unwrap();
            if runs.contains_key(id) {
                return Err("Esa consulta ya se está ejecutando.".to_string());
            }
            let handle = Handle {
                cancel: cancel.clone(),
                answer: answer.subscribe(),
            };
            runs.insert(id.to_string(), handle);
        }
        Ok(Run {
            runs: self,
            id,
            cancel,
            answer,
        })
    }

    /// Vuelve cuando la consulta terminó o cuando ya se pidió el corte. Si el id no
    /// existe, terminó antes y no hay nada que cortar.
    pub async fn cancel(&self, id: &str) -> Result<(), String> {
        let handle = self.0.lock().unwrap().get(id).cloned();
        let Some(Handle { cancel, mut answer }) = handle else {
            return Ok(());
        };
        // Solo interesa la respuesta a este pedido, no la de uno anterior.
        answer.borrow_and_update();
        cancel.send_replace(true);
        match answer.changed().await {
            Ok(()) => answer.borrow().clone(),
            Err(_) => Ok(()),
        }
    }
}

impl Run<'_> {
    /// Espera a que se pida cancelar.
    pub async fn cancelled(&self) {
        // No falla: `self` conserva el otro extremo.
        let _ = self.cancel.subscribe().wait_for(|cancel| *cancel).await;
    }

    /// Le contesta a quien pidió cancelar. Si el corte no salió, el pedido se
    /// olvida para que se pueda repetir.
    pub fn answer(&self, sent: Result<(), String>) {
        if sent.is_err() {
            self.cancel.send_replace(false);
        }
        let _ = self.answer.send_replace(sent);
    }
}

impl Drop for Run<'_> {
    fn drop(&mut self) {
        if let Some(id) = self.id {
            self.runs.0.lock().unwrap().remove(id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn gives_up_when_the_other_side_never_answers() {
        // Acepta la conexión y no dice nada, como un programa que no es PostgreSQL.
        let silent = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let mut config = Config::new();
        config
            .host("127.0.0.1")
            .port(silent.local_addr().unwrap().port())
            .user("ana")
            .connect_timeout(Duration::from_millis(100));
        let attempt = tokio::time::timeout(Duration::from_secs(5), Session::open(&config));
        let error = attempt.await.expect("sigue esperando").err().unwrap();
        assert!(error.contains("no respondió"), "{error}");
    }

    #[tokio::test]
    async fn cancelling_something_that_is_not_running_does_nothing() {
        let runs = Runs::default();
        assert_eq!(runs.cancel("no existe").await, Ok(()));
        let run = runs.start(Some("a")).unwrap();
        assert!(runs.start(Some("a")).is_err(), "el id tiene que ser único");
        drop(run);
        assert_eq!(runs.cancel("a").await, Ok(()));
        assert!(runs.start(Some("a")).is_ok());
    }

    #[tokio::test]
    async fn a_cancel_that_could_not_be_sent_is_reported_and_can_be_repeated() {
        let runs = Runs::default();
        let run = runs.start(Some("a")).unwrap();
        for answer in [Err("sin red".to_string()), Ok(())] {
            let (reported, ()) = tokio::join!(runs.cancel("a"), async {
                run.cancelled().await;
                run.answer(answer.clone());
            });
            assert_eq!(reported, answer);
        }
    }
}
