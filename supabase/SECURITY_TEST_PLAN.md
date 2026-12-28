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

---

Site Visit Duplicate Prevention Tests

1. Confirm all historical "site_visits" records remain unchanged.

2. Submit the same "session_key" and "page_path" with "publication_id = NULL" twice.
   
   Expected:
   
   - First request returns true.
   - Second request returns false.
   - Only one new record is created.

3. Submit the same "session_key", "page_path" and "publication_id" twice.
   
   Expected:
   
   - First request returns true.
   - Second request returns false.

4. Submit simultaneous requests for the same "session_key", "page_path" and "publication_id = NULL".
   
   Expected:
   
   - Only one new record is created.

5. Submit requests with different session keys.
   
   Expected:
   
   - Independent visits are recorded.

6. Confirm publication views increase only for a newly inserted publication visit.

7. Confirm anonymous visitor tracking still works.

8. Confirm unauthorised direct table access remains denied.

Confirmation and Unsubscribe Scanner Protection

1. Open a valid confirmation link using GET.
   
   Expected:
   
   - A confirmation page is displayed.
   - Subscriber status remains pending.
   - Brevo is not called.
   - No welcome email is sent.

2. Submit the confirmation form using POST.
   
   Expected:
   
   - Token is validated again.
   - Brevo contact is registered.
   - Subscriber status changes to confirmed.
   - Welcome email is sent only once.

3. Open a valid unsubscribe link using GET.
   
   Expected:
   
   - An unsubscribe confirmation page is displayed.
   - Subscriber status remains unchanged.

4. Submit the unsubscribe form using POST.
   
   Expected:
   
   - Token is validated again.
   - Subscriber status changes to unsubscribed.

5. Submit an invalid or expired token.
   
   Expected:
   
   - Request is rejected.
   - No subscriber record is modified.

6. Open an already-used confirmation link.
   
   Expected:
   
   - An already-confirmed message is displayed.
   - No duplicate welcome email is sent.

7. Open an already-used unsubscribe link.
   
   Expected:
   
   - An already-unsubscribed message is displayed.
   - No additional update is performed.

Publication Notification Replay and Delivery Tests

1. Submit a valid publication webhook.
   
   Expected:
   
   - One event record is created.
   - One delivery record is created per confirmed subscriber.
   - Unconfirmed subscribers are excluded.

2. Submit the identical webhook again.
   
   Expected:
   
   - No duplicate event is created.
   - No duplicate recipient records are created.
   - Already-sent recipients are not sent another email.

3. Submit two identical webhooks concurrently.
   
   Expected:
   
   - Only one event is created.
   - A recipient cannot be claimed by two workers simultaneously.

4. Simulate a failed Brevo delivery.
   
   Expected:
   
   - The delivery is marked failed.
   - The attempt count is recorded.
   - The recipient can be retried.

5. Simulate a worker interruption after claiming a delivery.
   
   Expected:
   
   - The delivery remains sending until its lease expires.
   - An expired lease can be reclaimed.

6. Complete a successful delivery.
   
   Expected:
   
   - Its status becomes sent.
   - Its sent timestamp is recorded.
   - It cannot be claimed again.

7. Confirm that unsubscribed recipients are not claimed.

8. Confirm that invalid event keys and invalid RPC parameters are rejected.

9. Confirm that anonymous and authenticated users cannot directly access tracking tables or execute delivery RPCs.

10. Confirm that publication and Knowledge Hub notifications both work.

11. Confirm that failed deliveries remain available for retry and that maximum-attempt limits are respected.

12. Confirm that notification logs do not expose subscriber email addresses or secrets.

Scheduled Publication Notification Retry Security Tests

A. HMAC authentication

1. Send a POST request without authentication headers.
   
   Expected:
   
   - HTTP 401.
   - No delivery is claimed.
   - No email is sent.

2. Send a request with an incorrect signature.
   
   Expected:
   
   - HTTP 401.
   - No delivery is claimed.

3. Send a request with a modified timestamp.
   
   Expected:
   
   - HTTP 401.
   - No delivery is claimed.

4. Send a request with an expired timestamp.
   
   Expected:
   
   - HTTP 401.
   - No delivery is claimed.

5. Send a correctly signed request with a valid timestamp.
   
   Expected:
   
   - Authentication succeeds.
   - The worker processes eligible retry events.

6. Confirm that the reusable HMAC secret never appears in the scheduled HTTP headers or pg_net request queue.

7. Confirm that the signature is generated and verified using the same timestamp representation and HMAC-SHA256 algorithm.

8. Confirm that the worker rejects non-POST requests.

9. Replay a previously valid signed request within its timestamp validity window.
   
   Expected:
   
   - Authentication may succeed.
   - Already-sent deliveries are not sent again.
   - Concurrent delivery claims remain protected.

B. Scheduler security

1. Confirm that the dedicated worker secret exists in Vault before scheduling.

2. Confirm that a missing or short Vault secret causes the scheduling migration to fail closed.

3. Confirm that the scheduler uses the stable job name:
   
   "voc-publication-notification-retry"

4. Confirm that the schedule runs every five minutes.

5. Confirm that the scheduled command retrieves the secret from Vault at execution time.

6. Confirm that no reusable secret or service-role key is embedded in the migration or scheduled HTTP headers.

7. Confirm that pg_net receives only the timestamp, HMAC signature, URL, and ordinary request body.

8. Review access to pg_net request queues and logs.

9. Confirm pg_cron is installed in "pg_catalog" and that the "postgres" role has the required cron schema access.

C. Worker reliability

1. Confirm that no more than five deliveries are claimed in one batch.

2. Confirm that the worker does not begin another event when its remaining runtime budget is insufficient.

3. Simulate an email provider failure.
   
   Expected:
   
   - The delivery is marked failed when possible.
   - The delivery remains eligible for a later retry.

4. Simulate a database completion failure after a successful email provider response.
   
   Expected:
   
   - The delivery remains recoverable after lease expiry.
   - Duplicate delivery risk is documented.

5. Confirm that expired leases can be reclaimed.

6. Confirm that stale worker attempts cannot complete or overwrite a newer attempt.

7. Confirm that the maximum attempt limit is respected.

8. Confirm that both publications and Knowledge Hub events are processed.

9. Confirm that logs contain no subscriber email addresses, HMAC secrets, signatures, or provider credentials.

D. Production approval gates

- [ ] HMAC worker source reviewed.
- [ ] Scheduler migration reviewed.
- [ ] HMAC interoperability test passed.
- [ ] Timestamp expiry test passed.
- [ ] Vault secret availability verified.
- [ ] pg_cron job configuration reviewed.
- [ ] pg_net queue permissions reviewed.
- [ ] Retry and lease recovery tests passed.
- [ ] No production migration or deployment performed without explicit approval.
