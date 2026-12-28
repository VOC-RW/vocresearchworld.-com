-- VOC Research World
-- Publication notification scheduled retry worker.
-- Fair event rotation prevents starvation.
-- REVIEW ONLY: do not execute without explicit approval.

BEGIN;

-- ============================================================
-- 1. LIST EVENTS WITH ELIGIBLE RETRYABLE DELIVERIES
-- ============================================================

CREATE OR REPLACE FUNCTION
public.list_retryable_publication_notification_events(
  p_limit integer DEFAULT 10,
  p_max_attempts integer DEFAULT 5
)
RETURNS TABLE (
  event_key text,
  table_name text,
  record_id uuid,
  title text,
  summary text,
  publication_url text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN

  IF p_limit IS NULL
     OR p_limit < 1
     OR p_limit > 50
     OR p_max_attempts IS NULL
     OR p_max_attempts < 1
     OR p_max_attempts > 10
  THEN
    RAISE EXCEPTION
      'Invalid retry worker parameters'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY

  SELECT
    e.event_key,
    e.table_name,
    e.record_id,
    e.title,
    e.summary,
    e.publication_url

  FROM private.publication_notification_events AS e

  WHERE EXISTS (

    SELECT 1

    FROM private.publication_notification_deliveries AS d

    JOIN public.research_subscribers AS s
      ON s.id = d.subscriber_id

    WHERE d.event_key = e.event_key

      AND s.status = 'confirmed'

      AND d.attempts < p_max_attempts

      AND (
        d.status IN ('pending', 'failed')

        OR (
          d.status = 'sending'
          AND d.lease_until <=
            pg_catalog.clock_timestamp()
        )
      )

  )

  -- Fair rotation:
  -- 1. Events never attempted come first.
  -- 2. Then events least recently attempted.
  -- 3. Creation time and event key provide stable tie-breaking.
  ORDER BY
    e.last_attempted_at ASC NULLS FIRST,
    e.created_at ASC,
    e.event_key ASC

  LIMIT p_limit;

END;
$function$;


-- ============================================================
-- 2. RESTRICT RPC ACCESS
-- ============================================================

REVOKE ALL ON FUNCTION
  public.list_retryable_publication_notification_events(
    integer,
    integer
  )
FROM PUBLIC, anon, authenticated, service_role;


GRANT EXECUTE ON FUNCTION
  public.list_retryable_publication_notification_events(
    integer,
    integer
  )
TO service_role;


COMMIT;
