-- VOC Research World
-- Atomic newsletter confirmation and resend cooldown.
-- Review only: do not execute in production without approval.

BEGIN;

-- 1. Record the most recent confirmation-send claim.
ALTER TABLE public.research_subscribers
ADD COLUMN IF NOT EXISTS confirmation_sent_at timestamptz;

-- 2. Atomically claim permission to send a confirmation email.
CREATE OR REPLACE FUNCTION public.claim_research_subscription_confirmation(
  p_email text
)
RETURNS TABLE (
  outcome text,
  email text,
  confirmation_token uuid,
  claimed_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_email text;
  v_row public.research_subscribers%ROWTYPE;
  v_claimed_at timestamptz;
BEGIN
  v_email := lower(btrim(p_email));

  IF v_email IS NULL
     OR length(v_email) > 254
     OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
  THEN
    RAISE EXCEPTION 'Invalid email address'
      USING ERRCODE = '22023';
  END IF;

  -- Create a pending subscriber if this email does not exist.
  INSERT INTO public.research_subscribers (email, status)
  VALUES (v_email, 'pending')
  ON CONFLICT (email) DO NOTHING;

  -- Lock the subscriber row to prevent concurrent claims.
    SELECT rs.*
  INTO v_row
  FROM public.research_subscribers AS rs
  WHERE rs.email = v_email
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unable to locate subscription record';
  END IF;

  -- Confirmed subscribers must not receive another confirmation.
  IF v_row.status = 'confirmed' THEN
    RETURN QUERY SELECT
      'already_confirmed'::text,
      v_email,
      NULL::uuid,
      NULL::timestamptz;
    RETURN;
  END IF;

  -- Reactivation requires a new confirmation token.
  IF v_row.status = 'unsubscribed' THEN
    v_claimed_at := pg_catalog.clock_timestamp();

    UPDATE public.research_subscribers
    SET status = 'pending',
        confirmation_token = pg_catalog.gen_random_uuid(),
        confirmed_at = NULL,
        unsubscribed_at = NULL,
        confirmation_sent_at = v_claimed_at
    WHERE id = v_row.id
    RETURNING * INTO v_row;

    RETURN QUERY SELECT
      'claimed'::text,
      v_email,
      v_row.confirmation_token,
      v_claimed_at;
    RETURN;
  END IF;

  -- Pending subscribers must respect the 15-minute cooldown.
  IF v_row.confirmation_sent_at IS NOT NULL
     AND v_row.confirmation_sent_at >
         pg_catalog.clock_timestamp() - interval '15 minutes'
  THEN
    RETURN QUERY SELECT
      'cooldown'::text,
      v_email,
      NULL::uuid,
      v_row.confirmation_sent_at;
    RETURN;
  END IF;

  -- Atomically claim this confirmation send.
  v_claimed_at := pg_catalog.clock_timestamp();

  UPDATE public.research_subscribers
  SET confirmation_sent_at = v_claimed_at
  WHERE id = v_row.id
  RETURNING * INTO v_row;

  RETURN QUERY SELECT
    'claimed'::text,
    v_email,
    v_row.confirmation_token,
    v_claimed_at;
END;
$function$;

-- 3. Release a claim if the email provider fails.
-- Only the exact claim and token can be released.
CREATE OR REPLACE FUNCTION public.release_research_subscription_confirmation(
  p_email text,
  p_token uuid,
  p_claimed_at timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_email text;
BEGIN
  v_email := lower(btrim(p_email));

  IF v_email IS NULL
     OR p_token IS NULL
     OR p_claimed_at IS NULL
  THEN
    RETURN false;
  END IF;

  UPDATE public.research_subscribers
  SET confirmation_sent_at = NULL
  WHERE email = v_email
    AND confirmation_token = p_token
    AND confirmation_sent_at = p_claimed_at
    AND status = 'pending';

  RETURN FOUND;
END;
$function$;

-- 4. Restrict both functions to the service role.
REVOKE ALL ON FUNCTION
  public.claim_research_subscription_confirmation(text)
  FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
  public.release_research_subscription_confirmation(text, uuid, timestamptz)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.claim_research_subscription_confirmation(text)
  TO service_role;

GRANT EXECUTE ON FUNCTION
  public.release_research_subscription_confirmation(text, uuid, timestamptz)
  TO service_role;

COMMIT;
