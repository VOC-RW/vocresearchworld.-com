
-- VOC Research World
-- One-time nonce storage for publication notification retry requests.
-- REVIEW ONLY: do not execute against production without explicit approval.

BEGIN;

CREATE SCHEMA IF NOT EXISTS private;

CREATE TABLE IF NOT EXISTS private.publication_notification_retry_nonces (
  request_id uuid PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

COMMENT ON TABLE private.publication_notification_retry_nonces IS
  'Stores consumed scheduler request IDs to prevent replay of authenticated publication notification retry requests.';

ALTER TABLE private.publication_notification_retry_nonces
  ENABLE ROW LEVEL SECURITY;

-- Restrict direct access to this table.
REVOKE ALL ON TABLE
  private.publication_notification_retry_nonces
FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION
public.consume_publication_notification_retry_nonce(
  p_request_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_inserted_rows integer;
BEGIN
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION
      'A request ID is required'
      USING ERRCODE = '22023';
  END IF;

  -- Remove nonce records older than one day.
  DELETE FROM private.publication_notification_retry_nonces
  WHERE created_at <
    pg_catalog.clock_timestamp() - INTERVAL '1 day';

  -- Insert only once. The primary key prevents duplicate consumption.
  INSERT INTO private.publication_notification_retry_nonces (
    request_id
  )
  VALUES (
    p_request_id
  )
  ON CONFLICT (request_id) DO NOTHING;

  GET DIAGNOSTICS v_inserted_rows = ROW_COUNT;

  RETURN v_inserted_rows = 1;
END;
$function$;

-- Only the service role can execute this RPC.
REVOKE ALL ON FUNCTION
  public.consume_publication_notification_retry_nonce(uuid)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.consume_publication_notification_retry_nonce(uuid)
TO service_role;

COMMIT;
