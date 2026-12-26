import { expect, it } from "vitest";
import type { RecallReport } from "@/types/vectors";
import { advise, valuesToTry } from "./recall";
import { INDEX, REPORT } from "./testData";

const IVFFLAT = { ...INDEX, method: "ivfflat" as const, m: null, ef_construction: null, lists: 100 };
const plain = (text: string) => text.replace(/\s/g, " ");
const recalls = (...values: number[]): RecallReport["points"] =>
  REPORT.points.map((p, i) => ({ ...p, recall: values[i] }));

it("prueba los valores habituales y el que está en uso", () => {
  expect(valuesToTry(INDEX, null)).toEqual([20, 40, 100, 200, 400]);
  expect(valuesToTry(INDEX, 80)).toEqual([20, 40, 80, 100, 200, 400]);
  expect(valuesToTry(INDEX, 40)).toEqual([20, 40, 100, 200, 400]);
});

it("en ivfflat no llega a mirar todas las listas, e incluye lo que usa pgvector solo", () => {
  expect(valuesToTry(IVFFLAT, null)).toEqual([1, 5, 10, 20, 50]);
  expect(valuesToTry({ ...IVFFLAT, lists: 16 }, null)).toEqual([1, 4, 5, 10]);
  expect(valuesToTry({ ...IVFFLAT, lists: 1 }, null)).toEqual([1]);
});

it("recomienda el menor valor que llega al 95 % y lo compara con el de hoy", () => {
  const advice = advise(REPORT, INDEX);
  expect(plain(advice.text)).toBe(
    "Con 100 acierta el 99 % y tarda 5,8 ms. Hoy se usa 40, que acierta el 91 %.",
  );
  expect(advice).toMatchObject({ value: 100, sql: "SET hnsw.ef_search = 100;" });
});

it("lo que se muestra como 95 % llega, y lo que se muestra como 94,9 % no", () => {
  const advise40 = (recall: number) =>
    advise({ ...REPORT, points: recalls(0.5, recall, 0.98, 1, 1) }, INDEX);
  expect(advise40(0.9496)).toMatchObject({ value: 40, sql: null });
  expect(plain(advise40(0.9496).text)).toContain("acierta el 95 %");
  expect(advise40(0.9494).value).toBe(100);
  expect(plain(advise40(0.9494).text)).toContain("Hoy se usa 40, que acierta el 94,9 %.");
});

it("si el valor de hoy alcanza no pide cambios, y ofrece uno más rápido si lo hay", () => {
  const same = advise({ ...REPORT, points: recalls(0.8, 0.97, 1, 1, 1) }, INDEX);
  expect(same).toMatchObject({ value: 40, sql: null });
  expect(same.text).toContain("está bien así");
  const faster = advise({ ...REPORT, points: recalls(0.96, 0.98, 1, 1, 1) }, INDEX);
  expect(faster).toMatchObject({ value: 20, sql: "SET hnsw.ef_search = 20;" });
  expect(plain(faster.text)).toContain("Si buscás más velocidad, 20 acierta el 96 %");
});

it("dice si el valor de hoy no se midió", () => {
  expect(advise({ ...REPORT, current_value: 80 }, INDEX).text).toContain(
    "Hoy se usa 80, que no se midió.",
  );
});

it("entiende el -1 de ivfflat como la raíz de las listas", () => {
  const report = {
    ...REPORT,
    parameter: "ivfflat.probes",
    current_value: -1,
    points: [
      { value: 1, recall: 0.4, average_ms: 1 },
      { value: 10, recall: 0.8, average_ms: 2 },
      { value: 50, recall: 0.96, average_ms: 6 },
    ],
  };
  expect(plain(advise(report, IVFFLAT).text)).toContain("Hoy se usa 10, que acierta el 80 %.");
});

it("si ninguno llega dice qué hacer con el índice", () => {
  const points = recalls(0.5, 0.6, 0.7, 0.8, 0.88);
  const hnsw = advise({ ...REPORT, points }, INDEX);
  expect(hnsw).toMatchObject({ value: null, sql: null });
  expect(plain(hnsw.text)).toBe(
    "Ningún valor llega al 95 %: el mejor es 400, que acierta el 88 %. Volvé a crear el índice con más conexiones: m = 32 y ef_construction = 128.",
  );
  expect(advise({ ...REPORT, points }, IVFFLAT).text).toContain("hnsw");
});

it("sin filas para medir lo dice", () => {
  expect(advise({ ...REPORT, queries: 0, points: [] }, INDEX).text).toBe(
    "No hay filas suficientes para medir.",
  );
});
