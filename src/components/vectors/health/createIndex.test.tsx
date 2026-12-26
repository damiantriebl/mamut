import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { db } from "@/services/database";
import { renderApp } from "@/test/render";
import type { Environment } from "@/types/connection";
import { HealthView } from "./HealthView";
import { COLUMN, INDEX, INDEXES, QUALITY } from "./testData";

vi.mock("@/services/database");

const SQL = 'CREATE INDEX "documentos_embedding_hnsw_cosine_idx" ON ...';
const NAME = "documentos_embedding_hnsw_cosine_idx";

beforeEach(() => {
  vi.mocked(db.vectorQuality).mockResolvedValue(QUALITY);
  vi.mocked(db.vectorIndexes).mockResolvedValue(INDEXES);
  vi.mocked(db.vectorIndexProgress).mockResolvedValue(null);
  vi.mocked(db.vectorIndexSql).mockResolvedValue(SQL);
  vi.mocked(db.createVectorIndex).mockResolvedValue();
  vi.mocked(db.cancel).mockResolvedValue();
});

function open(environment: Environment | null = "development", connectionKey = "local") {
  const onStructureChanged = vi.fn();
  const view = renderApp(
    <HealthView
      connectionKey={connectionKey}
      column={COLUMN}
      extensionVersion="1.0.0"
      environment={environment}
      refreshKey={0}
      onOpenRow={vi.fn()}
      onOpenQuery={vi.fn()}
      onStructureChanged={onStructureChanged}
    />,
  );
  return { ...view, onStructureChanged };
}

async function openForm(environment?: Environment | null) {
  const view = open(environment);
  await view.user.click(await screen.findByRole("button", { name: "Crear índice" }));
  const dialog = await screen.findByRole("dialog", { name: "Crear índice" });
  const submit = () => view.user.click(within(dialog).getByRole("button", { name: "Crear índice" }));
  return { ...view, dialog, submit };
}

/** Deja la creación en curso; devuelve cómo termina. */
function hold() {
  let resolve!: () => void;
  let reject!: (reason: string) => void;
  vi.mocked(db.createVectorIndex).mockReturnValueOnce(
    new Promise<void>((yes, no) => {
      resolve = yes;
      reject = no;
    }),
  );
  return { resolve, reject };
}

it("muestra el SQL y crea lo recomendado sin preguntar en desarrollo", async () => {
  const { submit, onStructureChanged } = await openForm();
  expect(await screen.findByText(SQL)).toBeInTheDocument();
  await submit();
  await waitFor(() => expect(onStructureChanged).toHaveBeenCalledOnce());
  expect(db.createVectorIndex).toHaveBeenCalledExactlyOnceWith(
    {
      target: { table: COLUMN.table, column: COLUMN.column },
      name: NAME,
      method: "hnsw",
      stored_as: "vector",
      metric: "cosine",
      dimensions: 384,
      m: 16,
      ef_construction: 64,
      lists: null,
      concurrently: false,
    },
    expect.any(String),
  );
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByText(`Se creó el índice ${NAME}.`)).toBeInTheDocument();
});

it("en producción pregunta con el SQL exacto y deja escribir mientras se crea", async () => {
  const { submit, user } = await openForm("production");
  await submit();
  const confirm = await screen.findByRole("dialog", { name: `Crear el índice ${NAME}` });
  expect(confirm).toHaveTextContent("PRODUCCIÓN");
  expect(confirm).toHaveTextContent(SQL);
  await user.click(within(confirm).getByRole("button", { name: "Cancelar" }));
  expect(db.createVectorIndex).not.toHaveBeenCalled();

  await submit();
  await user.click(
    within(await screen.findByRole("dialog", { name: `Crear el índice ${NAME}` })).getByRole(
      "button",
      { name: "Crear índice" },
    ),
  );
  await waitFor(() => expect(db.createVectorIndex).toHaveBeenCalledOnce());
  expect(vi.mocked(db.createVectorIndex).mock.calls[0][0].concurrently).toBe(true);
});

it("ofrece solo lo que admite cada método y revisa los parámetros", async () => {
  const { dialog, submit, user } = await openForm();
  const form = within(dialog);
  await user.click(form.getByRole("radio", { name: "halfvec" }));
  await user.click(form.getByRole("radio", { name: "ivfflat" }));
  expect(form.queryByRole("radio", { name: "halfvec" })).not.toBeInTheDocument();
  await user.click(form.getByRole("button", { name: "Parámetros avanzados" }));
  const lists = form.getByRole("textbox", { name: "lists" });
  expect(lists).toHaveValue("20");
  await user.clear(lists);
  expect(form.getByText(/número entero entre 1 y 32768/)).toBeInTheDocument();
  expect(form.getByRole("button", { name: "Crear índice" })).toBeDisabled();
  await user.type(lists, "50");
  const name = form.getByRole("textbox", { name: "Nombre" });
  await user.clear(name);
  await user.type(name, "mi_indice");
  await submit();
  await waitFor(() => expect(db.createVectorIndex).toHaveBeenCalledOnce());
  expect(vi.mocked(db.createVectorIndex).mock.calls[0][0]).toMatchObject({
    name: "mi_indice",
    method: "ivfflat",
    stored_as: "vector",
    m: null,
    ef_construction: null,
    lists: 50,
  });
});

it("al cambiar la distancia explica la nueva y sugiere otro nombre", async () => {
  const { dialog, user } = await openForm();
  const form = within(dialog);
  await user.click(form.getByRole("combobox", { name: "Distancia" }));
  await user.click(await screen.findByRole("option", { name: "Euclidiana (L2)" }));
  expect(form.getByText(/Distancia en línea recta/)).toBeInTheDocument();
  expect(form.getByRole("textbox", { name: "Nombre" })).toHaveValue(
    "documentos_embedding_hnsw_l2_idx",
  );
  await waitFor(() =>
    expect(vi.mocked(db.vectorIndexSql).mock.lastCall![0]).toMatchObject({ metric: "l2" }),
  );
});

it("si el motor rechaza lo elegido, lo dice y no crea nada", async () => {
  vi.mocked(db.vectorIndexSql).mockRejectedValue("Ya existe un índice con ese nombre.");
  const { submit } = await openForm();
  expect(await screen.findByText("Ya existe un índice con ese nombre.")).toBeInTheDocument();
  await submit();
  expect(await screen.findAllByText("Ya existe un índice con ese nombre.")).toHaveLength(1);
  expect(db.createVectorIndex).not.toHaveBeenCalled();
});

it("muestra el avance, que sigue a la vista al cerrar el diálogo, y se puede cancelar", async () => {
  const creation = hold();
  const { submit, user } = await openForm();
  vi.mocked(db.vectorIndexProgress).mockResolvedValue({ index: null, phase: "Cargando filas", percent: 41.7 });
  await submit();
  const bar = await screen.findByRole("progressbar");
  expect(bar).toHaveAttribute("aria-valuenow", "41");
  expect(screen.getByText(/Cargando filas · 41 % de esta etapa/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Seguir en segundo plano" }));

  const section = within(screen.getByRole("region", { name: "Índices" }));
  expect(section.getByRole("progressbar")).toBeInTheDocument();
  expect(section.getByRole("button", { name: "Crear índice" })).toBeDisabled();
  vi.mocked(db.vectorIndexProgress).mockResolvedValue({ index: null, phase: "Cargando filas", percent: 80 });
  await waitFor(
    () => expect(section.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "80"),
    { timeout: 2500 },
  );

  await user.click(section.getByRole("button", { name: "Cancelar creación" }));
  expect(db.cancel).toHaveBeenCalledWith(vi.mocked(db.createVectorIndex).mock.calls[0][1]);
  vi.mocked(db.vectorIndexProgress).mockResolvedValue(null);
  creation.reject("Consulta cancelada.");
  expect(await section.findByText("Se canceló la creación del índice.")).toBeInTheDocument();
  expect(section.queryByRole("alert")).not.toBeInTheDocument();
  expect(section.queryByRole("progressbar")).not.toBeInTheDocument();
});

it("si falla con el diálogo abierto, conserva lo elegido", async () => {
  vi.mocked(db.createVectorIndex).mockRejectedValue("No hay memoria suficiente.");
  const { user, submit, dialog } = await openForm();
  await user.click(within(dialog).getByRole("radio", { name: "ivfflat" }));
  await submit();
  expect(await screen.findByText(/No hay memoria suficiente/)).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "ivfflat" })).toBeChecked();
});

it("cerrar la pestaña no corta la creación: avisa al terminar y al volver se puede cancelar", async () => {
  const creation = hold();
  const first = await openForm();
  vi.mocked(db.vectorIndexProgress).mockResolvedValue({ index: null, phase: "Cargando filas", percent: null });
  await first.submit();
  await screen.findByText(/Cargando filas/);
  const [, runId] = vi.mocked(db.createVectorIndex).mock.calls[0];
  first.unmount();
  expect(db.cancel).not.toHaveBeenCalled();

  const second = open();
  await second.user.click(await screen.findByRole("button", { name: "Cancelar creación" }));
  expect(db.cancel).toHaveBeenCalledWith(runId);
  vi.mocked(db.vectorIndexProgress).mockResolvedValue(null);
  vi.mocked(db.vectorIndexes).mockResolvedValue({ ...INDEXES, indexes: [INDEX] });
  creation.resolve();
  expect(await screen.findByText(INDEX.name, {}, { timeout: 2500 })).toBeInTheDocument();
  expect(first.onStructureChanged).toHaveBeenCalledOnce();
});

it("lo que se crea en una base no aparece en otra con la misma tabla", async () => {
  const creation = hold();
  const first = await openForm();
  await first.submit();
  await waitFor(() => expect(db.createVectorIndex).toHaveBeenCalled());
  first.unmount();

  const other = open("development", "otra");
  expect(await screen.findByRole("button", { name: "Crear índice" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Cancelar creación" })).not.toBeInTheDocument();
  other.unmount();
  creation.resolve();
  await waitFor(() => expect(first.onStructureChanged).toHaveBeenCalledOnce());
});

it("si terminó justo al volver a abrir la pestaña, no queda como si siguiera", async () => {
  const creation = hold();
  const first = await openForm();
  await first.submit();
  await waitFor(() => expect(db.createVectorIndex).toHaveBeenCalled());
  first.unmount();

  let answer!: (progress: null) => void;
  vi.mocked(db.vectorIndexProgress).mockReturnValueOnce(new Promise((yes) => (answer = yes)));
  open();
  expect(await screen.findByRole("button", { name: "Cancelar creación" })).toBeInTheDocument();
  vi.mocked(db.vectorIndexes).mockResolvedValue({ ...INDEXES, indexes: [INDEX] });
  creation.resolve();
  await waitFor(() => expect(first.onStructureChanged).toHaveBeenCalledOnce());
  answer(null);
  // Y vuelve a leer los índices: los que leyó al abrir eran de antes.
  expect(await screen.findByText(INDEX.name)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Cancelar creación" })).not.toBeInTheDocument();
});

it("no trata como roto al índice que está creando otro", async () => {
  vi.mocked(db.vectorIndexProgress).mockResolvedValue({
    index: INDEX.name,
    phase: "Cargando filas",
    percent: 10,
  });
  vi.mocked(db.vectorIndexes).mockResolvedValue({
    ...INDEXES,
    indexes: [{ ...INDEX, valid: false }],
  });
  open();
  expect(await screen.findByText(/Se está creando un índice en esta tabla, pero no desde acá/)).toBeInTheDocument();
  expect(screen.getByText("Se está creando.")).toBeInTheDocument();
  expect(screen.queryByText(/Está todo bien/)).not.toBeInTheDocument();
  expect(screen.queryByText(/quedó a medio crear/i)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Cancelar creación" })).not.toBeInTheDocument();
});

it("mientras se crea uno, el que había quedado a medio crear se puede borrar", async () => {
  vi.mocked(db.vectorIndexProgress).mockResolvedValue({
    index: "nuevo_creando_0a1b2c3d4e5f",
    phase: "Cargando filas",
    percent: 10,
  });
  vi.mocked(db.vectorIndexes).mockResolvedValue({
    ...INDEXES,
    indexes: [
      { ...INDEX, name: "nuevo_creando_0a1b2c3d4e5f", valid: false },
      { ...INDEX, name: "roto", valid: false },
    ],
  });
  open();
  expect(await screen.findByText(/quedó a medio crear/i)).toBeInTheDocument();
  expect(screen.getByText("Se está creando.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Borrar: roto" })).toBeEnabled();
  expect(screen.getByRole("button", { name: /^Borrar: nuevo_creando/ })).toBeDisabled();
});

it("si se cierra mientras espera el SQL, corta esa lectura", async () => {
  const { user, dialog } = await openForm();
  await screen.findByText(SQL);
  vi.mocked(db.vectorIndexSql).mockReturnValue(new Promise(() => {}));
  await user.click(within(dialog).getByRole("radio", { name: /ivfflat/ }));
  await waitFor(() => expect(db.vectorIndexSql).toHaveBeenCalledTimes(2));
  const [, runId] = vi.mocked(db.vectorIndexSql).mock.lastCall!;
  expect(db.cancel).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
  await waitFor(() => expect(db.cancel).toHaveBeenCalledWith(runId));
});
