
-- VOC Research World
-- Transactional publication notification outbox.
-- REVIEW ONLY: DO NOT EXECUTE IN SUPABASE YET.

BEGIN;

-- Confirm prerequisites from the earlier review migrations.
DO $check$
BEGIN
  IF pg_catalog.to_regclass(
    'private.publication_notification_events'
  ) IS NULL OR pg_catalog.to_regclass(
    'private.publication_notification_deliveries'
  ) IS NULL THEN
    RAISE EXCEPTION
      'Notification tracking tables are missing. Apply prerequisite migrations first.';
  END IF;

  IF pg_catalog.to_regprocedure(
    'extensions.hmac(bytea,bytea,text)'
  ) IS NULL THEN
    RAISE EXCEPTION
      'Required HMAC function is unavailable.';
  END IF;
END;
$check$;

-- Store the source timestamp for each durable event.
ALTER TABLE private.publication_notification_events
  ADD COLUMN IF NOT EXISTS source_updated_at timestamptz;

-- Retrieve an existing durable event by its deterministic key.
CREATE OR REPLACE FUNCTION
public.get_publication_notification_event(p_event_key text)
RETURNS TABLE (
  event_key text,
  table_name text,
  record_id uuid,
  title text,
  summary text,
  publication_url text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT
    e.event_key,
    e.table_name,
    e.record_id,
    e.title,
    e.summary,
    e.publication_url
  FROM private.publication_notification_events AS e
  WHERE e.event_key = p_event_key
    AND p_event_key ~ '^[0-9a-f]{64}$';
$function$;

REVOKE ALL ON FUNCTION
  public.get_publication_notification_event(text)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.get_publication_notification_event(text)
TO service_role;


-- Replace the existing notification trigger function.
-- Event and recipient records are now created inside the same
-- transaction as the publication status change.

CREATE OR REPLACE FUNCTION public.voc_notify_new_publication()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_record jsonb;
  v_old_record jsonb;
  v_table_name text;
  v_record_id uuid;
  v_title text;
  v_summary text;
  v_updated_at timestamptz;
  v_publication_url text;
  v_event_key text;
  v_canonical text;
  v_inserted integer := 0;

  v_secret text;
  v_timestamp text;
  v_request_id text;
  v_signed_payload text;
  v_signature text;
BEGIN
  v_table_name := TG_TABLE_NAME;
  v_record := pg_catalog.to_jsonb(NEW);

  IF TG_OP = 'UPDATE' THEN
    v_old_record := pg_catalog.to_jsonb(OLD);
  ELSE
    v_old_record := NULL;
  END IF;

  -- Notify only when the record first enters published status.
  IF v_record ->> 'status' IS DISTINCT FROM 'published'
     OR (
       TG_OP = 'UPDATE'
       AND v_old_record ->> 'status' = 'published'
     ) THEN
    RETURN NEW;
  END IF;

  IF v_table_name NOT IN (
    'publications',
    'knowledge_articles'
  ) THEN
    RETURN NEW;
  END IF;

  v_record_id := (v_record ->> 'id')::uuid;

  v_title := pg_catalog.left(
    pg_catalog.btrim(
      coalesce(v_record ->> 'title', '')
    ),
    300
  );

  IF v_title = '' THEN
    RAISE WARNING
      'Publication notification skipped because title is empty.';
    RETURN NEW;
  END IF;

  IF v_table_name = 'publications' THEN
    v_summary := pg_catalog.left(
      pg_catalog.btrim(
        coalesce(v_record ->> 'abstract', '')
      ),
      700
    );

    v_publication_url :=
      'https://voc-research-world.runs-at.dev/publications.html';
  ELSE
    v_summary := pg_catalog.left(
      pg_catalog.btrim(
        coalesce(v_record ->> 'excerpt', '')
      ),
      700
    );

    v_publication_url :=
      'https://voc-research-world.runs-at.dev/knowledge.html';
  END IF;

  v_updated_at := (v_record ->> 'updated_at')::timestamptz;

  -- Deterministic event identity.
  v_canonical := pg_catalog.jsonb_build_array(
    v_table_name,
    v_record_id::text,
    v_updated_at::text,
    'published'
  )::text;

  v_event_key := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to(v_canonical, 'UTF8'),
      'sha256'
    ),
    'hex'
  );

  -- Create the durable event within the publication transaction.
  INSERT INTO private.publication_notification_events (
    event_key,
    table_name,
    record_id,
    title,
    summary,
    publication_url,
    source_updated_at
  )
  VALUES (
    v_event_key,
    v_table_name,
    v_record_id,
    v_title,
    v_summary,
    v_publication_url,
    v_updated_at
  )
  ON CONFLICT (event_key) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  -- Snapshot confirmed recipients only for a newly created event.
  IF v_inserted = 1 THEN
    INSERT INTO private.publication_notification_deliveries (
      event_key,
      subscriber_id
    )
    SELECT
      v_event_key,
      s.id
    FROM public.research_subscribers AS s
    WHERE s.status = 'confirmed'
    ON CONFLICT (event_key, subscriber_id) DO NOTHING;
  END IF;

  -- Queue an authenticated webhook accelerator.
  -- The reusable secret itself is not sent in the HTTP headers.
  BEGIN
    SELECT ds.decrypted_secret
    INTO v_secret
    FROM vault.decrypted_secrets AS ds
    WHERE ds.name = 'voc-publication-webhook-secret'
    LIMIT 1;

    IF v_secret IS NULL
       OR pg_catalog.length(v_secret) < 32
       OR pg_catalog.length(v_secret) > 512
       OR pg_catalog.btrim(v_secret) <> v_secret THEN
      RAISE WARNING
        'Webhook secret unavailable; durable notification remains queued.';
      RETURN NEW;
    END IF;

    v_timestamp := pg_catalog.floor(
      extract(epoch FROM pg_catalog.clock_timestamp())
    )::bigint::text;

    v_request_id := pg_catalog.gen_random_uuid()::text;

    v_signed_payload :=
      'POST'
      || E'\n'
      || '/functions/v1/research-publication-notify'
      || E'\n'
      || v_timestamp
      || E'\n'
      || v_request_id;

    v_signature := pg_catalog.encode(
      extensions.hmac(
        pg_catalog.convert_to(v_signed_payload, 'UTF8'),
        pg_catalog.convert_to(v_secret, 'UTF8'),
        'sha256'
      ),
      'hex'
    );

    PERFORM net.http_post(
      url :=
        'https://wngsqgjkendxqmlgwvjy.supabase.co/functions/v1/research-publication-notify',
      headers := pg_catalog.jsonb_build_object(
        'Content-Type', 'application/json',
        'x-voc-hook-timestamp', v_timestamp,
        'x-voc-hook-id', v_request_id,
        'x-voc-hook-signature', v_signature
      ),
      body := pg_catalog.jsonb_build_object(
        'event_key', v_event_key
      )
    );

  EXCEPTION
    WHEN OTHERS THEN
      RAISE WARNING
        'Webhook accelerator failed; durable notification remains queued.';
  END;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION
  public.voc_notify_new_publication()
FROM PUBLIC, anon, authenticated;

COMMIT;

-- IMPORTANT:
-- This migration does not create or rename the existing triggers.
-- The four existing notification triggers must remain attached.
-- The webhook Edge Function must be updated to verify the HMAC
-- headers and retrieve the event using get_publication_notification_event.
-- Do not execute this migration until that compatible Edge Function
-- and the complete review have been checked.
