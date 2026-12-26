\set ON_ERROR_STOP on
CREATE SCHEMA extensions; CREATE EXTENSION vector SCHEMA extensions;
CREATE TABLE notas (id int PRIMARY KEY, texto text, embedding extensions.vector(16));
SELECT setseed(0.1);
INSERT INTO notas SELECT n, 'nota ' || n, (SELECT array_agg((random() - 0.5)::real) FROM generate_series(1, 16) WHERE n > 0)::extensions.vector FROM generate_series(1, 1000) n;
CREATE INDEX notas_idx ON notas USING hnsw (embedding extensions.vector_cosine_ops);
ANALYZE;
