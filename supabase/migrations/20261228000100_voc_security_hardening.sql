
-- ============================================================
-- VOC RESEARCH WORLD
-- SECURITY HARDENING MIGRATION
-- REVIEW ONLY — DO NOT EXECUTE WITHOUT FINAL APPROVAL
--
-- Intended location:
-- supabase/migrations/20261228000100_voc_security_hardening.sql
--
-- Project: VOC Research World
-- ============================================================

BEGIN;

-- ============================================================
-- 1. CREATE A NON-EXPOSED PRIVATE SCHEMA
-- ============================================================

CREATE SCHEMA IF NOT EXISTS private AUTHORIZATION postgres;

REVOKE ALL ON SCHEMA private FROM PUBLIC;
REVOKE ALL ON SCHEMA private FROM anon, authenticated;

-- These roles require schema access for approved helper functions.
-- Ensure "private" is NOT included in Supabase Data API exposed schemas.
GRANT USAGE ON SCHEMA private TO anon, authenticated, service_role;


-- ============================================================
-- 2. MOVE INTERNAL POLICY HELPER FUNCTIONS
-- ============================================================

ALTER FUNCTION public.is_active_assigned_submission(uuid, uuid)
SET SCHEMA private;

ALTER FUNCTION public.is_approved_reviewer()
SET SCHEMA private;

ALTER FUNCTION public.is_eligible_reviewer(uuid)
SET SCHEMA private;

ALTER FUNCTION public.is_published_manuscript_object(text)
SET SCHEMA private;


-- ============================================================
-- 3. RESTRICT PRIVATE HELPER FUNCTION EXECUTION
-- ============================================================

REVOKE ALL ON FUNCTION
  private.is_active_assigned_submission(uuid, uuid)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
  private.is_approved_reviewer()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
  private.is_eligible_reviewer(uuid)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
  private.is_published_manuscript_object(text)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  private.is_active_assigned_submission(uuid, uuid)
TO authenticated;

GRANT EXECUTE ON FUNCTION
  private.is_approved_reviewer()
TO authenticated;

GRANT EXECUTE ON FUNCTION
  private.is_eligible_reviewer(uuid)
TO authenticated;

-- Storage's published-manuscript policy requires these roles.
GRANT EXECUTE ON FUNCTION
  private.is_published_manuscript_object(text)
TO anon, authenticated;


-- ============================================================
-- 4. HARDEN is_admin()
-- Preserve its existing use in RLS and the Academy dashboard.
-- ============================================================

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND role = 'admin'
  );
$function$;

REVOKE ALL ON FUNCTION public.is_admin()
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.is_admin()
TO anon, authenticated, service_role;


-- ============================================================
-- 5. HARDEN get_site_visit_count()
-- Preserve its internal administrator check.
-- ============================================================

CREATE OR REPLACE FUNCTION public.get_site_visit_count()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator access required';
  END IF;

  RETURN (
    SELECT count(*)
    FROM public.site_visits
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_site_visit_count()
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.get_site_visit_count()
TO authenticated, service_role;



-- ============================================================
-- 6. HARDEN track_site_visit()
-- Preserve all historical records.
-- Prevent future duplicate session/page/publication visits,
-- including records where publication_id IS NULL.
-- Use transaction-level advisory locking for concurrency safety.
-- ============================================================

CREATE OR REPLACE FUNCTION public.track_site_visit(
  p_session_key text,
  p_page_path text,
  p_publication_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_inserted integer;
  v_lock_key bigint;
BEGIN

  -- Validate session key.
  IF p_session_key IS NULL
     OR pg_catalog.length(p_session_key) < 12
     OR pg_catalog.length(p_session_key) > 120
  THEN
    RAISE EXCEPTION 'Invalid session key';
  END IF;

  -- Validate page path.
  IF p_page_path IS NULL
     OR pg_catalog.length(p_page_path) = 0
     OR pg_catalog.length(p_page_path) > 300
  THEN
    RAISE EXCEPTION 'Invalid page path';
  END IF;

  -- Validate publication visibility.
  IF p_publication_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
       FROM public.publications
       WHERE id = p_publication_id
         AND status = 'published'
     )
  THEN
    RAISE EXCEPTION 'Publication not found or not published';
  END IF;

  -- Generate a consistent lock key for this visit combination.
  -- JSON array encoding avoids ambiguity between input values.
  v_lock_key := pg_catalog.hashtextextended(
    pg_catalog.jsonb_build_array(
      p_session_key,
      p_page_path,
      p_publication_id
    )::text,
    0
  );

  -- Serialize concurrent requests for the same visit combination.
  PERFORM pg_catalog.pg_advisory_xact_lock(v_lock_key);

  -- Check for an existing record.
  -- IS NOT DISTINCT FROM correctly matches NULL publication IDs.
  IF EXISTS (
    SELECT 1
    FROM public.site_visits
    WHERE session_key = p_session_key
      AND page_path = p_page_path
      AND publication_id IS NOT DISTINCT FROM p_publication_id
  )
  THEN
    RETURN false;
  END IF;

  -- Insert only when no matching record exists.
  INSERT INTO public.site_visits (
    session_key,
    page_path,
    publication_id
  )
  VALUES (
    p_session_key,
    p_page_path,
    p_publication_id
  )
  ON CONFLICT (session_key, page_path, publication_id)
  DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  -- Increment publication views only for a newly inserted visit.
  IF v_inserted = 1
     AND p_publication_id IS NOT NULL
  THEN
    UPDATE public.publications
    SET views = COALESCE(views, 0) + 1
    WHERE id = p_publication_id
      AND status = 'published';
  END IF;

  RETURN v_inserted = 1;

END;
$function$;

REVOKE ALL ON FUNCTION
  public.track_site_visit(text, text, uuid)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.track_site_visit(text, text, uuid)
TO anon, authenticated, service_role;


-- ============================================================
-- 7. HARDEN AUTHOR SUBMISSION EDITING
-- Explicitly reject missing and unknown profile roles.
-- Preserve revision history and protected fields.
-- ============================================================

CREATE OR REPLACE FUNCTION public.guard_author_submission_edits()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_role text;
BEGIN
  SELECT p.role
  INTO v_role
  FROM public.profiles p
  WHERE p.id = (SELECT auth.uid());

  IF OLD.submitted_by = (SELECT auth.uid())
     AND v_role IS DISTINCT FROM 'editor'
     AND v_role IS DISTINCT FROM 'admin'
  THEN

    IF v_role IS DISTINCT FROM 'author' THEN
      RAISE EXCEPTION
        'Only author accounts may edit their own submissions.';
    END IF;

    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.submitted_by IS DISTINCT FROM OLD.submitted_by
       OR NEW.reviewer_notes IS DISTINCT FROM OLD.reviewer_notes
       OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
       OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
       OR NEW.submission_reference IS DISTINCT FROM OLD.submission_reference
       OR NEW.author_email IS DISTINCT FROM OLD.author_email
    THEN
      RAISE EXCEPTION
        'Protected submission fields cannot be changed by authors.';
    END IF;

    IF OLD.status NOT IN ('draft', 'revision_required') THEN
      RAISE EXCEPTION
        'Authors may edit only drafts or manuscripts marked revision required.';
    END IF;

    IF NEW.status IS DISTINCT FROM OLD.status
       AND NOT (
         NEW.status = 'submitted'
         AND OLD.status IN ('draft', 'revision_required')
       )
    THEN
      RAISE EXCEPTION
        'Authors may only resubmit a draft or requested revision.';
    END IF;

    INSERT INTO public.submission_revisions (
      submission_id,
      revised_by,
      previous_title,
      previous_abstract,
      previous_manuscript_url,
      previous_category_id,
      previous_keywords,
      previous_institution,
      previous_submission_type,
      previous_status
    )
    VALUES (
      OLD.id,
      (SELECT auth.uid()),
      OLD.title,
      OLD.abstract,
      OLD.manuscript_url,
      OLD.category_id,
      OLD.keywords,
      OLD.institution,
      OLD.submission_type,
      OLD.status
    );

  END IF;

  RETURN NEW;
END;
$function$;


-- ============================================================
-- 8. HARDEN PUBLICATION SYNCHRONISATION
-- Corrected ON CONFLICT table alias reference.
-- ============================================================

CREATE OR REPLACE FUNCTION public.sync_published_submission_to_publication()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_slug text;
BEGIN

  IF NEW.status = 'published' THEN

    v_slug := trim(
      both '-'
      FROM regexp_replace(
        lower(coalesce(NEW.title, 'research-article')),
        '[^a-z0-9]+',
        '-',
        'g'
      )
    );

    IF v_slug = '' THEN
      v_slug := 'research-article';
    END IF;

    v_slug := left(v_slug, 100)
      || '-'
      || left(replace(NEW.id::text, '-', ''), 8);

    INSERT INTO public.publications AS pub (
      title,
      slug,
      abstract,
      category_id,
      submission_id,
      publication_date,
      status,
      featured
    )
    VALUES (
      NEW.title,
      v_slug,
      NEW.abstract,
      NEW.category_id,
      NEW.id,
      coalesce(NEW.reviewed_at::date, current_date),
      'published',
      false
    )
    ON CONFLICT (submission_id)
    DO UPDATE SET
      title = EXCLUDED.title,
      abstract = EXCLUDED.abstract,
      category_id = EXCLUDED.category_id,
      publication_date = coalesce(
        pub.publication_date,
        EXCLUDED.publication_date
      ),
      status = 'published',
      updated_at = now();

    IF NEW.submitted_by IS NOT NULL THEN

      INSERT INTO public.publication_authors (
        publication_id,
        profile_id,
        author_order,
        is_corresponding_author
      )
      SELECT
        p.id,
        NEW.submitted_by,
        1,
        true
      FROM public.publications p
      WHERE p.submission_id = NEW.id
      ON CONFLICT (publication_id, profile_id)
      DO NOTHING;

    END IF;

  ELSIF TG_OP = 'UPDATE'
        AND OLD.status = 'published'
        AND NEW.status <> 'published'
  THEN

    UPDATE public.publications
    SET status = 'archived',
        updated_at = now()
    WHERE submission_id = NEW.id;

  END IF;

  RETURN NEW;
END;
$function$;


-- ============================================================
-- 9. HARDEN PUBLICATION WEBHOOK TRIGGER
-- Retrieve the shared secret from Supabase Vault.
-- No secret value is stored in this migration.
-- ============================================================

CREATE OR REPLACE FUNCTION public.voc_notify_new_publication()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  payload jsonb;
  v_secret text;
BEGIN

  BEGIN
    SELECT ds.decrypted_secret
    INTO v_secret
    FROM vault.decrypted_secrets ds
    WHERE ds.name = 'voc-publication-webhook-secret'
    LIMIT 1;

  EXCEPTION
    WHEN OTHERS THEN
      RAISE WARNING
        'VOC publication webhook secret lookup failed.';
      RETURN NEW;
  END;

  IF v_secret IS NULL
     OR length(btrim(v_secret)) < 32
     OR length(btrim(v_secret)) > 512
  THEN
    RAISE WARNING
      'VOC publication webhook secret is missing or invalid.';
    RETURN NEW;
  END IF;

  payload := pg_catalog.jsonb_build_object(
    'type', TG_OP,
    'schema', TG_TABLE_SCHEMA,
    'table', TG_TABLE_NAME,
    'record', pg_catalog.to_jsonb(NEW),
    'old_record',
      CASE
        WHEN TG_OP = 'UPDATE'
        THEN pg_catalog.to_jsonb(OLD)
        ELSE NULL
      END
  );

  BEGIN

    PERFORM net.http_post(
      url :=
        'https://wngsqgjkendxqmlgwvjy.supabase.co/functions/v1/research-publication-notify',
      headers := pg_catalog.jsonb_build_object(
        'Content-Type', 'application/json',
        'x-voc-hook-secret', v_secret
      ),
      body := payload
    );

  EXCEPTION
    WHEN OTHERS THEN
      RAISE WARNING
        'VOC publication notification request could not be queued.';
  END;

  RETURN NEW;
END;
$function$;


-- ============================================================
-- 10. SET EMPTY SEARCH PATH FOR REMAINING SECURITY DEFINER
-- FUNCTIONS. EXISTING FUNCTION LOGIC IS PRESERVED.
-- ============================================================

ALTER FUNCTION public.handle_new_user()
SET search_path = '';

ALTER FUNCTION public.prevent_profile_role_escalation()
SET search_path = '';

ALTER FUNCTION public.academy_mark_tavus_cvi_created(uuid, text)
SET search_path = '';

ALTER FUNCTION public.academy_release_tavus_cvi_reservation(uuid, integer, text)
SET search_path = '';

ALTER FUNCTION public.academy_reserve_tavus_cvi(uuid, integer)
SET search_path = '';
-- Harden the two relocated helper functions.
ALTER FUNCTION private.is_active_assigned_submission(uuid, uuid)
SET search_path = '';

ALTER FUNCTION private.is_published_manuscript_object(text)
SET search_path = '';


-- ============================================================
-- 11. RESTRICT DIRECT EXECUTION OF TRIGGER-ONLY FUNCTIONS
-- Existing triggers remain attached.
-- ============================================================

REVOKE ALL ON FUNCTION public.handle_new_user()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.prevent_profile_role_escalation()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.guard_author_submission_edits()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.sync_published_submission_to_publication()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.voc_notify_new_publication()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.notify_author_on_submission_status_change()
FROM PUBLIC, anon, authenticated;


-- ============================================================
-- 12. RESTRICT DIRECT ACCESS TO SENSITIVE TABLES
-- Preserve service-role access for server-side functions.
-- ============================================================

REVOKE ALL PRIVILEGES ON TABLE public.research_subscribers
FROM anon, authenticated;

REVOKE ALL PRIVILEGES ON TABLE public.site_visits
FROM anon, authenticated;

GRANT ALL PRIVILEGES ON TABLE public.research_subscribers
TO service_role;

GRANT ALL PRIVILEGES ON TABLE public.site_visits
TO service_role;

-- academy_video_settings is intentionally unchanged.


-- ============================================================
-- 13. COMPLETE MIGRATION
-- ============================================================

COMMIT;


-- ============================================================
-- POST-MIGRATION OPERATOR CHECKS
-- These are checks to perform after explicit approval.
-- They are not executed by this migration.
-- ============================================================

-- 1. Confirm "private" is NOT exposed in Supabase Data API settings.
--
-- 2. Confirm reviewer RLS policies still resolve the moved helper
--    functions after the schema relocation.
--
-- 3. Confirm the published-manuscript Storage policy still works.
--
-- 4. Confirm the trigger owner can read vault.decrypted_secrets.
--
-- 5. Configure the matching Edge Function secret separately:
--    VOC_PUBLICATION_WEBHOOK_SECRET
--
-- 6. Confirm the Vault secret exists:
--    voc-publication-webhook-secret
--
-- 7. Run the complete SECURITY_TEST_PLAN.md before production approval.
--
-- 8. Verify the existing publication and knowledge-article triggers
--    remain attached and operational.
--
-- 9. Verify the Academy functions and admin dashboard still work.
--
-- 10. Do not merge or deploy until the final review is approved.
