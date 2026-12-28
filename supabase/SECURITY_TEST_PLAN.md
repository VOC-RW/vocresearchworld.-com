# VOC Research World — Security Hardening Review

**Branch:** `security/voc-hardening-review`

**Status:** Review only — implementation not approved for production.

**Environment:** Supabase project `wngsqgjkendxqmlgwvjy`

**Production deployment:** Not authorised.

---

## 1. Project scope

This security-hardening review covers:

- Supabase database functions and triggers.
- Row Level Security (RLS) policies and permissions.
- Webhook authentication and secret management.
- Publication notification delivery.
- Scheduled publication notification retries.
- Newsletter subscription and confirmation.
- Site visit duplicate prevention.
- Security testing and rollback procedures.
- Existing VOC Research World website compatibility.

The review must preserve existing data and working functionality.

## 2. Security objectives

The objectives are to:

1. Remove hardcoded webhook credentials from application and database source code.
2. Store webhook credentials securely using Supabase Vault and Edge Function Secrets.
3. Harden `SECURITY DEFINER` functions using an empty search path and fully qualified database references.
4. Restrict direct execution of trigger-only functions.
5. Move sensitive RLS helper functions into a non-exposed `private` schema.
6. Restrict direct access to sensitive tables, including `research_subscribers` and `site_visits`.
7. Introduce atomic subscription-confirmation claims and resend cooldowns.
8. Protect the newsletter endpoint against automated submissions.
9. Prevent duplicate site visit records without deleting historical records.
10. Introduce reliable publication notification delivery tracking.
11. Provide authenticated scheduled retries for failed notification deliveries.
12. Preserve existing website functionality and user experience.

## 3. Webhook authentication and secret management

### 3.1 Database-side secret

Vault secret name:

`voc-publication-webhook-secret`

Edge Function environment variable:

`VOC_PUBLICATION_WEBHOOK_SECRET`

The database trigger must retrieve the secret from:

`vault.decrypted_secrets`

The secret must never be hardcoded into SQL migrations, application code, or GitHub files.

### 3.2 Webhook authentication

The `research-publication-notify` Edge Function must:

- Require the `x-voc-hook-secret` header.
- Compare the supplied secret using constant-time comparison.
- Reject invalid authentication.
- Fail closed when required secrets are missing.
- Reject unsupported HTTP methods.
- Enforce request-body size limits.
- Validate incoming event structures.
- Process only supported publication transitions.

Supported source tables:

- `publications`
- `knowledge_articles`

Only transitions into `published` status should initiate a new publication notification.

### 3.3 Secret configuration

Before implementation approval:

1. Create the webhook secret in Supabase Vault.
2. Configure the matching Edge Function secret.
3. Verify that both configurations use the same secret.
4. Test successful and unsuccessful authentication.
5. Confirm that no secret values appear in Git history or application logs.

No secret creation or rotation is authorised by this review document.

## 4. Publication notification delivery architecture

### 4.1 Event identification

Publication notification events use a deterministic SHA-256 event key based on:

- Database schema.
- Source table.
- Record ID.
- Update timestamp.
- Publication transition.

This provides stable event identity for identical webhook submissions.

Identical event submissions must not create duplicate notification events or duplicate recipient delivery records.

### 4.2 Recipient snapshots

The notification system must:

- Identify confirmed subscribers.
- Exclude pending subscribers.
- Exclude unsubscribed subscribers.
- Create delivery records for the eligible recipient snapshot.
- Preserve existing delivery records when an identical event is received again.

### 4.3 Delivery tracking

Notification delivery records track:

- Event identity.
- Subscriber identity.
- Delivery status.
- Attempt count.
- Delivery lease.
- Last error.
- Successful delivery timestamp.
- Record creation and update timestamps.

Expected delivery states include:

- `pending`
- `sending`
- `sent`
- `failed`

The delivery tracking implementation must prevent multiple workers from simultaneously claiming the same active delivery.

### 4.4 Atomic delivery claims

The database claim operation must:

- Use row-level locking.
- Use `FOR UPDATE SKIP LOCKED`.
- Claim only eligible delivery records.
- Enforce the configured maximum attempt count.
- Assign a temporary delivery lease.
- Increment the attempt number.
- Prevent stale attempts from overwriting newer attempts.

The current notification worker uses a maximum batch size of five recipients and a delivery lease.

### 4.5 Delivery completion

A successful delivery must be completed using both:

- Event key.
- Subscriber ID.
- Attempt number.

The database must verify attempt ownership before marking a delivery as sent.

A stale worker must not be able to complete or overwrite a newer delivery attempt.

### 4.6 Failure handling

When email delivery fails:

- Record a generic, sanitised failure message.
- Preserve the attempt count.
- Release the delivery for a later retry when appropriate.
- Avoid storing recipient addresses, provider responses, credentials, or secrets in error messages.

The configured maximum attempt count must be respected.

### 4.7 Delivery reliability limitation

Email delivery and database completion are separate operations.

If Brevo accepts an email but the database completion operation fails, a later retry may send the same email again after the lease expires.

Therefore, this architecture reduces duplicate delivery risk but cannot guarantee exactly-once email delivery across the external provider and database.

This limitation must remain documented.

## 5. Scheduled publication notification retry worker

### 5.1 Purpose

The scheduled retry worker recovers failed, pending, and expired-lease publication notification deliveries.

It supports both:

- Publications.
- Knowledge Hub articles.

The scheduler is intended to run every five minutes.

### 5.2 Worker authentication

The retry worker uses timestamped HMAC-SHA256 authentication.

The scheduler and Edge Function must agree on:

- HMAC-SHA256.
- Timestamp representation.
- Signature construction.
- Request authentication headers.
- Timestamp validity window.

The worker must reject:

- Missing authentication.
- Invalid signatures.
- Modified timestamps.
- Expired timestamps.
- Unsupported request methods.
- Missing required configuration.

The timestamp validity window is 300 seconds.

### 5.3 Replay limitation

The current HMAC design does not implement a durable nonce-based replay-prevention mechanism.

A previously valid signed request may therefore authenticate again within the timestamp validity window.

The delivery database provides additional protection through:

- Stable event keys.
- Unique delivery identity.
- Atomic delivery claims.
- Delivery leases.
- Attempt ownership checks.
- Sent-state protection.

This reduces duplicate processing but does not eliminate the possibility of a replayed request being authenticated within its validity window.

Durable request-level replay prevention remains a potential future improvement.

### 5.4 Dedicated retry-worker secret

Vault secret name:

`voc-publication-retry-worker-secret`

The scheduled worker must retrieve the secret securely from Vault.

The secret must not be:

- Hardcoded in SQL.
- Committed to GitHub.
- Exposed in scheduled HTTP headers.
- Written into ordinary application logs.

The matching Edge Function secret must be configured separately.

### 5.5 Scheduler prerequisites

The scheduler requires:

1. `pg_cron` installed and available.
2. `pg_net` available.
3. Supabase Vault available.
4. The dedicated retry-worker secret present in Vault.
5. Correct permissions for the scheduling role.
6. Correct Edge Function URL and authentication configuration.

The scheduler migration must fail closed when the required Vault secret is missing or invalid.

The `pg_cron` installation must precede creation of the scheduled job.

Expected stable job name:

`voc-publication-notification-retry`

Expected schedule:

Every five minutes.

### 5.6 Fair event rotation

A previous retry-ordering design could repeatedly select the oldest eligible event.

A large event could therefore monopolise successive scheduler executions and delay newer events.

The corrected design uses `last_attempted_at` to improve fairness.

Event selection order:

1. Events never attempted first.
2. Events least recently attempted next.
3. Creation timestamp as a tie-breaker.
4. Event key as a stable final tie-breaker.

When a delivery batch is successfully claimed, the corresponding event's `last_attempted_at` is updated.

This allows other eligible events to receive processing opportunities rather than repeatedly selecting one older event.

Fair rotation must be tested under concurrent and high-volume retry conditions.

## 6. Newsletter subscription endpoint

The existing subscription workflow must be preserved:

- Email validation.
- Confirmation-token generation.
- Confirmation links.
- Unsubscribe links.
- Brevo integration.
- Existing sender identity.
- Brevo list ID `3`.
- Welcome email after successful confirmation.

### 6.1 Confirmation cooldown

The subscription endpoint uses atomic database operations for:

- Claiming a confirmation email.
- Enforcing the resend cooldown.
- Releasing a failed confirmation claim.

The intended cooldown is 15 minutes per email address.

The existing RPC names and their parameter contracts must remain consistent between the Edge Function and database migrations:

- `claim_research_subscription_confirmation`
- `release_research_subscription_confirmation`

Concurrent requests must not independently claim multiple confirmation sends for the same email address.

### 6.2 Public response protection

Public responses should not reveal unnecessary information about whether an email address:

- Already exists.
- Is pending confirmation.
- Is confirmed.
- Has previously unsubscribed.

### 6.3 Honeypot and request validation

The endpoint includes:

- Honeypot protection.
- Email validation.
- Request-body size restrictions.
- Generic public responses.
- Confirmation-token validation.

### 6.4 Confirmation and unsubscribe scanner protection

GET requests should display a confirmation or unsubscribe page only.

GET requests must not:

- Change subscriber status.
- Register a Brevo contact.
- Send a welcome email.
- Perform an unsubscribe operation.

The actual action must require an explicit POST submission.

Tokens must be validated again when the POST request is processed.

### 6.5 Network timeout and logging protection

Supabase REST and Brevo requests must use bounded network timeouts.

The current subscription implementation uses a 20-second timeout.

Logs must not contain:

- Raw Brevo provider-response bodies.
- Subscriber email addresses unnecessarily.
- Confirmation tokens.
- API keys.
- Secret values.
- Sensitive raw network error details.

### 6.6 Outstanding subscription abuse control

The current subscription endpoint has per-email cooldown and honeypot protection.

However, it does not yet provide durable IP-based or gateway-level rate limiting.

A person rotating email addresses may bypass a per-email cooldown.

IP-based throttling must not trust a client-controlled `x-forwarded-for` header.

Before introducing network-level rate limiting, the trusted source-IP mechanism must be verified.

The proposed control requires a reviewed implementation and appropriate database or gateway configuration.

No new paid third-party service is authorised.

This remains an outstanding security control.

## 7. Database security and RLS

Review and harden:

- `handle_new_user()`
- `prevent_profile_role_escalation()`
- `academy_mark_tavus_cvi_created()`
- `academy_release_tavus_cvi_reservation()`
- `academy_reserve_tavus_cvi()`
- `is_admin()`
- `get_site_visit_count()`
- `track_site_visit()`
- `guard_author_submission_edits()`
- `sync_published_submission_to_publication()`
- `voc_notify_new_publication()`

Requirements:

- Use an empty search path for sensitive SECURITY DEFINER functions.
- Fully qualify database objects.
- Restrict execution privileges appropriately.
- Preserve existing RLS behaviour.
- Keep sensitive helper functions in the non-exposed `private` schema.
- Prevent unauthorised direct access to protected tables.
- Preserve existing submission revision history.

The `private` schema must not be exposed through the Supabase Data API.

### 7.1 Sensitive tables

The review includes:

- `research_subscribers`
- `site_visits`
- Publication notification event tracking.
- Publication notification delivery tracking.
- `academy_video_settings`.

Anonymous and authenticated users must not gain unauthorised direct access to protected records.

Service-role operations must continue working as intended.

### 7.2 Academy protection

Existing Academy and Tavus reservation, usage-accounting, and release logic must remain intact.

No unrelated changes to Academy functionality are authorised.

## 8. Site visit duplicate prevention

The existing `site_visits` history must be preserved.

The duplicate-prevention correction must address PostgreSQL NULL uniqueness behaviour.

The intended behaviour is:

- Identical session and page combinations with `publication_id = NULL` must not create additional records.
- Identical session, page, and publication combinations must not create additional records.
- Concurrent duplicate requests must be handled safely.
- Different sessions must remain independent.
- Publication visit counters must increase only for newly inserted publication visits.

Historical site visit records must not be deleted or rewritten as part of this correction.

## 9. Website compatibility

Preserve:

- Existing VOC Research World pages.
- Existing publication and research workflows.
- Existing newsletter interface.
- Existing Academy functionality.
- Existing branding and navigation.
- Existing production domain.
- Existing publication and knowledge article content.
- Existing subscriber records.
- Existing site visit history.

Do not introduce unrelated redesigns or paid third-party services.

## 10. Outstanding security risks

The following items remain explicit review concerns:

| Risk | Status |
|---|---|
| Durable HMAC nonce/replay prevention | Not implemented |
| Trusted source-IP rate limiting | Not implemented |
| Exactly-once external email delivery | Not guaranteed |
| Retry-worker fairness | Corrected in branch; testing pending |
| Provider-response logging | Sanitisation correction prepared |
| Network timeout enforcement | Added to subscription implementation; testing pending |

These risks must not be described as fully resolved until the corresponding implementation and tests have been reviewed.

## 11. Testing requirements

The security test plan is maintained separately in:

`supabase/SECURITY_TEST_PLAN.md`

Required testing includes:

1. Valid and invalid webhook authentication.
2. Missing-secret behaviour.
3. Publication and knowledge article notification processing.
4. Duplicate event prevention.
5. Concurrent delivery claim protection.
6. Attempt ownership and stale worker protection.
7. Delivery lease expiration and recovery.
8. Maximum attempt enforcement.
9. Fair event rotation.
10. HMAC timestamp and replay behaviour.
11. Vault secret availability.
12. `pg_cron` scheduling prerequisites.
13. Subscription confirmation cooldown.
14. Confirmation and unsubscribe POST behaviour.
15. Honeypot and request-size protection.
16. Brevo failure handling.
17. Provider-response log redaction.
18. Supabase and Brevo network timeouts.
19. Site visit duplicate prevention.
20. RLS and database permission checks.
21. Academy regression tests.
22. Website navigation and publication regression tests.

**Testing status:** These tests have not been executed or certified as passing. The test plan remains a checklist for future staging verification.

## 12. Deployment prerequisites

Before any production implementation is considered, verify:

1. The webhook secret exists in Vault.
2. The matching webhook Edge Function secret is configured.
3. The retry-worker secret exists in Vault.
4. The matching retry-worker Edge Function secret is configured.
5. `pg_cron` is installed before scheduler creation.
6. `pg_net` is available.
7. Required database functions and permissions are reviewed.
8. Scheduler configuration is reviewed.
9. All migrations are reviewed in dependency order.
10. Edge Function versions are reviewed.
11. Staging tests have passed.
12. Rollback procedures are reviewed.
13. The project owner has explicitly approved implementation.

Missing prerequisites must cause the relevant operation to fail safely.

## 13. Rollback requirements

Prepare rollback procedures for:

- Database migration changes.
- Publication notification functions.
- Retry-worker functions.
- Scheduler configuration.
- Webhook secret rotation.
- Subscription cooldown changes.
- Newsletter form modifications.
- Site visit duplicate-prevention changes.

Rollback must not delete existing:

- Subscribers.
- Publications.
- Knowledge articles.
- Manuscripts.
- Research submissions.
- Academy records.
- Historical site visit records.

## 14. Review and deployment restrictions

This branch is for review only.

The following actions are not authorised by this document:

- Executing production database migrations.
- Deploying Edge Functions.
- Creating or rotating production secrets.
- Activating the retry scheduler.
- Modifying live database records.
- Merging into `main`.
- Changing live website services.

GitHub remains the source of truth for the implementation files in this review branch.

All changes must be inspected and verified before any final implementation approval.

---

**VOC Research World**

SCIENCE · INNOVATION · GLOBAL IMPACT
