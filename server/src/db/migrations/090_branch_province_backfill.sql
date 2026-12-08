-- Staging backfill. A shop that already stated its province on the
-- setup address gets that province on the branch, when the branch has
-- none. Live has no single 'staging' row in db_environment, so this
-- updates nothing there. A province is never invented.

DO $$
BEGIN
  IF to_regclass('public.db_environment') IS NULL THEN
    RETURN;
  END IF;
  IF (SELECT count(*) FROM db_environment) IS DISTINCT FROM 1 THEN
    RETURN;
  END IF;
  IF (SELECT environment FROM db_environment LIMIT 1) IS DISTINCT FROM 'staging' THEN
    RETURN;
  END IF;

  UPDATE branches AS b
     SET province = left(btrim(src.region), 40)
    FROM (
      SELECT br.id,
             btrim(t.setup #>> '{address,region}') AS region
        FROM branches br
        JOIN tenants t ON t.id = br.tenant_id
       WHERE br.province IS NULL
         AND t.setup #>> '{address,region}' IS NOT NULL
    ) AS src
   WHERE b.id = src.id
     AND src.region IS NOT NULL
     AND char_length(src.region) BETWEEN 1 AND 40
     AND src.region ~ '^[[:alpha:]][[:alpha:] .''-]{0,39}$';
END $$;
