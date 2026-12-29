
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const BREVO_API_KEY = Deno.env.get("BREVO_API_KEY") ?? "";
const RETRY_SECRET = Deno.env.get("VOC_PUBLICATION_RETRY_SECRET") ?? "";

const SENDER_EMAIL = "aolaniyan59@gmail.com";
const SENDER_NAME = "VOC Research World";

const MAX_EVENTS = 10;
const CLAIM_BATCH_SIZE = 5;
const CLAIM_LEASE_SECONDS = 1800;
const MAX_ATTEMPTS = 5;

const EMAIL_TIMEOUT_MS = 20000;
const RPC_TIMEOUT_MS = 20000;

const WORKER_BUDGET_MS = 110000;
const MIN_EVENT_BUDGET_MS = 85000;
const MAX_CLOCK_SKEW_SECONDS = 300;

const RETRY_ENDPOINT =
  "/functions/v1/publication-notification-retry";

type RetryEvent = {
  event_key: string;
  table_name: string;
  record_id: string;
  title: string;
  summary: string;
  publication_url: string;
};

type Delivery = {
  subscriber_id: string;
  email: string;
  attempt: number;
};

function jsonResponse(
  message: string,
  status = 200,
  extra: Record<string, unknown> = {},
): Response {
  return new Response(JSON.stringify({ message, ...extra }), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function constantTimeEqual(
  expected: Uint8Array,
  supplied: Uint8Array,
): boolean {
  if (expected.length !== supplied.length) return false;

  let difference = 0;

  for (let i = 0; i < expected.length; i++) {
    difference |= expected[i] ^ supplied[i];
  }

  return difference === 0;
}

function hexToBytes(value: string): Uint8Array | null {
  if (!/^[0-9a-f]{64}$/.test(value)) return null;

  const result = new Uint8Array(32);

  for (let i = 0; i < 32; i++) {
    result[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  }

  return result;
}

function isValidRequestId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
    value,
  );
}

async function verifyRequestSignature(
  timestamp: string,
  requestId: string,
  method: string,
  pathname: string,
  suppliedSignature: string,
): Promise<boolean> {
  if (
    !RETRY_SECRET ||
    RETRY_SECRET.length < 32 ||
    !/^[0-9]{10}$/.test(timestamp) ||
    !isValidRequestId(requestId) ||
    method !== "POST" ||
    pathname !== RETRY_ENDPOINT
  ) {
    return false;
  }

  const suppliedTimestamp = Number(timestamp);

  if (!Number.isSafeInteger(suppliedTimestamp)) {
    return false;
  }

  const currentTimestamp = Math.floor(Date.now() / 1000);

  if (
    Math.abs(currentTimestamp - suppliedTimestamp) >
    MAX_CLOCK_SKEW_SECONDS
  ) {
    return false;
  }

  const suppliedBytes = hexToBytes(suppliedSignature);

  if (!suppliedBytes) return false;

  const signedPayload = [
    method,
    pathname,
    timestamp,
    requestId,
  ].join("\n");

  const encoder = new TextEncoder();

  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(RETRY_SECRET),
    {
      name: "HMAC",
      hash: "SHA-256",
    },
    false,
    ["sign"],
  );

  const expectedSignature = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      encoder.encode(signedPayload),
    ),
  );

  return constantTimeEqual(
    expectedSignature,
    suppliedBytes,
  );
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]!);
}

async function callRpc<T>(
  functionName: string,
  parameters: Record<string, unknown>,
): Promise<T> {
  const url = new URL(
    `/rest/v1/rpc/${functionName}`,
    SUPABASE_URL,
  );

  const response = await fetch(url, {
    method: "POST",
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(parameters),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(
      `Database operation failed (${response.status}).`,
    );
  }

  const raw = await response.text();

  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error("Database returned an invalid response.");
  }
}

async function consumeRequestNonce(
  requestId: string,
): Promise<boolean> {
  return await callRpc<boolean>(
    "consume_publication_notification_retry_nonce",
    {
      p_request_id: requestId,
    },
  );
}

async function getRetryableEvents(): Promise<RetryEvent[]> {
  const result = await callRpc<RetryEvent[]>(
    "list_retryable_publication_notification_events",
    {
      p_limit: MAX_EVENTS,
      p_max_attempts: MAX_ATTEMPTS,
    },
  );

  if (!Array.isArray(result)) {
    throw new Error("Invalid retry event response.");
  }

  return result;
}

async function claimDeliveries(
  eventKey: string,
): Promise<Delivery[]> {
  const result = await callRpc<Delivery[]>(
    "claim_publication_notification_deliveries",
    {
      p_event_key: eventKey,
      p_limit: CLAIM_BATCH_SIZE,
      p_lease_seconds: CLAIM_LEASE_SECONDS,
      p_max_attempts: MAX_ATTEMPTS,
    },
  );

  if (!Array.isArray(result)) {
    throw new Error("Invalid delivery claim response.");
  }

  return result;
}

async function sendEmail(
  recipient: string,
  title: string,
  summary: string,
  link: string,
): Promise<void> {
  const html = `
    <div style="font-family:Arial,sans-serif;line-height:1.7;color:#142c3d;max-width:640px;margin:auto">
      <div style="background:#061827;padding:24px;border-radius:10px 10px 0 0;color:white">
        <p style="margin:0;color:#60d2d6;letter-spacing:.12em;font-weight:bold">
          VOC RESEARCH WORLD
        </p>
        <h1 style="font-size:24px;margin:12px 0 0">
          New research published
        </h1>
      </div>

      <div style="padding:24px;border:1px solid #dce7ed;border-top:0;border-radius:0 0 10px 10px">
        <p>A new research publication is now available:</p>

        <h2 style="font-size:20px;color:#061827">
          ${escapeHtml(title)}
        </h2>

        ${summary ? `<p>${escapeHtml(summary)}</p>` : ""}

        <p style="margin:28px 0">
          <a href="${link}"
             style="background:#087fb5;color:white;text-decoration:none;padding:13px 20px;border-radius:6px;display:inline-block;font-weight:bold">
            Read on VOC Research World
          </a>
        </p>

        <p style="font-size:12px;color:#657987">
          You received this email because you confirmed your
          subscription to publication updates. To stop receiving
          updates, use the unsubscribe link on the website or
          contact us at ${SENDER_EMAIL}.
        </p>

        <p style="font-size:12px;color:#657987">
          Science · Innovation · Global Impact
        </p>
      </div>
    </div>
  `;

  const response = await fetch(
    "https://api.brevo.com/v3/smtp/email",
    {
      method: "POST",
      headers: {
        "api-key": BREVO_API_KEY,
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        sender: {
          name: SENDER_NAME,
          email: SENDER_EMAIL,
        },
        to: [{ email: recipient }],
        subject: `New research published: ${title}`,
        htmlContent: html,
      }),
      signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
    },
  );

  if (!response.ok) {
    throw new Error(
      `Email provider rejected the request (${response.status}).`,
    );
  }
}

async function completeDelivery(
  eventKey: string,
  delivery: Delivery,
): Promise<boolean> {
  return await callRpc<boolean>(
    "complete_publication_notification_delivery",
    {
      p_event_key: eventKey,
      p_subscriber_id: delivery.subscriber_id,
      p_attempt: delivery.attempt,
    },
  );
}

async function failDelivery(
  eventKey: string,
  delivery: Delivery,
): Promise<boolean> {
  return await callRpc<boolean>(
    "fail_publication_notification_delivery",
    {
      p_event_key: eventKey,
      p_subscriber_id: delivery.subscriber_id,
      p_attempt: delivery.attempt,
      p_error: "Scheduled notification delivery failed.",
    },
  );
}

async function processEvent(
  event: RetryEvent,
): Promise<{
  sent: number;
  failed: number;
  stale: number;
  unrecorded: number;
}> {
  const deliveries = await claimDeliveries(event.event_key);

  if (deliveries.length === 0) {
    return {
      sent: 0,
      failed: 0,
      stale: 0,
      unrecorded: 0,
    };
  }

  const results = await Promise.all(
    deliveries.map(async (delivery) => {
      if (
        typeof delivery.subscriber_id !== "string" ||
        typeof delivery.email !== "string" ||
        !Number.isInteger(delivery.attempt) ||
        delivery.attempt < 1
      ) {
        return "invalid" as const;
      }

      try {
        await sendEmail(
          delivery.email,
          event.title,
          event.summary,
          event.publication_url,
        );
      } catch {
        try {
          const recorded = await failDelivery(
            event.event_key,
            delivery,
          );

          return recorded
            ? "failed" as const
            : "stale" as const;
        } catch {
          return "unrecorded" as const;
        }
      }

      try {
        const completed = await completeDelivery(
          event.event_key,
          delivery,
        );

        return completed
          ? "sent" as const
          : "unrecorded" as const;
      } catch {
        return "unrecorded" as const;
      }
    }),
  );

  return {
    sent: results.filter(
      (item) => item === "sent",
    ).length,

    failed: results.filter(
      (item) => item === "failed" || item === "invalid",
    ).length,

    stale: results.filter(
      (item) => item === "stale",
    ).length,

    unrecorded: results.filter(
      (item) => item === "unrecorded",
    ).length,
  };
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return jsonResponse("Method not allowed.", 405);
  }

  if (
    !SUPABASE_URL ||
    !SERVICE_KEY ||
    !BREVO_API_KEY ||
    !RETRY_SECRET ||
    RETRY_SECRET.length < 32
  ) {
    console.error("Retry worker configuration is incomplete.");
    return jsonResponse("Service configuration unavailable.", 503);
  }

  // Enforce the request-size limit before buffering the body.
  const contentLengthHeader =
    req.headers.get("content-length");

  if (contentLengthHeader !== null) {
    if (!/^[0-9]+$/.test(contentLengthHeader)) {
      return jsonResponse("Invalid request size.", 413);
    }

    const contentLength = Number(contentLengthHeader);

    if (
      !Number.isSafeInteger(contentLength) ||
      contentLength > 4096
    ) {
      return jsonResponse("Invalid request size.", 413);
    }
  }

  // Read incrementally so chunked requests cannot bypass
  // the size limit by omitting Content-Length.
  try {
    const reader = req.body?.getReader();

    if (!reader) {
      return jsonResponse("Invalid request body.", 400);
    }

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    while (true) {
      const { done, value } = await reader.read();

      if (done) break;

      totalBytes += value.byteLength;

      if (totalBytes > 4096) {
        await reader.cancel().catch(() => undefined);
        return jsonResponse("Invalid request size.", 413);
      }

      chunks.push(value);
    }

    const bodyBytes = new Uint8Array(totalBytes);
    let offset = 0;

    for (const chunk of chunks) {
      bodyBytes.set(chunk, offset);
      offset += chunk.byteLength;
    }

    const bodyText = new TextDecoder(
      "utf-8",
      { fatal: true },
    ).decode(bodyBytes);

    const body = JSON.parse(bodyText);

    if (
      body === null ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).length !== 0
    ) {
      return jsonResponse("Invalid request body.", 400);
    }
  } catch {
    return jsonResponse("Invalid request body.", 400);
  }

  const timestamp =
    req.headers.get("x-voc-retry-timestamp") ?? "";

  const requestId =
    req.headers.get("x-voc-retry-id") ?? "";

  const signature =
    req.headers.get("x-voc-retry-signature") ?? "";

  const pathname = new URL(req.url).pathname;

  try {
    const authenticated = await verifyRequestSignature(
      timestamp,
      requestId,
      req.method,
      pathname,
      signature,
    );

    if (!authenticated) {
      return jsonResponse("Unauthorized.", 401);
    }
  } catch {
    console.error("Retry worker authentication failed.");
    return jsonResponse("Unauthorized.", 401);
  }

  // Atomically consume the nonce before processing any events.
  // Database errors fail closed.
  try {
    const nonceConsumed = await consumeRequestNonce(requestId);

    if (nonceConsumed !== true) {
      return jsonResponse("Request already used.", 409);
    }
  } catch {
    console.error("Retry worker nonce verification failed.");
    return jsonResponse("Authentication service unavailable.", 503);
  }

  const deadline = performance.now() + WORKER_BUDGET_MS;

  try {
    const events = await getRetryableEvents();

    let totalSent = 0;
    let totalFailed = 0;
    let totalStale = 0;
    let totalUnrecorded = 0;
    let processedEvents = 0;
    let stoppedForTime = false;

    for (const event of events) {
      if (
        deadline - performance.now() <
        MIN_EVENT_BUDGET_MS
      ) {
        stoppedForTime = true;
        break;
      }

      if (
        typeof event.event_key !== "string" ||
        !/^[0-9a-f]{64}$/.test(event.event_key) ||
        !["publications", "knowledge_articles"].includes(
          event.table_name,
        ) ||
        typeof event.record_id !== "string" ||
        typeof event.title !== "string" ||
        event.title.length > 300 ||
        typeof event.summary !== "string" ||
        event.summary.length > 700 ||
        ![
          "https://voc-research-world.runs-at.dev/publications.html",
          "https://voc-research-world.runs-at.dev/knowledge.html",
        ].includes(event.publication_url)
      ) {
        console.error("Invalid retry event record encountered.");
        continue;
      }

      const result = await processEvent(event);

      totalSent += result.sent;
      totalFailed += result.failed;
      totalStale += result.stale;
      totalUnrecorded += result.unrecorded;
      processedEvents++;
    }

    console.log(JSON.stringify({
      event: "publication_notification_retry_completed",
      events_found: events.length,
      events_processed: processedEvents,
      stopped_for_time: stoppedForTime,
      sent: totalSent,
      failed: totalFailed,
      stale: totalStale,
      unrecorded: totalUnrecorded,
    }));

    return jsonResponse(
      "Scheduled notification retry completed.",
      200,
      {
        events_found: events.length,
        events_processed: processedEvents,
        stopped_for_time: stoppedForTime,
        sent: totalSent,
        failed: totalFailed,
        stale: totalStale,
        unrecorded: totalUnrecorded,
      },
    );
  } catch {
    console.error("Publication retry worker failed.");

    return jsonResponse(
      "Scheduled retry could not be completed.",
      500,
    );
  }
});
