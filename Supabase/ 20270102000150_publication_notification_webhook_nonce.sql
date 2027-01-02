
-- VOC Research World
-- Publication notification webhook replay protection.
-- REVIEW ONLY: DO NOT EXECUTE IN SUPABASE YET.

BEGIN;

-- Store webhook request IDs so that each signed request can
-- only be accepted once.
CREATE TABLE IF NOT EXISTS
  private.publication_notification_webhook_nonces (
    request_id uuid PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
  );

-- Keep the nonce table inaccessible to ordinary application users.
ALTER TABLE
  private.publication_notification_webhook_nonces
ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  private.publication_notification_webhook_nonces
FROM PUBLIC, anon, authenticated;

-- Consume a nonce exactly once.
-- Returns true only when this request ID has not been used before.
CREATE OR REPLACE FUNCTION
  public.consume_publication_notification_webhook_nonce(
    p_request_id uuid
  )
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_inserted integer := 0;
BEGIN
  IF p_request_id IS NULL THEN
    RETURN false;
  END IF;

  -- Remove expired request IDs to keep the table bounded.
  DELETE FROM
    private.publication_notification_webhook_nonces
  WHERE created_at < (
    pg_catalog.now() - interval '1 day'
  );

  -- A duplicate request ID cannot be inserted.
  INSERT INTO
    private.publication_notification_webhook_nonces (
      request_id
    )
  VALUES (
    p_request_id
  )
  ON CONFLICT (request_id) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  RETURN v_inserted = 1;
END;
$function$;

-- Only the trusted Edge Function service role may consume nonces.
REVOKE ALL ON FUNCTION
  public.consume_publication_notification_webhook_nonce(uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.consume_publication_notification_webhook_nonce(uuid)
TO service_role;

COMMIT;

-- IMPORTANT:
-- This migration is for the security review branch only.
-- Do not execute it in production until the complete notification
-- security implementation has been reviewed and explicitly approved.
