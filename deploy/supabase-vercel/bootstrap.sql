BEGIN;

DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'affine_app') THEN
    CREATE ROLE affine_app LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'affine_worker') THEN
    CREATE ROLE affine_worker LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'affine_web') THEN
    CREATE ROLE affine_web LOGIN;
  END IF;
  GRANT affine_app TO affine_web, affine_worker;
  EXECUTE format(
    'ALTER ROLE affine_app IN DATABASE %I SET search_path TO affine, extensions',
    current_database()
  );
  EXECUTE format(
    'ALTER ROLE affine_worker IN DATABASE %I SET search_path TO affine, extensions',
    current_database()
  );
  EXECUTE format(
    'ALTER ROLE affine_web IN DATABASE %I SET search_path TO affine, extensions',
    current_database()
  );
END
$role$;

CREATE SCHEMA IF NOT EXISTS affine;
REVOKE ALL ON SCHEMA affine FROM PUBLIC, anon, authenticated;
GRANT USAGE, CREATE ON SCHEMA affine TO affine_app;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA affine;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA affine;

DO $bootstrap$
DECLARE
  vector_schema name;
  crypto_schema name;
BEGIN
  SELECT extnamespace::regnamespace::text INTO vector_schema
    FROM pg_extension WHERE extname = 'vector';
  IF vector_schema <> 'affine' THEN
    RAISE EXCEPTION 'AFFiNE migrations need pgvector in the affine schema. Use a dedicated project where vector can be installed in affine.';
  END IF;

  SELECT extnamespace::regnamespace::text INTO crypto_schema
    FROM pg_extension WHERE extname = 'pgcrypto';

  -- Prisma runs the upstream access-token migration with only affine on its search path.
  IF crypto_schema <> 'affine' THEN
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO affine_app', crypto_schema);
    EXECUTE format(
      'CREATE OR REPLACE FUNCTION affine.digest(text, text) RETURNS bytea
       LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS %L',
      format('SELECT %I.digest($1, $2)', crypto_schema)
    );
  END IF;
END
$bootstrap$;

COMMIT;
