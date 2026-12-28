VOC Research World — Security Test Plan

Branch: "security/voc-hardening-review"
Status: Pre-implementation review
Environment: Supabase staging/test environment before production
Deployment: Not authorised

1. Database access and permissions

- [ ] Anonymous users cannot directly read "research_subscribers".
- [ ] Anonymous users cannot directly modify "research_subscribers".
- [ ] Anonymous users cannot directly read or modify "site_visits".
- [ ] Service-role operations continue working.
- [ ] "academy_video_settings" remains service-role-only.
- [ ] The private schema is not exposed through the Supabase Data API.
- [ ] Existing RLS policies continue to enforce their intended restrictions.

2. Database function security

- [ ] SECURITY DEFINER functions use an empty search path.
- [ ] Database references are fully schema-qualified.
- [ ] Trigger-only functions cannot be directly executed by ordinary users.
- [ ] "is_admin()" continues working for authorised administrators.
- [ ] "get_site_visit_count()" remains restricted to administrators.
- [ ] "track_site_visit()" continues recording valid visits.
- [ ] Unknown or missing profile roles cannot bypass author-edit restrictions.
- [ ] Submission revision history is preserved.
- [ ] Publication synchronisation triggers continue working.

3. Webhook authentication

- [ ] No webhook secret is hardcoded in source code.
- [ ] The database retrieves its secret from Supabase Vault.
- [ ] The Edge Function retrieves its secret from Edge Function Secrets.
- [ ] Requests with an incorrect secret are rejected.
- [ ] Requests with a missing secret are rejected.
- [ ] Missing database-side secrets do not abort publication transactions.
- [ ] Valid publication events are processed.
- [ ] Valid knowledge-article events are processed.
- [ ] Invalid event payloads are rejected.
- [ ] Oversized requests are rejected.
- [ ] Logs do not expose secrets or subscriber email addresses.

4. Newsletter subscription

- [ ] New email addresses can subscribe.
- [ ] Confirmation emails are delivered through Brevo.
- [ ] Confirmation tokens are validated.
- [ ] Confirmed subscribers are not unnecessarily re-registered.
- [ ] Repeated requests respect the 15-minute resend cooldown.
- [ ] Concurrent requests cannot claim multiple confirmation sends.
- [ ] Unsubscribed users can subscribe again.
- [ ] Old confirmation tokens are invalidated when appropriate.
- [ ] Brevo failures release the exact confirmation claim.
- [ ] Welcome emails continue working.
- [ ] Unsubscribe links continue working.
- [ ] Honeypot submissions are handled safely.
- [ ] Request-size and email validation work correctly.
- [ ] Public responses do not reveal unnecessary subscriber information.

5. Website regression tests

- [ ] Homepage loads correctly.
- [ ] Newsletter form remains visually consistent.
- [ ] Publications remain accessible.
- [ ] Knowledge Hub remains accessible.
- [ ] Research submission remains functional.
- [ ] Author and reviewer workflows remain functional.
- [ ] Admin dashboard remains functional.
- [ ] Academy sign-in and learning workflows remain functional.
- [ ] Academy/Tavus reservation and usage accounting remain unchanged.
- [ ] Existing navigation and branding are preserved.

6. Secret rotation checks

- [ ] Generate a new webhook secret securely.
- [ ] Configure the new secret in Supabase Vault.
- [ ] Configure the matching Edge Function Secret.
- [ ] Test successful webhook authentication.
- [ ] Verify the old secret no longer works.
- [ ] Confirm no secret values appear in Git history or logs.

7. Final approval gates

- [ ] Migration reviewed.
- [ ] Edge Function source reviewed.
- [ ] Database function dependencies verified.
- [ ] RLS and Storage policy behaviour verified.
- [ ] Newsletter regression tests passed.
- [ ] Academy regression tests passed.
- [ ] Rollback procedure reviewed.
- [ ] Final implementation explicitly approved by the project owner.

Important: Passing this checklist in a test environment does not authorise production deployment, merging into "main", or changing live services.

Project: VOC Research World
Tagline: SCIENCE · INNOVATION · GLOBAL IMPACT
