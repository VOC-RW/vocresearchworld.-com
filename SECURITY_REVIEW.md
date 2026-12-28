VOC Research World — Security Hardening Review

Status: Review only. No deployment or live database changes are authorised by this document.

1. Project scope

This security-hardening review covers:

- Supabase database functions and triggers.
- Row Level Security (RLS) policies and permissions.
- Webhook authentication and secret management.
- "research-publication-notify" Edge Function.
- "research-subscribe" Edge Function.
- Newsletter form abuse prevention.
- Security testing and rollback procedures.

2. Security objectives

1. Remove hardcoded webhook credentials from application and database source code.
2. Store webhook credentials securely using Supabase Vault and Edge Function Secrets.
3. Harden SECURITY DEFINER functions using an empty search path and fully qualified database references.
4. Restrict direct execution of trigger-only functions.
5. Move sensitive RLS helper functions into a non-exposed "private" schema.
6. Restrict direct access to sensitive tables, including "research_subscribers" and "site_visits".
7. Introduce an atomic subscription-confirmation claim and resend cooldown.
8. Add a honeypot field to the newsletter form.
9. Preserve existing website functionality and user experience.

3. Webhook security design

Database-side secret name:

"voc-publication-webhook-secret"

Edge Function environment variable:

"VOC_PUBLICATION_WEBHOOK_SECRET"

The database trigger must retrieve the secret from "vault.decrypted_secrets".

The Edge Function must validate the "x-voc-hook-secret" header using a constant-time comparison.

The webhook must continue supporting both:

- "publications"
- "knowledge_articles"

The existing publication notification workflow must remain intact.

No actual secret value may be committed to GitHub.

4. Subscription endpoint security

The existing subscription workflow must be preserved:

- Email validation.
- Confirmation-token generation.
- Confirmation links.
- Unsubscribe links.
- Brevo integration.
- Existing sender identity.
- Brevo list ID 3.
- Welcome email after successful confirmation.

Introduce a 15-minute per-email confirmation resend cooldown through an atomic database operation.

Public responses must not unnecessarily reveal whether an email address is already subscribed.

The existing public endpoint must retain its intended JWT configuration.

5. Database security

Review and harden:

- "handle_new_user()"
- "prevent_profile_role_escalation()"
- "academy_mark_tavus_cvi_created()"
- "academy_release_tavus_cvi_reservation()"
- "academy_reserve_tavus_cvi()"
- "is_admin()"
- "get_site_visit_count()"
- "track_site_visit()"
- "guard_author_submission_edits()"
- "sync_published_submission_to_publication()"
- "voc_notify_new_publication()"

Preserve the existing Academy/Tavus usage-accounting logic.

Preserve submission revision-history recording.

Do not remove existing triggers or rewrite unrelated RLS policies.

The "private" schema must not be exposed through the Supabase Data API.

6. Website compatibility

Preserve:

- Existing VOC Research World pages.
- Existing publication and research workflows.
- Existing newsletter interface and email behaviour.
- Existing Academy functionality.
- Existing branding and navigation.
- Current production domain.

Do not introduce unrelated redesigns or paid third-party services.

7. Testing requirements

Before implementation approval, verify:

1. Valid webhook requests are accepted.
2. Invalid webhook secrets are rejected.
3. Missing webhook secrets fail closed.
4. Both publication tables trigger the correct notification workflow.
5. Duplicate subscription requests respect the cooldown.
6. Confirmed subscribers are not unnecessarily re-registered.
7. Unsubscribed users can subscribe again.
8. Confirmation and unsubscribe links still work.
9. Welcome emails remain functional.
10. Anonymous users cannot directly read or modify protected subscriber data.
11. Author submission protections remain functional.
12. Academy/Tavus reservation and billing logic remains unchanged.

8. Deployment restrictions

This branch is for review only.

No production database migration, Edge Function deployment, merge into "main", or live website modification is authorised until the complete implementation has been reviewed and explicitly approved.

All secrets must be configured separately through the appropriate Supabase secret-management interfaces.

9. Rollback

Prepare rollback instructions for:

- Database migration changes.
- Edge Function versions.
- Webhook secret rotation.
- Subscription cooldown changes.
- Newsletter form modifications.

Rollback must not delete existing subscribers, publications, manuscripts, or Academy records.

VOC Research World

SCIENCE · INNOVATION · GLOBAL IMPACT
