VOC Research World — Security Test Plan

Branch: "security/voc-hardening-review"

Status: Pre-implementation review — tests not yet executed.

Environment: Supabase staging/test environment before production.

Production deployment: Not authorised.

Important: This document defines tests to be performed. An unchecked item does not represent a passed test. No production database migrations, Edge Function deployments, secret creation, or live service modifications are authorised.

---

1. Database access and permissions

- [ ] Anonymous users cannot directly read "research_subscribers".
- [ ] Anonymous users cannot directly modify "research_subscribers".
- [ ] Anonymous users cannot directly read or modify "site_visits".
- [ ] Authenticated users cannot gain unauthorised access to protected subscriber records.
- [ ] Authenticated users cannot gain unauthorised access to site visit records.
- [ ] Service-role operations continue working.
- [ ] "academy_video_settings" remains service-role-only.
- [ ] The "private" schema is not exposed through the Supabase Data API.
- [ ] Existing RLS policies continue to enforce their intended restrictions.
- [ ] Publication notification event tracking tables are protected.
- [ ] Publication notification delivery tracking tables are protected.
- [ ] Unauthorised users cannot execute privileged notification RPC functions.

2. Database function security

- [ ] Sensitive "SECURITY DEFINER" functions use an empty search path.
- [ ] Database references are fully schema-qualified.
- [ ] Trigger-only functions cannot be directly executed by ordinary users.
- [ ] "is_admin()" continues working for authorised administrators.
- [ ] "get_site_visit_count()" remains restricted to administrators.
- [ ] "track_site_visit()" continues recording valid visits.
- [ ] Unknown or missing profile roles cannot bypass author-edit restrictions.
- [ ] Submission revision history is preserved.
- [ ] Publication synchronisation triggers continue working.
- [ ] Existing Academy reservation and release functions continue working.
- [ ] Function ownership and execution privileges are reviewed.
- [ ] No unauthorised privilege escalation is possible through database functions.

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
- [ ] Unsupported HTTP methods are rejected.
- [ ] Only supported publication transitions initiate notifications.
- [ ] Logs do not expose secrets or subscriber email addresses.
- [ ] Authentication failures do not create notification delivery records.

4. Newsletter subscription

4.1 Normal subscription workflow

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
- [ ] The existing Brevo list ID "3" is preserved.
- [ ] Existing sender identity is preserved.

4.2 Request validation and abuse protection

- [ ] Honeypot submissions are handled safely.
- [ ] Request-size restrictions work correctly.
- [ ] Email validation works correctly.
- [ ] Invalid requests do not create unwanted subscriber records.
- [ ] Public responses do not reveal unnecessary subscriber information.
- [ ] Repeated requests for different email addresses are assessed for abuse.
- [ ] The endpoint does not trust client-controlled "x-forwarded-for" values as authenticated source IP information.

4.3 Outstanding IP-based rate limiting

Status: Not implemented.

- [ ] Verify the trusted source-IP mechanism before designing IP-based throttling.
- [ ] Confirm that untrusted client-supplied forwarding headers cannot bypass the mechanism.
- [ ] Prepare a reviewed rate-limiting design.
- [ ] Review the required database or gateway changes.
- [ ] Verify that legitimate subscribers are not incorrectly blocked.

Important: These tests cannot be marked as passed until a trusted source-IP mechanism and an approved rate-limiting implementation exist.

No new paid third-party service is authorised.

5. Confirmation and unsubscribe scanner protection

5.1 Confirmation link

- [ ] Open a valid confirmation link using GET.

Expected:

- Confirmation page is displayed.

- Subscriber status remains pending.

- Brevo is not called.

- No welcome email is sent.

- [ ] Submit the confirmation form using POST.

Expected:

- Token is validated again.
- Brevo contact is registered.
- Subscriber status changes to confirmed.
- Welcome email is sent only once.

5.2 Unsubscribe link

- [ ] Open a valid unsubscribe link using GET.

Expected:

- Unsubscribe confirmation page is displayed.

- Subscriber status remains unchanged.

- [ ] Submit the unsubscribe form using POST.

Expected:

- Token is validated again.
- Subscriber status changes to unsubscribed.

5.3 Invalid and previously used tokens

- [ ] Submit an invalid or expired token.
- [ ] Open an already-used confirmation link.
- [ ] Open an already-used unsubscribe link.

Expected:

- Invalid requests are rejected safely.
- Already-confirmed subscribers do not receive duplicate welcome emails.
- Already-unsubscribed subscribers do not trigger unnecessary updates.
- No unauthorised subscriber record changes occur.

6. Publication notification event and delivery tests

6.1 Event creation

- [ ] Submit a valid publication webhook.

Expected:

- One event record is created.

- One delivery record is created per confirmed subscriber.

- Pending subscribers are excluded.

- Unsubscribed subscribers are excluded.

- [ ] Submit the identical webhook again.

Expected:

- No duplicate event is created.

- No duplicate recipient records are created.

- Already-sent recipients are not sent another email.

- [ ] Submit two identical webhooks concurrently.

Expected:

- Only one event is created.
- Duplicate delivery records are prevented.
- A recipient cannot be claimed by two workers simultaneously.

6.2 Delivery claim protection

- [ ] Confirm that database claims use row-level locking.
- [ ] Confirm that "FOR UPDATE SKIP LOCKED" is used where required.
- [ ] Confirm that no more than five recipients are claimed per batch.
- [ ] Confirm that an active delivery lease prevents another worker from claiming the same delivery.
- [ ] Confirm that attempt numbers increase correctly.
- [ ] Confirm that the maximum attempt count is enforced.
- [ ] Confirm that expired leases can be reclaimed.
- [ ] Confirm that stale workers cannot overwrite newer attempts.

6.3 Delivery completion and failure

- [ ] Complete a successful delivery.

Expected:

- Status becomes sent.

- Sent timestamp is recorded.

- Delivery cannot be claimed again.

- [ ] Simulate a failed Brevo delivery.

Expected:

- Failure is recorded safely.

- Attempt count is preserved.

- Delivery can be retried when eligible.

- [ ] Simulate a worker interruption after claiming a delivery.

Expected:

- Delivery remains sending until its lease expires.

- An expired lease can be reclaimed.

- [ ] Simulate a database completion failure after successful email acceptance.

Expected:

- Delivery remains recoverable after lease expiry.
- Duplicate email delivery risk remains documented.

6.4 Recipient eligibility and access control

- [ ] Unsubscribed recipients are not claimed.
- [ ] Pending subscribers are not claimed.
- [ ] Invalid event keys are rejected.
- [ ] Invalid RPC parameters are rejected.
- [ ] Anonymous users cannot access tracking tables.
- [ ] Authenticated users cannot execute privileged delivery RPCs.
- [ ] Publications and Knowledge Hub events are both processed.

7. Scheduled publication notification retry worker

7.1 HMAC authentication

- [ ] Send a POST request without authentication headers.

Expected:

- HTTP 401.

- No delivery is claimed.

- No email is sent.

- [ ] Send a request with an incorrect signature.

Expected:

- HTTP 401.

- No delivery is claimed.

- [ ] Send a request with a modified timestamp.

Expected:

- HTTP 401.

- No delivery is claimed.

- [ ] Send a request with an expired timestamp.

Expected:

- HTTP 401.

- No delivery is claimed.

- [ ] Send a correctly signed request with a valid timestamp.

Expected:

- Authentication succeeds.

- The worker processes eligible retry events.

- [ ] Confirm that the HMAC secret never appears in scheduled HTTP headers or ordinary logs.

- [ ] Confirm that the signature is generated and verified using the same timestamp representation and HMAC-SHA256 algorithm.

- [ ] Confirm that the worker rejects non-POST requests.

- [ ] Confirm that missing configuration causes safe failure.


  
7.2 Durable nonce and replay protection

Status: Implemented on the review branch. Runtime verification pending.

The scheduler generates a fresh UUID request ID for every invocation. The Edge Function verifies the HMAC-SHA256 signature and timestamp, then atomically consumes the request ID through the restricted database RPC before retrieving or processing retry events.

- [ ] Send a correctly signed request with a fresh UUID request ID.

Expected:
- Authentication succeeds.
- The nonce is stored.
- Eligible retry events can be processed.

- [ ] Replay the exact same signed request and request ID.

Expected:
- HTTP 409.
- No additional event retrieval or delivery processing occurs.

- [ ] Send two concurrent requests using the same valid request ID.

Expected:
- Only one request successfully consumes the nonce.
- The other request receives HTTP 409.
- The database primary key prevents duplicate nonce consumption.

- [ ] Send a request with an invalid UUID format.

Expected:
- HTTP 401.
- No nonce is consumed.
- No delivery is claimed.

- [ ] Modify the HTTP method, endpoint path, timestamp, request ID or signature without regenerating the correct signature.

Expected:
- HTTP 401.
- No nonce is consumed.
- No delivery is claimed.

- [ ] Send a request with a timestamp outside the permitted 300-second window.

Expected:
- HTTP 401.
- No nonce is consumed.

- [ ] Simulate the nonce RPC returning false.

Expected:
- HTTP 409.
- No retry events are retrieved.

- [ ] Simulate a nonce RPC error or timeout.

Expected:
- HTTP 503.
- The worker fails closed.
- No retry events are retrieved or processed.

- [ ] Verify that nonce records older than one day are cleaned up.
- [ ] Verify that recent nonce records are retained.
- [ ] Verify that only service_role can execute the nonce RPC.
- [ ] Verify that ordinary roles cannot directly access the nonce table.
- [ ] Verify that the scheduler generates a new UUID on every invocation.
- [ ] Verify that the scheduler and Edge Function use exactly the same canonical HMAC payload.
- [ ] Test the 4 KB request-body limit with and without Content-Length.

Testing status: Pending. Implementation has been prepared and statically reviewed. No runtime test has been certified as passing.


7.3 Scheduler security

- [ ] Confirm that the dedicated retry-worker secret exists in Vault before scheduling.
- [ ] Confirm that a missing or invalid Vault secret causes the scheduling migration to fail closed.
- [ ] Confirm that the scheduler uses the stable job name:

"voc-publication-notification-retry"

- [ ] Confirm that the intended schedule is every five minutes.
- [ ] Confirm that the scheduled command retrieves the secret from Vault at execution time.
- [ ] Confirm that no reusable secret or service-role key is embedded in the migration.
- [ ] Confirm that no reusable secret is exposed in scheduled HTTP headers.
- [ ] Confirm that "pg_net" receives only the required request authentication information, URL and ordinary request body.
- [ ] Review access to "pg_net" request queues and logs.
- [ ] Confirm "pg_cron" is installed in the expected schema.
- [ ] Confirm that the scheduling role has the required permissions.

7.4 Worker reliability

- [ ] Confirm that no more than five deliveries are claimed in one batch.
- [ ] Confirm that the worker does not begin another event when its remaining runtime budget is insufficient.
- [ ] Simulate an email provider failure.
- [ ] Simulate a database completion failure after successful email acceptance.
- [ ] Confirm that expired leases can be reclaimed.
- [ ] Confirm that stale worker attempts cannot complete or overwrite a newer attempt.
- [ ] Confirm that the maximum attempt limit is respected.
- [ ] Confirm that both Publications and Knowledge Hub events are processed.
- [ ] Confirm that logs contain no subscriber email addresses, HMAC secrets, signatures or provider credentials.

8. Retry-worker fairness tests

Purpose: Verify that large or older notification events cannot monopolise successive scheduler executions.

The corrected event-selection order is:

1. Events never attempted first.
2. Events least recently attempted next.
3. Creation timestamp as a tie-breaker.
4. Event key as a stable final tie-breaker.

8.1 Basic fairness

- [ ] Create multiple eligible notification events in a controlled staging environment.
- [ ] Include an older event with many outstanding recipients.
- [ ] Include newer events with outstanding recipients.
- [ ] Run the retry-selection process repeatedly.

Expected:

- Events never attempted receive priority.
- Events with older "last_attempted_at" receive processing opportunities.
- A large older event does not permanently monopolise every scheduler execution.
- Eligible newer events are eventually selected.

8.2 Fairness after successful claims

- [ ] Confirm that "last_attempted_at" is updated when an event's delivery batch is successfully claimed.
- [ ] Confirm that failed or ineligible claims do not incorrectly advance fairness tracking.
- [ ] Confirm that stable tie-breaking works when timestamps are identical.
- [ ] Confirm that event ordering remains deterministic.

8.3 Concurrent and high-volume conditions

- [ ] Test multiple eligible events under concurrent worker execution.
- [ ] Test an event with substantially more recipients than the batch size.
- [ ] Test several smaller events alongside a large event.
- [ ] Confirm that multiple workers cannot claim the same active delivery.
- [ ] Confirm that fair event rotation remains effective across successive scheduler runs.

Testing status: Pending. The branch correction has been prepared, but fairness has not yet been certified through execution.

9. Provider-response logging and sensitive information

Purpose: Prevent subscriber information and provider responses from leaking into application logs.

9.1 Brevo response protection

- [ ] Simulate a Brevo API failure containing a subscriber email address.
- [ ] Simulate a Brevo API failure containing provider diagnostic details.
- [ ] Inspect application logs after the failure.

Expected:

- Raw provider-response bodies are not logged.
- Subscriber email addresses are not unnecessarily exposed.
- Confirmation tokens are not logged.
- API keys and secrets are not logged.
- Only sanitised operational information is recorded.

9.2 Error handling

- [ ] Simulate a network exception during a Brevo request.
- [ ] Simulate a network exception during a Supabase REST request.
- [ ] Confirm that raw exception details are not exposed in ordinary logs.
- [ ] Confirm that public responses do not reveal sensitive internal information.
- [ ] Confirm that failed requests remain safely recoverable where appropriate.

9.3 Static source inspection

- [ ] Inspect the subscription Edge Function for raw provider-response logging.
- [ ] Confirm that raw response bodies are not written to logs.
- [ ] Confirm that sensitive error objects are not converted into unrestricted strings for logging.
- [ ] Confirm that diagnostic logging uses sanitised status and operation information.

10. Network timeout tests

The current subscription implementation is intended to use a 20-second network timeout.

10.1 Supabase REST requests

- [ ] Confirm that relevant Supabase REST requests use bounded timeouts.
- [ ] Simulate a delayed Supabase REST response.
- [ ] Confirm that the request aborts when the configured timeout is reached.
- [ ] Confirm that timeout errors are handled safely.
- [ ] Confirm that confirmation claims are released correctly when applicable.

10.2 Brevo requests

- [ ] Confirm that relevant Brevo requests use bounded timeouts.
- [ ] Simulate a delayed Brevo response.
- [ ] Confirm that the request aborts when the configured timeout is reached.
- [ ] Confirm that timeout errors do not expose provider credentials or subscriber information.
- [ ] Confirm that failed confirmation claims can be released safely.
- [ ] Confirm that a timeout does not cause uncontrolled repeated requests.

10.3 Static implementation checks

- [ ] Confirm that the timeout constant is configured as intended.
- [ ] Confirm that Supabase REST fetch calls receive the timeout signal.
- [ ] Confirm that Brevo fetch calls receive the timeout signal.
- [ ] Confirm that timeout handling does not break the existing subscription workflow.

Testing status: Implementation review prepared; runtime timeout tests pending.

11. Site visit duplicate prevention tests

Important: All historical "site_visits" records must remain unchanged.

11.1 Null publication ID

Submit the same "session_key" and "page_path" with "publication_id = NULL" twice.

Expected:

- First request returns true.
- Second request returns false.
- Only one new record is created.

11.2 Publication visit

Submit the same "session_key", "page_path" and "publication_id" twice.

Expected:

- First request returns true.
- Second request returns false.
- Only one new record is created.

11.3 Concurrent requests

Submit simultaneous requests for the same "session_key", "page_path" and "publication_id = NULL".

Expected:

- Only one new record is created.

11.4 Independent sessions

Submit requests with different session keys.

Expected:

- Independent visits are recorded.

11.5 Historical data and counters

- [ ] Confirm all historical "site_visits" records remain unchanged.
- [ ] Confirm publication views increase only for newly inserted publication visits.
- [ ] Confirm anonymous visitor tracking still works.
- [ ] Confirm unauthorised direct table access remains denied.
- [ ] Confirm no historical visit records are deleted or rewritten.

12. Website regression tests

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
- [ ] Existing production domain continues working.
- [ ] Existing publication and knowledge article content remains intact.

13. Secret configuration and rotation checks

These are staging preparation checks only. No production secret creation or rotation is authorised.

- [ ] Verify the webhook secret exists in the intended staging Vault environment.
- [ ] Verify the matching staging Edge Function secret configuration.
- [ ] Verify the retry-worker secret exists in the intended staging Vault environment.
- [ ] Verify the matching staging retry-worker Edge Function secret configuration.
- [ ] Confirm that secret values are not present in GitHub source files.
- [ ] Confirm that secret values are not exposed in logs.
- [ ] Review secret rotation procedures before any authorised staging test.
- [ ] Confirm that old credentials are rejected after an approved rotation test.

14. Final approval gates

- [ ] Migration files reviewed.
- [ ] Edge Function source reviewed.
- [ ] Database function dependencies verified.
- [ ] RLS and database permission behaviour verified.
- [ ] Newsletter regression tests passed.
- [ ] Provider-response log redaction tests passed.
- [ ] Network timeout tests passed.
- [ ] Retry fairness tests passed.
- [ ] HMAC interoperability and timestamp expiry tests passed.
- [ ] Site visit duplicate-prevention tests passed.
- [ ] Academy regression tests passed.
- [ ] Website navigation and publication regression tests passed.
- [ ] Rollback procedure reviewed.
- [ ] All outstanding security risks documented.
- [ ] Final implementation explicitly approved by the project owner.

15. Outstanding security risks

The following controls must remain explicitly identified until their implementation and testing are verified.

Security concern| Current status
Durable HMAC nonce/replay prevention| Implemented on review branch; runtime testing pending
Trusted source-IP rate limiting| Not implemented
Exactly-once external email delivery| Not guaranteed
Retry-worker fairness| Correction prepared; testing pending
Provider-response logging| Sanitisation correction prepared; testing pending
Network timeout enforcement| Added to subscription implementation; testing pending

A documented test is not evidence of a successful test.

No outstanding risk should be described as fully resolved without supporting implementation and test evidence.

16. Testing execution record

Record actual staging test execution here when authorised.

Test area| Execution status| Evidence/reference
Database permissions and RLS| Not executed| Pending
Database function security| Not executed| Pending
Webhook authentication| Not executed| Pending
Newsletter subscription| Not executed| Pending
Confirmation/unsubscribe protection| Not executed| Pending
Notification delivery| Not executed| Pending
HMAC authentication| Not executed| Pending
Scheduler security| Not executed| Pending
Retry fairness| Not executed| Pending
Provider-response log redaction| Not executed| Pending
Network timeout enforcement| Not executed| Pending
Site visit duplicate prevention| Not executed| Pending
Website regression| Not executed| Pending
Academy regression| Not executed| Pending

Current testing declaration:

No tests in this document have been executed or certified as passing. All test results remain pending until actual staging execution and evidence review.

---

17. Review and deployment restrictions

This branch is for review only.

The following actions are not authorised by this document:

- Executing production database migrations.
- Deploying Edge Functions.
- Creating or rotating production secrets.
- Activating the retry scheduler.
- Modifying live database records.
- Merging into "main".
- Changing live website services.
- Deleting or rewriting historical records.

All testing requiring database writes, external email delivery, or scheduler activation must first be explicitly authorised and performed in an appropriate staging environment.

GitHub remains the source of truth for implementation files in this review branch.

All changes must be inspected and verified before final implementation approval.

---

VOC Research World

SCIENCE · INNOVATION · GLOBAL IMPACT
