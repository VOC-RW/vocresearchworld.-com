
-- VOC Research World
-- Replay-protected publication notification retry scheduler.
-- REVIEW ONLY: do not execute without explicit approval.

BEGIN;

-- ============================================================
-- 1. INSTALL PG_CRON
-- ============================================================

CREATE EXTENSION IF NOT EXISTS pg_cron
WITH SCHEMA pg_catalog;

GRANT USAGE ON SCHEMA cron TO postgres;

GRANT ALL PRIVILEGES
ON ALL TABLES IN SCHEMA cron
TO postgres;

-- ============================================================
-- 2. VERIFY REQUIRED COMPONENTS AND SCHEDULE THE WORKER
-- ============================================================

DO $migration$
DECLARE
  v_retry_secret text;
BEGIN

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

  IF pg_catalog.to_regprocedure(
    'extensions.hmac(bytea,bytea,text)'
  ) IS NULL
  THEN
    RAISE EXCEPTION
      'Required HMAC function is unavailable';
  END IF;

  IF pg_catalog.to_regprocedure(
    'net.http_post(text,jsonb,jsonb,jsonb,integer)'
  ) IS NULL
  THEN
    RAISE EXCEPTION
      'Required net.http_post function is unavailable';
  END IF;

  IF pg_catalog.to_regprocedure(
    'public.consume_publication_notification_retry_nonce(uuid)'
  ) IS NULL
  THEN
    RAISE EXCEPTION
      'Required nonce consumption function is unavailable';
  END IF;

  PERFORM cron.schedule(
    'voc-publication-notification-retry',
    '*/5 * * * *',

    $job$
    DO $worker$
    DECLARE
      v_secret text;
      v_timestamp text;
      v_request_id text;
      v_signature text;
      v_signed_payload text;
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

      -- Create a fresh request ID for every scheduler invocation.
      v_request_id :=
        pg_catalog.gen_random_uuid()::text;

      v_timestamp :=
        pg_catalog.floor(
          EXTRACT(
            EPOCH FROM pg_catalog.clock_timestamp()
          )
        )::bigint::text;

      -- Canonical payload must match the Edge Function exactly.
      v_signed_payload :=
        'POST'
        || E'\n'
        || '/functions/v1/publication-notification-retry'
        || E'\n'
        || v_timestamp
        || E'\n'
        || v_request_id;

      v_signature :=
        pg_catalog.encode(
          extensions.hmac(
            pg_catalog.convert_to(
              v_signed_payload,
              'UTF8'
            ),
            pg_catalog.convert_to(
              v_secret,
              'UTF8'
            ),
            'sha256'
          ),
          'hex'
        );

      PERFORM net.http_post(
        url :=
          'https://wngsqgjkendxqmlgwvjy.supabase.co/functions/v1/publication-notification-retry',

        headers := pg_catalog.jsonb_build_object(
          'Content-Type',
          'application/json',
          'x-voc-retry-timestamp',
          v_timestamp,
          'x-voc-retry-id',
          v_request_id,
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
