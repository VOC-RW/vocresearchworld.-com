
-- VOC Research World
-- Scheduled publication notification retry worker.
-- REVIEW ONLY: do not execute without explicit approval.

BEGIN;

-- ============================================================
-- 1. ENABLE THE SCHEDULING EXTENSION
-- ============================================================

CREATE EXTENSION IF NOT EXISTS pg_cron;


-- ============================================================
-- 2. VERIFY REQUIRED COMPONENTS AND SCHEDULE THE WORKER
-- ============================================================

DO $migration$
DECLARE
  v_retry_secret text;
BEGIN

  -- Confirm the dedicated worker secret exists in Vault.
  SELECT decrypted_secret
  INTO v_retry_secret
  FROM vault.decrypted_secrets
  WHERE name = 'voc-publication-retry-worker-secret';

  IF v_retry_secret IS NULL
     OR pg_catalog.length(v_retry_secret) < 32
  THEN
    RAISE EXCEPTION
      'Missing or invalid publication retry worker Vault secret';
  END IF;

  -- Confirm pg_net HTTP functionality is available.
  IF pg_catalog.to_regprocedure(
    'net.http_post(text,jsonb,jsonb,jsonb,integer)'
  ) IS NULL
  THEN
    RAISE EXCEPTION
      'Required net.http_post function is unavailable';
  END IF;

  -- A stable job name makes this scheduling operation repeatable.
  PERFORM cron.schedule(
    'voc-publication-notification-retry',
    '*/5 * * * *',

    $job$
    DO $worker$
    DECLARE
      v_secret text;
    BEGIN

      SELECT decrypted_secret
      INTO v_secret
      FROM vault.decrypted_secrets
      WHERE name = 'voc-publication-retry-worker-secret';

      IF v_secret IS NULL
         OR pg_catalog.length(v_secret) < 32
      THEN
        RAISE EXCEPTION
          'Publication retry worker secret unavailable';
      END IF;

      PERFORM net.http_post(
        url :=
          'https://wngsqgjkendxqmlgwvjy.supabase.co/functions/v1/publication-notification-retry',

        headers := pg_catalog.jsonb_build_object(
          'Content-Type',
          'application/json',
          'x-voc-retry-secret',
          v_secret
        ),

        body := '{}'::jsonb,

        timeout_milliseconds := 125000
      );

    END;
    $worker$;
    $job$
  );

END;
$migration$;

COMMIT;
