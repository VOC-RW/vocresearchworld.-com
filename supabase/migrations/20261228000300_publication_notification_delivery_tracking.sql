-- VOC Research World
-- Publication notification delivery tracking.
-- Includes fair event rotation for scheduled retries.
-- REVIEW ONLY: do not execute without explicit approval.

BEGIN;

-- ============================================================
-- 1. CREATE PRIVATE TRACKING TABLES
-- ============================================================

CREATE SCHEMA IF NOT EXISTS private;

CREATE TABLE private.publication_notification_events (
  event_key text PRIMARY KEY,

  table_name text NOT NULL
    CHECK (table_name IN ('publications', 'knowledge_articles')),

  record_id uuid NOT NULL,
  title text NOT NULL,
  summary text NOT NULL DEFAULT '',
  publication_url text NOT NULL,

  created_at timestamptz NOT NULL
    DEFAULT pg_catalog.clock_timestamp(),

  -- Updated only when a worker successfully claims
  -- at least one delivery for this event.
  last_attempted_at timestamptz,

  CONSTRAINT publication_notification_event_key_check
    CHECK (event_key ~ '^[0-9a-f]{64}$'),

  CONSTRAINT publication_notification_url_check
    CHECK (
      publication_url IN (
        'https://voc-research-world.runs-at.dev/publications.html',
        'https://voc-research-world.runs-at.dev/knowledge.html'
      )
    )
);

CREATE TABLE private.publication_notification_deliveries (
  event_key text NOT NULL
    REFERENCES private.publication_notification_events(event_key)
    ON DELETE CASCADE,

  subscriber_id uuid NOT NULL
    REFERENCES public.research_subscribers(id)
    ON DELETE CASCADE,

  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sending', 'sent', 'failed')),

  attempts integer NOT NULL DEFAULT 0
    CHECK (attempts >= 0),

  lease_until timestamptz,
  sent_at timestamptz,
  last_error text,

  created_at timestamptz NOT NULL
    DEFAULT pg_catalog.clock_timestamp(),

  updated_at timestamptz NOT NULL
    DEFAULT pg_catalog.clock_timestamp(),

  PRIMARY KEY (event_key, subscriber_id),

  CONSTRAINT publication_delivery_lease_check
    CHECK (
      (status = 'sending' AND lease_until IS NOT NULL)
      OR
      (status <> 'sending' AND lease_until IS NULL)
    ),

  CONSTRAINT publication_delivery_sent_check
    CHECK (
      (status = 'sent' AND sent_at IS NOT NULL)
      OR
      (status <> 'sent' AND sent_at IS NULL)
    )
);

CREATE INDEX publication_notification_delivery_retry_idx
ON private.publication_notification_deliveries (
  event_key,
  status,
  lease_until,
  created_at
);

CREATE INDEX publication_notification_event_rotation_idx
ON private.publication_notification_events (
  last_attempted_at ASC NULLS FIRST,
  created_at ASC,
  event_key ASC
);

-- ============================================================
-- 2. RESTRICT DIRECT ACCESS TO TRACKING TABLES
-- ============================================================

ALTER TABLE private.publication_notification_events
  ENABLE ROW LEVEL SECURITY;

ALTER TABLE private.publication_notification_deliveries
  ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  private.publication_notification_events,
  private.publication_notification_deliveries
FROM PUBLIC, anon, authenticated, service_role;

-- ============================================================
-- 3. CREATE EVENT AND ORIGINAL RECIPIENT SNAPSHOT
-- ============================================================

CREATE OR REPLACE FUNCTION public.prepare_publication_notification_event(
  p_event_key text,
  p_table_name text,
  p_record_id uuid,
  p_title text,
  p_summary text,
  p_publication_url text,
  p_subscriber_ids uuid[]
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_inserted integer;
BEGIN

  IF p_event_key IS NULL
     OR p_event_key !~ '^[0-9a-f]{64}$'
     OR p_table_name IS NULL
     OR p_table_name NOT IN (
       'publications',
       'knowledge_articles'
     )
     OR p_record_id IS NULL
     OR p_title IS NULL
     OR pg_catalog.btrim(p_title) = ''
     OR pg_catalog.length(p_title) > 300
     OR p_summary IS NULL
     OR pg_catalog.length(p_summary) > 700
     OR p_subscriber_ids IS NULL
     OR pg_catalog.cardinality(p_subscriber_ids) > 50000
  THEN
    RAISE EXCEPTION 'Invalid publication notification event'
      USING ERRCODE = '22023';
  END IF;

  IF p_publication_url IS DISTINCT FROM
     CASE
       WHEN p_table_name = 'publications'
       THEN
         'https://voc-research-world.runs-at.dev/publications.html'
       ELSE
         'https://voc-research-world.runs-at.dev/knowledge.html'
     END
  THEN
    RAISE EXCEPTION 'Invalid publication URL'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO private.publication_notification_events (
    event_key,
    table_name,
    record_id,
    title,
    summary,
    publication_url
  )
  VALUES (
    p_event_key,
    p_table_name,
    p_record_id,
    p_title,
    p_summary,
    p_publication_url
  )
  ON CONFLICT (event_key) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  -- A replayed event cannot create a second recipient snapshot.
  IF v_inserted = 0 THEN
    RETURN false;
  END IF;

  INSERT INTO private.publication_notification_deliveries (
    event_key,
    subscriber_id
  )
  SELECT
    p_event_key,
    s.id
  FROM public.research_subscribers AS s
  JOIN (
    SELECT DISTINCT supplied.id
    FROM pg_catalog.unnest(p_subscriber_ids) AS supplied(id)
    WHERE supplied.id IS NOT NULL
  ) AS requested
    ON requested.id = s.id
  WHERE s.status = 'confirmed'
  ON CONFLICT (event_key, subscriber_id) DO NOTHING;

  RETURN true;

END;
$function$;

-- ============================================================
-- 4. ATOMICALLY CLAIM ELIGIBLE DELIVERIES
--    AND UPDATE EVENT ROTATION TIMESTAMP
-- ============================================================

CREATE OR REPLACE FUNCTION public.claim_publication_notification_deliveries(
  p_event_key text,
  p_limit integer DEFAULT 50,
  p_lease_seconds integer DEFAULT 300,
  p_max_attempts integer DEFAULT 5
)
RETURNS TABLE (
  subscriber_id uuid,
  email text,
  attempt integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN

  IF p_event_key IS NULL
     OR p_event_key !~ '^[0-9a-f]{64}$'
     OR p_limit IS NULL
     OR p_limit < 1
     OR p_limit > 200
     OR p_lease_seconds IS NULL
     OR p_lease_seconds < 30
     OR p_lease_seconds > 1800
     OR p_max_attempts IS NULL
     OR p_max_attempts < 1
     OR p_max_attempts > 10
  THEN
    RAISE EXCEPTION 'Invalid notification claim parameters'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY

  WITH candidates AS (
    SELECT
      d.event_key,
      d.subscriber_id
    FROM private.publication_notification_deliveries AS d
    JOIN public.research_subscribers AS s
      ON s.id = d.subscriber_id
    WHERE d.event_key = p_event_key
      AND s.status = 'confirmed'
      AND d.attempts < p_max_attempts
      AND (
        d.status IN ('pending', 'failed')
        OR (
          d.status = 'sending'
          AND d.lease_until <= pg_catalog.clock_timestamp()
        )
      )
    ORDER BY
      d.created_at,
      d.subscriber_id
    LIMIT p_limit
    FOR UPDATE OF d SKIP LOCKED
  ),

  claimed AS (
    UPDATE private.publication_notification_deliveries AS d
    SET
      status = 'sending',
      attempts = d.attempts + 1,

      lease_until =
        pg_catalog.clock_timestamp()
        + pg_catalog.make_interval(
            secs => p_lease_seconds
          ),

      sent_at = NULL,
      last_error = NULL,
      updated_at = pg_catalog.clock_timestamp()

    FROM candidates AS c

    WHERE d.event_key = c.event_key
      AND d.subscriber_id = c.subscriber_id

    RETURNING
      d.event_key,
      d.subscriber_id,
      d.attempts
  ),

  touched_event AS (
    UPDATE private.publication_notification_events AS e
    SET last_attempted_at = pg_catalog.clock_timestamp()
    WHERE e.event_key IN (
      SELECT DISTINCT c.event_key
      FROM claimed AS c
    )
    RETURNING e.event_key
  )

  SELECT
    c.subscriber_id,
    s.email,
    c.attempts

  FROM claimed AS c

  JOIN public.research_subscribers AS s
    ON s.id = c.subscriber_id

  WHERE s.status = 'confirmed';

END;
$function$;

-- ============================================================
-- 5. COMPLETE DELIVERY WITH ATTEMPT OWNERSHIP CHECK
-- ============================================================

CREATE OR REPLACE FUNCTION public.complete_publication_notification_delivery(
  p_event_key text,
  p_subscriber_id uuid,
  p_attempt integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_updated integer;
BEGIN

  IF p_event_key IS NULL
     OR p_event_key !~ '^[0-9a-f]{64}$'
     OR p_subscriber_id IS NULL
     OR p_attempt IS NULL
     OR p_attempt < 1
  THEN
    RAISE EXCEPTION 'Invalid notification completion parameters'
      USING ERRCODE = '22023';
  END IF;

  UPDATE private.publication_notification_deliveries
  SET
    status = 'sent',
    sent_at = pg_catalog.clock_timestamp(),
    lease_until = NULL,
    last_error = NULL,
    updated_at = pg_catalog.clock_timestamp()

  WHERE event_key = p_event_key
    AND subscriber_id = p_subscriber_id
    AND status = 'sending'
    AND attempts = p_attempt;

  GET DIAGNOSTICS v_updated = ROW_COUNT;

  RETURN v_updated = 1;

END;
$function$;

-- ============================================================
-- 6. RECORD FAILURE WITH ATTEMPT OWNERSHIP CHECK
-- ============================================================

CREATE OR REPLACE FUNCTION public.fail_publication_notification_delivery(
  p_event_key text,
  p_subscriber_id uuid,
  p_attempt integer,
  p_error text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_updated integer;
BEGIN

  IF p_event_key IS NULL
     OR p_event_key !~ '^[0-9a-f]{64}$'
     OR p_subscriber_id IS NULL
     OR p_attempt IS NULL
     OR p_attempt < 1
  THEN
    RAISE EXCEPTION 'Invalid notification failure parameters'
      USING ERRCODE = '22023';
  END IF;

  UPDATE private.publication_notification_deliveries
  SET
    status = 'failed',
    lease_until = NULL,

    last_error = pg_catalog.left(
      pg_catalog.coalesce(
        p_error,
        'Delivery failed'
      ),
      500
    ),

    updated_at = pg_catalog.clock_timestamp()

  WHERE event_key = p_event_key
    AND subscriber_id = p_subscriber_id
    AND status = 'sending'
    AND attempts = p_attempt;

  GET DIAGNOSTICS v_updated = ROW_COUNT;

  RETURN v_updated = 1;

END;
$function$;

-- ============================================================
-- 7. EXPOSE RPC EXECUTION ONLY TO SERVICE ROLE
-- ============================================================

REVOKE ALL ON FUNCTION
  public.prepare_publication_notification_event(
    text,
    text,
    uuid,
    text,
    text,
    text,
    uuid[]
  )
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
  public.claim_publication_notification_deliveries(
    text,
    integer,
    integer,
    integer
  )
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
  public.complete_publication_notification_delivery(
    text,
    uuid,
    integer
  )
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
  public.fail_publication_notification_delivery(
    text,
    uuid,
    integer,
    text
  )
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.prepare_publication_notification_event(
    text,
    text,
    uuid,
    text,
    text,
    text,
    uuid[]
  )
TO service_role;

GRANT EXECUTE ON FUNCTION
  public.claim_publication_notification_deliveries(
    text,
    integer,
    integer,
    integer
  )
TO service_role;

GRANT EXECUTE ON FUNCTION
  public.complete_publication_notification_delivery(
    text,
    uuid,
    integer
  )
TO service_role;

GRANT EXECUTE ON FUNCTION
  public.fail_publication_notification_delivery(
    text,
    uuid,
    integer,
    text
  )
TO service_role;

COMMIT;
