import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { db } from "@/services/database";
import { renderApp } from "@/test/render";
import type { VectorQuality } from "@/types/vectors";
import { HealthView, type HealthViewProps } from "./HealthView";
import { COLUMN, INDEX, INDEXES, QUALITY, REPORT } from "./testData";

vi.mock("@/services/database");

const TARGET = { table: COLUMN.table, column: COLUMN.column };

/** Una respuesta que llega cuando la prueba quiere. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.mocked(db.vectorQuality).mockResolvedValue(QUALITY);
  vi.mocked(db.vectorIndexes).mockResolvedValue({ ...INDEXES, indexes: [INDEX] });
  vi.mocked(db.vectorIndexProgress).mockResolvedValue(null);
  vi.mocked(db.vectorRecall).mockResolvedValue(REPORT);
  vi.mocked(db.dropIndex).mockResolvedValue();
  vi.mocked(db.cancel).mockResolvedValue();
});

function open(extra: Partial<HealthViewProps> = {}) {
  const props: HealthViewProps = {
    connectionKey: "local",
    column: COLUMN,
    extensionVersion: "1.0.0",
    environment: "development",
    refreshKey: 0,
    onOpenRow: vi.fn(),
    onOpenQuery: vi.fn(),
    onStructureChanged: vi.fn(),
    ...extra,
  };
  const view = renderApp(<HealthView {...props} />);
  return {
    ...view,
    ...props,
    update: (next: Partial<HealthViewProps>) =>
      view.rerender(<HealthView {...props} {...next} />),
  };
}

const section = (name: string) => screen.findByRole("region", { name });

it("analiza al abrir y, si está todo bien, lo dice", async () => {
  open();
  expect(await screen.findByText(/Está todo bien/)).toBeInTheDocument();
  expect(db.vectorQuality).toHaveBeenCalledExactlyOnceWith(TARGET, expect.any(String));
  expect(screen.getByText(/^Todos miden 1: están normalizados/)).toBeInTheDocument();
});

it("no dice que está todo bien si falta mirar algo", async () => {
  vi.mocked(db.vectorIndexes).mockRejectedValueOnce("sin red");
  const { user } = open();
  expect(await screen.findByText(/sin red/)).toBeInTheDocument();
  await screen.findByText("Filas en la tabla");
  expect(screen.queryByText(/Está todo bien/)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Reintentar" }));
  expect(await screen.findByText(/Está todo bien/)).toBeInTheDocument();
});

it("si la tabla está trabada, leer los índices se puede cancelar", async () => {
  const reading = deferred<never>();
  vi.mocked(db.vectorIndexes).mockReturnValueOnce(reading.promise);
  const { user } = open();
  const indexes = within(await section("Índices"));
  await user.click(indexes.getByRole("button", { name: "Cancelar" }));
  const [target, runId] = vi.mocked(db.vectorIndexes).mock.lastCall!;
  expect(target).toEqual(TARGET);
  expect(db.cancel).toHaveBeenCalledExactlyOnceWith(runId);
  reading.reject("Consulta cancelada.");
  await user.click(await indexes.findByRole("button", { name: "Reintentar" }));
  expect(await indexes.findByText(INDEX.name)).toBeInTheDocument();
});

it("al cerrar la vista corta la lectura de los índices", async () => {
  vi.mocked(db.vectorIndexes).mockReturnValueOnce(new Promise(() => {}));
  const { unmount } = open();
  await screen.findByText("Filas en la tabla");
  expect(db.cancel).not.toHaveBeenCalled();
  unmount();
  const [, runId] = vi.mocked(db.vectorIndexes).mock.lastCall!;
  expect(db.cancel).toHaveBeenCalledExactlyOnceWith(runId);
});

it("muestra los números, los repetidos que se pueden abrir y las normas", async () => {
  const quality: VectorQuality = {
    ...QUALITY,
    nulls: 312,
    zeros: 4,
    duplicates: {
      extra_rows: 105,
      groups: [
        { rows: 101, key: { id: 1000 } },
        { rows: 5, key: { tableoid: 16500, ctid: "(3,1)" } },
        { rows: 2, key: null },
      ],
    },
    norms: {
      min: 2,
      max: 6,
      mean: 4,
      normalized: false,
      histogram: [
        { from: 2, to: 4, rows: 7 },
        { from: 4, to: 6, rows: 19_677 },
      ],
    },
  };
  vi.mocked(db.vectorQuality).mockResolvedValue(quality);
  const { user, onOpenRow } = open();
  const data = await section("Datos");
  expect(await within(data).findByText("312")).toHaveTextContent("3121,6 %");
  expect(within(data).getByText(/Miden entre 2 y 6, con un promedio de 4/)).toBeInTheDocument();
  expect(within(data).getAllByRole("listitem")).toHaveLength(3);
  expect(within(data).getAllByRole("button", { name: /^Abrir/ })).toHaveLength(1);
  await user.click(within(data).getByRole("button", { name: "Abrir id 1000" }));
  expect(onOpenRow).toHaveBeenCalledExactlyOnceWith({ id: 1000 });

  // El gráfico se recorre con el teclado y sus números están en una tabla.
  const chart = within(data).getByRole("img", { name: /Cantidad de vectores según cuánto miden/ });
  chart.focus();
  await user.keyboard("{ArrowRight}{ArrowRight}");
  expect(within(data).getByRole("status")).toHaveTextContent("19.677 vectores de 4 a 6");
  expect(within(data).getByRole("cell", { name: "19.677", hidden: true })).toBeInTheDocument();
});

it("dice que es una muestra y no la extiende a toda la tabla", async () => {
  vi.mocked(db.vectorQuality).mockResolvedValue({
    ...QUALITY,
    total: 1_200_000,
    analyzed: 50_000,
    sampled: true,
    duplicates: { extra_rows: 10, groups: [] },
  });
  open();
  expect(await screen.findByText(/una muestra al azar de 50\.000 filas/)).toBeInTheDocument();
  expect(screen.getByText(/En la tabla entera puede haber otras/)).toBeInTheDocument();
  expect(screen.getByText("1.200.000")).toBeInTheDocument();
});

it("cancelar el análisis no es una falla, y se puede volver a empezar", async () => {
  const slow = deferred<VectorQuality>();
  vi.mocked(db.vectorQuality).mockReturnValueOnce(slow.promise);
  const { user } = open();
  await user.click(await screen.findByRole("button", { name: "Cancelar análisis" }));
  expect(db.cancel).toHaveBeenCalledWith(vi.mocked(db.vectorQuality).mock.calls[0][1]);
  slow.reject("Consulta cancelada.");
  expect(await screen.findByText("Cancelaste el análisis.")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Analizar" }));
  expect(await screen.findByText(/Está todo bien/)).toBeInTheDocument();
});

it("muestra por qué falló el análisis o su cancelación", async () => {
  const slow = deferred<VectorQuality>();
  vi.mocked(db.vectorQuality).mockReturnValueOnce(slow.promise);
  vi.mocked(db.cancel).mockRejectedValueOnce("el servidor no responde");
  const { user } = open();
  await user.click(await screen.findByRole("button", { name: "Cancelar análisis" }));
  expect(await screen.findByText(/el servidor no responde/)).toBeInTheDocument();
  slow.reject("permiso denegado");
  expect(await screen.findByText(/permiso denegado/)).toBeInTheDocument();
  expect(screen.queryByText(/el servidor no responde/)).not.toBeInTheDocument();
});

it("al cerrar la pestaña corta el análisis", async () => {
  vi.mocked(db.vectorQuality).mockReturnValueOnce(new Promise(() => {}));
  const { unmount } = open();
  await screen.findByRole("button", { name: "Cancelar análisis" });
  unmount();
  expect(db.cancel).toHaveBeenCalledWith(vi.mocked(db.vectorQuality).mock.calls[0][1]);
});

it("si cambia la base relee los índices y avisa que los datos pueden ser otros", async () => {
  const { update, user } = open();
  await screen.findByText(/Está todo bien/);
  update({ refreshKey: 1, column: { ...COLUMN, row_count: 20_500 } });
  expect(await screen.findByText(/La base cambió después de este análisis/)).toBeInTheDocument();
  expect(db.vectorIndexes).toHaveBeenCalledTimes(2);
  expect(db.vectorQuality).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Analizar de nuevo" }));
  await waitFor(() =>
    expect(screen.queryByText(/La base cambió después de este análisis/)).not.toBeInTheDocument(),
  );
});

it("de una columna de bits solo mira los índices", async () => {
  const bits = {
    ...INDEXES,
    indexes: [{ ...INDEX, metric: "hamming" as const, stored_as: "bit" as const }],
  };
  vi.mocked(db.vectorIndexes).mockResolvedValue(bits);
  open({ column: { ...COLUMN, type: "bit", dimensions: 64 } });
  expect(await screen.findByText("hnsw · Hamming")).toBeInTheDocument();
  expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-labelledby"))).toHaveLength(2);
  expect(screen.queryByRole("region", { name: "Datos" })).not.toBeInTheDocument();
  expect(db.vectorQuality).not.toHaveBeenCalled();
});

it("en una vista explica por qué no hay índices", async () => {
  const note = "Es una vista: el índice va en la tabla de origen.";
  vi.mocked(db.vectorIndexes).mockResolvedValue({ ...INDEXES, options: [], note });
  open({ column: { ...COLUMN, relation: "view" } });
  expect(await screen.findByText(note)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Crear índice" })).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Aciertos del índice" })).not.toBeInTheDocument();
  expect(db.vectorIndexProgress).not.toHaveBeenCalled();
});

it("cuenta cómo es cada índice y abre su definición", async () => {
  vi.mocked(db.vectorIndexes).mockResolvedValue({
    ...INDEXES,
    indexes: [
      { ...INDEX, stored_as: "halfvec", m: null, predicate: "vector_dims(embedding) = 16" },
      { ...INDEX, name: "roto", valid: false, scans: 0 },
    ],
  });
  const { user, onOpenQuery } = open();
  expect(await screen.findByText("hnsw · Coseno · guardado como halfvec")).toBeInTheDocument();
  expect(
    screen.getByText("m 16 (por defecto) · ef_construction 64 · 40 MB · se usó 1.240 veces"),
  ).toBeInTheDocument();
  expect(screen.getByText("vector_dims(embedding) = 16")).toBeInTheDocument();
  expect(screen.getByText(/Quedó a medio crear: ninguna búsqueda lo usa/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Medir aciertos: roto" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: `Ver definición: ${INDEX.name}` }));
  expect(onOpenQuery).toHaveBeenCalledWith(`${INDEX.definition};`, INDEX.name);
});

it("borra un índice solo si se confirma, también en desarrollo", async () => {
  const { user, onStructureChanged, update } = open();
  await screen.findByText(/Está todo bien/);
  const drop = screen.getByRole("button", { name: `Borrar: ${INDEX.name}` });
  await user.click(drop);
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent(INDEX.definition);
  await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
  expect(db.dropIndex).not.toHaveBeenCalled();

  vi.mocked(db.vectorIndexes).mockResolvedValue({ ...INDEXES, indexes: [] });
  await user.click(drop);
  await user.click(await screen.findByRole("button", { name: "Borrar índice" }));
  expect(db.dropIndex).toHaveBeenCalledExactlyOnceWith("public", INDEX.name);
  await waitFor(() => expect(onStructureChanged).toHaveBeenCalledOnce());
  update({ refreshKey: 1 });
  expect(await screen.findByText(/No hay índice y la tabla es grande/)).toBeInTheDocument();
  // El cambio es de acá y no tocó los datos.
  expect(screen.queryByText(/La base cambió/)).not.toBeInTheDocument();
});

it("si no se puede borrar, dice por qué junto a los índices", async () => {
  vi.mocked(db.dropIndex).mockRejectedValue("must be owner of index");
  const { user, onStructureChanged } = open();
  await user.click(await screen.findByRole("button", { name: `Borrar: ${INDEX.name}` }));
  await user.click(await screen.findByRole("button", { name: "Borrar índice" }));
  expect(within(await section("Índices")).getByRole("alert")).toHaveTextContent(
    "must be owner of index",
  );
  expect(onStructureChanged).not.toHaveBeenCalled();
});

it("mide los aciertos, recomienda un valor y copia el SET", async () => {
  const { user } = open();
  await screen.findByText(/Está todo bien/);
  expect(db.vectorRecall).not.toHaveBeenCalled();
  // Desde el índice lleva a la medición, donde se avisa cuánto cuesta antes de empezar.
  await user.click(screen.getByRole("button", { name: `Medir aciertos: ${INDEX.name}` }));
  const measure = screen.getByRole("button", { name: "Medir aciertos" });
  expect(measure).toHaveFocus();
  expect(screen.getByText(/recorre la tabla entera \(20\.000 filas\)/)).toBeInTheDocument();
  await user.click(measure);
  expect(db.vectorRecall).toHaveBeenCalledWith(
    {
      target: TARGET,
      index_schema: "public",
      index_name: INDEX.name,
      k: 10,
      queries: 20,
      values: [20, 40, 100, 200, 400],
    },
    expect.any(String),
  );
  expect(
    await screen.findByText(/^Con 100 acierta el 99 % y tarda 5,8 ms\. Hoy se usa 40/),
  ).toBeInTheDocument();
  expect(screen.getByRole("row", { name: /^40 91\s% 2,1 ms el de hoy$/ })).toBeInTheDocument();
  expect(screen.getByRole("row", { name: /^100 99\s% 5,8 ms recomendado$/ })).toBeInTheDocument();
  expect(screen.getByRole("row", { name: /^sin índice 100\s% 48 ms/ })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Copiar el SET" }));
  expect(await navigator.clipboard.readText()).toBe("SET hnsw.ef_search = 100;");
});

it("un índice recreado con el mismo nombre no se lleva el foco", async () => {
  const { user, update } = open();
  await screen.findByText(/Está todo bien/);
  await user.click(screen.getByRole("button", { name: `Medir aciertos: ${INDEX.name}` }));
  expect(screen.getByRole("button", { name: "Medir aciertos" })).toHaveFocus();
  vi.mocked(db.vectorIndexes).mockResolvedValue({ ...INDEXES, indexes: [] });
  update({ refreshKey: 1 });
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Medir aciertos" })).not.toBeInTheDocument(),
  );
  vi.mocked(db.vectorIndexes).mockResolvedValue({ ...INDEXES, indexes: [INDEX] });
  update({ refreshKey: 2 });
  expect(await screen.findByRole("button", { name: "Medir aciertos" })).not.toHaveFocus();
});

it("con varios índices mide el elegido", async () => {
  const other = { ...INDEX, name: "otro_idx", method: "ivfflat" as const, lists: 16 };
  vi.mocked(db.vectorIndexes).mockResolvedValue({ ...INDEXES, indexes: [INDEX, other] });
  const { user } = open();
  await user.click(await screen.findByRole("combobox", { name: "Índice" }));
  await user.click(await screen.findByRole("option", { name: "otro_idx" }));
  await user.click(screen.getByRole("button", { name: "Medir aciertos" }));
  expect(vi.mocked(db.vectorRecall).mock.calls[0][0]).toMatchObject({
    index_name: "otro_idx",
    values: [1, 4, 5, 10],
  });
});

it("la medición se cancela sin mostrarse como falla, y una falla se explica", async () => {
  const slow = deferred<typeof REPORT>();
  vi.mocked(db.vectorRecall).mockReturnValueOnce(slow.promise);
  const { user } = open();
  await user.click(await screen.findByRole("button", { name: "Medir aciertos" }));
  await user.click(screen.getByRole("button", { name: "Cancelar medición" }));
  expect(db.cancel).toHaveBeenCalledWith(vi.mocked(db.vectorRecall).mock.calls[0][1]);
  slow.reject("Consulta cancelada.");
  expect(await screen.findByText("Cancelaste la medición.")).toBeInTheDocument();
  vi.mocked(db.vectorRecall).mockRejectedValueOnce("Postgres no usó el índice.");
  await user.click(screen.getByRole("button", { name: "Medir aciertos" }));
  expect(await screen.findByText(/Postgres no usó el índice/)).toBeInTheDocument();
});
