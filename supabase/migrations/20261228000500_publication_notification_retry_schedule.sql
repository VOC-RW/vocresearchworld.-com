-- VOC Research World
-- Timestamped HMAC-SHA256 publication notification scheduler.
-- REVIEW ONLY: do not execute without explicit approval.

BEGIN;

-- ============================================================
-- 1. ENABLE THE REQUIRED SCHEDULING EXTENSION
-- ============================================================

CREATE EXTENSION IF NOT EXISTS pg_cron;

-- ============================================================
-- 2. VERIFY REQUIRED COMPONENTS AND SCHEDULE THE WORKER
-- ============================================================

DO $migration$
DECLARE
  v_retry_secret text;
BEGIN

  -- Confirm that the dedicated secret exists in Vault.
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

  -- Confirm the required HMAC function is available.
  IF pg_catalog.to_regprocedure(
    'extensions.hmac(bytea,bytea,text)'
  ) IS NULL
  THEN
    RAISE EXCEPTION
      'Required HMAC function is unavailable';
  END IF;

  -- Confirm pg_net HTTP functionality is available.
  IF pg_catalog.to_regprocedure(
    'net.http_post(text,jsonb,jsonb,jsonb,integer)'
  ) IS NULL
  THEN
    RAISE EXCEPTION
      'Required net.http_post function is unavailable';
  END IF;

  -- Schedule the worker using a stable job name.
  -- The reusable secret is never placed in HTTP headers.

  PERFORM cron.schedule(
    'voc-publication-notification-retry',
    '*/5 * * * *',

    $job$
    DO $worker$
    DECLARE
      v_secret text;
      v_timestamp text;
      v_signature text;
    BEGIN

      -- Retrieve the secret only when the scheduled job runs.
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

      -- Generate a Unix timestamp in seconds.
            v_timestamp :=
        pg_catalog.floor(
          EXTRACT(
            EPOCH FROM pg_catalog.clock_timestamp()
          )
        )::bigint::text;

      -- Sign the timestamp using HMAC-SHA256.
      v_signature :=
        pg_catalog.encode(
          extensions.hmac(
            pg_catalog.convert_to(v_timestamp, 'UTF8'),
            pg_catalog.convert_to(v_secret, 'UTF8'),
            'sha256'
          ),
          'hex'
        );

      -- Send timestamp and signature only.
      PERFORM net.http_post(
        url :=
          'https://wngsqgjkendxqmlgwvjy.supabase.co/functions/v1/publication-notification-retry',

        headers := pg_catalog.jsonb_build_object(
          'Content-Type',
          'application/json',
          'x-voc-retry-timestamp',
          v_timestamp,
          'x-voc-retry-signature',
          v_signature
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
