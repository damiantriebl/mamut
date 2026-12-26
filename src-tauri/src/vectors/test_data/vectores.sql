\set ON_ERROR_STOP on
SELECT setseed(0.42);
CREATE EXTENSION vector;

-- Normal aproximada, sin depender de tablefunc.
CREATE FUNCTION ruido() RETURNS float8 LANGUAGE sql VOLATILE AS
$$ SELECT sqrt(-2 * ln(1 - random())) * cos(2 * pi() * random()) $$;

-- 8 grupos conocidos en 384 dimensiones.
CREATE TABLE centros AS
SELECT g AS grupo, d, ruido() AS valor FROM generate_series(1, 8) g, generate_series(1, 384) d;
CREATE TABLE documentos (
  id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  titulo text NOT NULL, categoria text NOT NULL, puntaje numeric(6,2), creado timestamptz NOT NULL DEFAULT now(),
  embedding vector(384));
INSERT INTO documentos (titulo, categoria, puntaje, embedding)
SELECT 'Documento ' || n,
       (ARRAY['facturación','soporte','ventas','legal','logística','recursos humanos','producto','seguridad'])[1 + n % 8],
       round((random() * 100)::numeric, 2),
       l2_normalize((SELECT array_agg((c.valor + 0.6 * ruido())::real ORDER BY c.d) FROM centros c WHERE c.grupo = 1 + n % 8 AND n > 0)::vector(384))
FROM generate_series(1, 20000) n;
-- 312 nulos (ids 1..312), 4 en cero (313..316), 100 copias exactas del 1000 (401..500).
UPDATE documentos SET embedding = NULL WHERE id <= 312;
UPDATE documentos SET embedding = array_fill(0::real, ARRAY[384])::vector WHERE id BETWEEN 313 AND 316;
UPDATE documentos SET embedding = (SELECT embedding FROM documentos WHERE id = 1000) WHERE id BETWEEN 401 AND 500;
VACUUM ANALYZE documentos;

-- Chica y calculable a mano.
CREATE TABLE puntos (id int PRIMARY KEY, nombre text, v vector(3));
INSERT INTO puntos VALUES (1,'x','[1,0,0]'),(2,'y','[0,1,0]'),(3,'z','[0,0,1]'),(4,'casi x','[0.9,0.1,0]'),(5,'x doble','[2,0,0]'),(6,'cero','[0,0,0]'),(7,'nulo',NULL);
CREATE VIEW puntos_vista AS SELECT * FROM puntos;

-- Como la crea LangChain: sin dimensión, con dos modelos mezclados.
CREATE TABLE mezclada (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), documento text, embedding vector);
INSERT INTO mezclada (documento, embedding)
SELECT 'fragmento ' || n, (SELECT array_agg(ruido()::real) FROM generate_series(1, CASE WHEN n % 10 = 0 THEN 8 ELSE 16 END) WHERE n > 0)::vector
FROM generate_series(1, 1000) n;

CREATE TABLE grandes (id int PRIMARY KEY, titulo text, embedding vector(3072));
INSERT INTO grandes SELECT n, 'grande ' || n, (SELECT array_agg(ruido()::real) FROM generate_series(1, 3072) WHERE n > 0)::vector FROM generate_series(1, 400) n;

CREATE TABLE medias (id int PRIMARY KEY, embedding halfvec(64));
INSERT INTO medias SELECT n, (SELECT array_agg(ruido()::real) FROM generate_series(1, 64) WHERE n > 0)::vector::halfvec FROM generate_series(1, 1000) n;
CREATE TABLE ralas (id int PRIMARY KEY, embedding sparsevec(1000));
INSERT INTO ralas SELECT n, (SELECT ('{' || string_agg(i || ':' || round(ruido()::numeric, 4), ',' ORDER BY i) || '}/1000') FROM (SELECT DISTINCT 1 + floor(random() * 1000)::int AS i FROM generate_series(1, 20) WHERE n > 0) x)::sparsevec FROM generate_series(1, 1000) n;
CREATE TABLE binarias (id int PRIMARY KEY, huella bit(64));
INSERT INTO binarias SELECT n, (random() * 9e18)::bigint::bit(64) FROM generate_series(1, 1000) n;

CREATE TABLE sin_clave (texto text, embedding vector(16));
INSERT INTO sin_clave SELECT 'fila ' || n, (SELECT array_agg(ruido()::real) FROM generate_series(1, 16) WHERE n > 0)::vector FROM generate_series(1, 500) n;
CREATE TABLE vacia (id int PRIMARY KEY, embedding vector(16));
CREATE TABLE "Raro ""nombre""" ("Id X" int, "otra parte" text, "Mi Vector" vector(4), PRIMARY KEY ("Id X", "otra parte"));
INSERT INTO "Raro ""nombre""" SELECT n, 'p''' || n, ARRAY[random(), random(), random(), random()]::real[]::vector FROM generate_series(1, 50) n;
DROP TABLE centros;
ANALYZE;
