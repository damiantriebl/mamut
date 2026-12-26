<img src="src-tauri/icons/128x128@2x.png" alt="" width="112">

# Mamut

Cliente de escritorio para PostgreSQL: guardás tus conexiones, recorrés la estructura, editás datos y
ejecutás SQL. Está hecho con [Tauri 2](https://tauri.app), React y TypeScript, con el motor en Rust.

Se usa y se prueba en Windows. La interfaz está en español.

## Qué hace

**Conexiones**
- Se cargan con una URL (`postgresql://…`) o campo por campo, y se pueden probar antes de guardar.
- Una conexión guardada se abre con un clic, o sola al iniciar la aplicación.
- Cada una tiene un entorno: desarrollo, pruebas, preproducción o producción. En producción hay un
  aviso siempre visible y cada escritura pide confirmación.
- Si el servidor corta la conexión por inactividad, se restablece antes de la siguiente consulta.

**Estructura**
- Tablas, columnas, claves, índices, vistas, funciones y procedimientos, con buscador y favoritas.
- Crear y borrar índices.

**Datos**
- Tablas paginadas, con filtros y orden que resuelve el servidor. Si una tarda, se puede cancelar.
- Editar celdas, insertar y borrar filas en tablas con clave primaria.
- Seguir una clave foránea hasta la fila relacionada.
- `numeric`, `bigint`, fechas y JSON se muestran y se guardan sin perder precisión, y `NULL` se
  distingue de un texto vacío.

**Vectores ([pgvector](https://github.com/pgvector/pgvector))**

El explorador marca las tablas que tienen vectores. Desde ahí, o con el botón Vectores de la tabla, se
abre una pestaña con tres vistas:
- **Mapa:** dibuja hasta 5.000 filas para ver qué grupos hay, con el color y el texto de la columna que
  elijas. Al elegir un punto muestra sus filas más parecidas, con la distancia real.
- **Buscar:** las filas más parecidas a otra, o a un vector que pegues. Dice qué índice se usó, lo compara
  con la búsqueda exacta y abre el SQL en el editor.
- **Calidad e índices:** filas sin vector, en cero o repetidas, dimensiones mezcladas y si están
  normalizados. Crea índices HNSW e IVFFlat mostrando el avance, y mide cuánto acierta cada uno.

En las grillas, un vector se ve resumido (`1536 d · [0,012, …]`), y al abrirlo muestra su norma y sus
componentes. Todo se calcula en tu equipo o en tu servidor: no se manda nada a otro servicio.

**SQL**
- Editor con resaltado que funciona sin internet. Ejecuta todo o solo lo seleccionado, y se puede
  cancelar una consulta en curso.
- Historial por conexión. Las consultas abiertas vuelven al entrar de nuevo.
- Confirmación antes de `DROP`, `TRUNCATE`, y `UPDATE` o `DELETE` sin `WHERE`.
- Transacciones con `BEGIN`: mientras hay una abierta se ve un aviso con Confirmar y Revertir.

**Archivos**
- Exportar una tabla a CSV, JSON o SQL (solo datos, datos sin duplicar, o estructura y datos), y el
  resultado de una consulta a CSV o JSON.
- Importar un archivo SQL: se aplica entero o no se aplica nada, salvo que el archivo confirme cambios
  por su cuenta.

Los atajos de teclado están en la aplicación, con <kbd>F1</kbd>.

## Instalación

Descargá `Mamut_<versión>_x64-setup.exe` de la
[última versión](https://github.com/damiantriebl/mamut/releases/latest). Es para Windows de 64 bits, se
prueba en Windows 11 y no pide permisos de administrador.

El instalador no está firmado, así que Windows puede avisar que «protegió su PC». Para seguir, elegí
**Más información** y **Ejecutar de todas formas**. Si querés comprobar antes que el archivo es el
publicado, compará su SHA-256 con el que figura en la versión:

```powershell
Get-FileHash .\Mamut_*_x64-setup.exe
```

### Compilar desde el código

En Windows hace falta:

- [Node.js](https://nodejs.org) 24, o 22.22 en adelante, y [pnpm](https://pnpm.io) 10.
- [Rust](https://rustup.rs) estable.
- [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) con
  «Desarrollo para el escritorio con C++». Si al compilar falta `link.exe`, es esto.
- [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/), que ya viene con Windows 11.

```sh
git clone https://github.com/damiantriebl/mamut
cd mamut
pnpm install
pnpm tauri build
```

El ejecutable queda en `src-tauri/target/release/` y los instaladores en su carpeta `bundle/`. La
primera compilación tarda varios minutos.

## Desarrollo

```sh
pnpm tauri dev    # la aplicación completa, con recarga al guardar
pnpm typecheck
pnpm test         # interfaz
```

`pnpm dev` abre solo la interfaz en un navegador: sirve para poco, porque sin el motor no hay
conexión.

| Carpeta | Contenido |
| --- | --- |
| `src/components/` | Pantallas, una carpeta por área |
| `src/services/database.ts` | Todos los comandos que la interfaz le pide al motor |
| `src-tauri/src/` | Motor: conexiones, consultas, exportación e importación |

### Tests del motor

Los unitarios no necesitan nada. Desde `src-tauri/`:

```sh
cargo test --lib
```

Los de integración usan un PostgreSQL real. Crean y borran sus propios esquemas, pero **apuntalos a una
base descartable**, nunca a una con datos que te importen:

```powershell
$env:TEST_DATABASE_URL = "postgresql://usuario:clave@localhost:5432/base_de_prueba"
cargo test --lib -- --include-ignored --skip vectors::
```

Los de vectores necesitan un servidor con pgvector 0.7 o posterior y tres bases: `vectores` y `aparte`,
cargadas con los archivos de `src-tauri/src/vectors/test_data/`, y `sinext`, vacía. La dirección va sin el
nombre de la base:

```powershell
$env:TEST_VECTOR_URL = "postgresql://usuario:clave@localhost:5432"
cargo test --lib vectors:: -- --include-ignored
```

## Dónde quedan tus datos

Todo queda en tu equipo. La aplicación solo se conecta a los servidores que le indicás.

| Qué | Dónde |
| --- | --- |
| Contraseñas de conexiones guardadas | Administrador de credenciales de Windows |
| Conexiones guardadas, sin contraseña | `%APPDATA%\io.github.damiantriebl.mamut\connection_profiles.json` |
| Consultas abiertas, historial, favoritas y preferencias | Almacenamiento local de la aplicación, en `%LOCALAPPDATA%\io.github.damiantriebl.mamut` |

Las consultas abiertas y el historial se guardan sin cifrar. Las que parecen llevar una contraseña o un
token (`PASSWORD '…'`, `clave = '…'`, una URL con clave) no se guardan. Se detectan por el nombre: un
`INSERT INTO usuarios VALUES ('ana', '…')`, sin las columnas, sí queda guardado.

## Límites conocidos

- Probado solo en Windows.
- Una conexión a la vez, y todas las pestañas comparten la misma sesión: con una transacción abierta,
  también entra en ella lo que edites en las tablas.
- Muestra hasta 10.000 filas por consulta o página. Exportar una tabla no tiene ese tope. Una consulta
  sin `LIMIT` se lee entera antes de recortarla: con millones de filas puede agotar la memoria.
- La confirmación de escrituras en producción mira el texto de la consulta. Un `SELECT` que llama a una
  función que modifica datos pasa como lectura.
- No importa respaldos con `COPY … FROM stdin`, que es lo que `pg_dump` genera por defecto: hay que
  crearlos con `--inserts`. Tampoco archivos con comandos de `psql`.
- El CSV lleva los valores tal como están en la base. Si un texto empieza con `=`, `+`, `-` o `@`, Excel
  puede tomarlo como fórmula: cuidado al abrir ahí datos que cargaron otras personas.
- Vectores: probado con pgvector 1.0. Con versiones anteriores ofrece solo lo que cada una tiene, pero
  eso está cubierto nada más que con tests unitarios. No genera embeddings ni busca a partir de una frase.
- Con una transacción abierta en el editor se puede buscar por vectores, pero para el mapa, el análisis de
  calidad y crear índices hay que cerrarla antes.
- No maneja migraciones ni respaldos programados.

## Licencia

[MIT](LICENSE): podés usarlo, modificarlo y distribuirlo, también con fines comerciales, si conservás el aviso
de autoría. Se entrega sin garantías.
