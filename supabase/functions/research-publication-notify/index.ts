
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const BREVO_API_KEY = Deno.env.get("BREVO_API_KEY") ?? "";
const HOOK_SECRET =
  Deno.env.get("VOC_PUBLICATION_WEBHOOK_SECRET") ?? "";

const SITE_URL = "https://voc-research-world.runs-at.dev/";
const SENDER_EMAIL = "aolaniyan59@gmail.com";
const SENDER_NAME = "VOC Research World";

const ENDPOINT_PATH =
  "/functions/v1/research-publication-notify";

const MAX_BODY_BYTES = 1024;
const MAX_CLOCK_SKEW_SECONDS = 300;
const CLAIM_BATCH_SIZE = 5;
const CLAIM_LEASE_SECONDS = 1800;
const MAX_ATTEMPTS = 5;
const MAX_RUNTIME_MS = 90_000;
const EMAIL_TIMEOUT_MS = 20_000;

type NotificationEvent = {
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

function reply(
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

function constantTimeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const left = encoder.encode(a);
  const right = encoder.encode(b);

  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);

  for (let i = 0; i < length; i++) {
    difference |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }

  return difference === 0;
}

function isHexSignature(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}

async function createHmacSignature(
  canonicalPayload: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(HOOK_SECRET),
    {
      name: "HMAC",
      hash: "SHA-256",
    },
    false,
    ["sign"],
  );

  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(canonicalPayload),
  );

  return Array.from(new Uint8Array(signature))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function readBoundedBody(
  request: Request,
): Promise<string> {
  const reader = request.body?.getReader();

  if (!reader) {
    throw new Error("Missing request body.");
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) break;
      if (!value) continue;

      totalBytes += value.byteLength;

      if (totalBytes > MAX_BODY_BYTES) {
        try {
          await reader.cancel();
        } catch {
          // Payload limit remains enforced.
        }

        throw new Error("PAYLOAD_TOO_LARGE");
      }

      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;

  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new TextDecoder("utf-8", {
    fatal: true,
  }).decode(body);
}

async function callRpc<T>(
  functionName: string,
  parameters: Record<string, unknown>,
): Promise<T> {
  const url = new URL(
    `/rest/v1/rpc/${functionName}`,
    SUPABASE_URL,
  );

  const result = await fetch(url, {
    method: "POST",
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(parameters),
    signal: AbortSignal.timeout(20_000),
  });

  if (!result.ok) {
    throw new Error(`Database operation failed (${result.status}).`);
  }

  const raw = await result.text();

  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error("Database returned an invalid response.");
  }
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

function validEvent(
  value: unknown,
): value is NotificationEvent {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return false;
  }

  const event = value as Record<string, unknown>;

  const expectedUrl =
    event.table_name === "publications"
      ? `${SITE_URL}publications.html`
      : event.table_name === "knowledge_articles"
        ? `${SITE_URL}knowledge.html`
        : "";

  return (
    typeof event.event_key === "string" &&
    /^[0-9a-f]{64}$/.test(event.event_key) &&
    typeof event.record_id === "string" &&
    typeof event.title === "string" &&
    event.title.length > 0 &&
    event.title.length <= 300 &&
    typeof event.summary === "string" &&
    event.summary.length <= 700 &&
    typeof event.publication_url === "string" &&
    event.publication_url === expectedUrl
  );
}

async function getEvent(
  eventKey: string,
): Promise<NotificationEvent> {
  const result = await callRpc<unknown>(
    "get_publication_notification_event",
    {
      p_event_key: eventKey,
    },
  );

  if (!Array.isArray(result) || result.length !== 1) {
    throw new Error("Notification event was not found.");
  }

  if (!validEvent(result[0])) {
    throw new Error("Notification event data is invalid.");
  }

  return result[0];
}

async function consumeNonce(
  requestId: string,
): Promise<boolean> {
  const result = await callRpc<unknown>(
    "consume_publication_notification_webhook_nonce",
    {
      p_request_id: requestId,
    },
  );

  return result === true;
}

async function claimDeliveries(
  eventKey: string,
): Promise<Delivery[]> {
  const result = await callRpc<unknown>(
    "claim_publication_notification_deliveries",
    {
      p_event_key: eventKey,
      p_limit: CLAIM_BATCH_SIZE,
      p_lease_seconds: CLAIM_LEASE_SECONDS,
      p_max_attempts: MAX_ATTEMPTS,
    },
  );

  if (!Array.isArray(result)) {
    throw new Error("Delivery claim response is invalid.");
  }

  return result as Delivery[];
}

async function completeDelivery(
  eventKey: string,
  delivery: Delivery,
): Promise<boolean> {
  const result = await callRpc<unknown>(
    "complete_publication_notification_delivery",
    {
      p_event_key: eventKey,
      p_subscriber_id: delivery.subscriber_id,
      p_attempt: delivery.attempt,
    },
  );

  return result === true;
}

async function failDelivery(
  eventKey: string,
  delivery: Delivery,
): Promise<boolean> {
  const result = await callRpc<unknown>(
    "fail_publication_notification_delivery",
    {
      p_event_key: eventKey,
      p_subscriber_id: delivery.subscriber_id,
      p_attempt: delivery.attempt,
      p_error: "Email delivery failed.",
    },
  );

  return result === true;
}

async function sendEmail(
  recipient: string,
  event: NotificationEvent,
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
          ${escapeHtml(event.title)}
        </h2>

        ${
          event.summary
            ? `<p>${escapeHtml(event.summary)}</p>`
            : ""
        }

        <p style="margin:28px 0">
          <a
            href="${event.publication_url}"
            style="background:#087fb5;color:white;text-decoration:none;padding:13px 20px;border-radius:6px;display:inline-block;font-weight:bold"
          >
            Read on VOC Research World
          </a>
        </p>

        <p style="font-size:12px;color:#657987">
          You received this email because you confirmed your
          subscription to publication updates. To stop receiving
          updates, use the unsubscribe link on the website or
          contact ${SENDER_EMAIL}.
        </p>

        <p style="font-size:12px;color:#657987">
          Science · Innovation · Global Impact
        </p>
      </div>
    </div>
  `;

  const result = await fetch(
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
        subject: `New research published: ${event.title}`,
        htmlContent: html,
      }),
      signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
    },
  );

  if (!result.ok) {
    throw new Error(`Brevo delivery failed (${result.status}).`);
  }
}

async function processDeliveries(
  event: NotificationEvent,
): Promise<{
  sent: number;
  failed: number;
  unrecorded: number;
  stale: number;
  batches: number;
  limitReached: boolean;
}> {
  const startedAt = Date.now();

  let sent = 0;
  let failed = 0;
  let unrecorded = 0;
  let stale = 0;
  let batches = 0;

  while (Date.now() - startedAt < MAX_RUNTIME_MS) {
    const deliveries = await claimDeliveries(event.event_key);

    if (deliveries.length === 0) {
      return {
        sent,
        failed,
        unrecorded,
        stale,
        batches,
        limitReached: false,
      };
    }

    batches++;

    const outcomes = await Promise.all(
      deliveries.map(async (delivery) => {
        if (
          !delivery ||
          typeof delivery.subscriber_id !== "string" ||
          typeof delivery.email !== "string" ||
          !Number.isInteger(delivery.attempt) ||
          delivery.attempt < 1
        ) {
          return "invalid" as const;
        }

        try {
          await sendEmail(delivery.email, event);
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

        // If Brevo accepted the email but completion recording
        // fails, do not incorrectly mark the delivery as failed.
        try {
          const recorded = await completeDelivery(
            event.event_key,
            delivery,
          );

          return recorded
            ? "sent" as const
            : "stale" as const;
        } catch {
          return "unrecorded" as const;
        }
      }),
    );

    for (const outcome of outcomes) {
      if (outcome === "sent") sent++;
      if (outcome === "failed" || outcome === "invalid") failed++;
      if (outcome === "unrecorded") unrecorded++;
      if (outcome === "stale") stale++;
    }

    if (
      outcomes.some((outcome) =>
        outcome !== "sent"
      )
    ) {
      return {
        sent,
        failed,
        unrecorded,
        stale,
        batches,
        limitReached: true,
      };
    }
  }

  return {
    sent,
    failed,
    unrecorded,
    stale,
    batches,
    limitReached: true,
  };
}

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") {
    return reply("Method not allowed.", 405);
  }

  if (
    !SUPABASE_URL ||
    !SERVICE_KEY ||
    !BREVO_API_KEY ||
    HOOK_SECRET.length < 32 ||
    HOOK_SECRET.length > 512 ||
    HOOK_SECRET.trim() !== HOOK_SECRET
  ) {
    console.error("Publication notification configuration is invalid.");
    return reply("Service configuration unavailable.", 503);
  }

  const timestamp = request.headers.get(
    "x-voc-hook-timestamp",
  ) ?? "";

  const requestId = request.headers.get(
    "x-voc-hook-id",
  ) ?? "";

  const suppliedSignature = request.headers.get(
    "x-voc-hook-signature",
  ) ?? "";

  if (
    !/^[0-9]{10}$/.test(timestamp) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      .test(requestId) ||
    !isHexSignature(suppliedSignature)
  ) {
    return reply("Unauthorized.", 401);
  }

  const requestTime = Number(timestamp);
  const currentTime = Math.floor(Date.now() / 1000);

  if (
    Math.abs(currentTime - requestTime) >
    MAX_CLOCK_SKEW_SECONDS
  ) {
    return reply("Expired request.", 401);
  }

  const contentLength = request.headers.get("content-length");

  if (contentLength !== null) {
    const size = Number(contentLength);

    if (
      !Number.isFinite(size) ||
      size < 0 ||
      size > MAX_BODY_BYTES
    ) {
      return reply("Invalid payload size.", 413);
    }
  }

  try {
    let rawBody: string;

    try {
      rawBody = await readBoundedBody(request);
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "PAYLOAD_TOO_LARGE"
      ) {
        return reply("Payload too large.", 413);
      }

      return reply("Invalid request body.", 400);
    }

    let payload: unknown;

    try {
      payload = JSON.parse(rawBody);
    } catch {
      return reply("Invalid JSON.", 400);
    }

    if (
      !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload)
    ) {
      return reply("Invalid event payload.", 400);
    }

    const body = payload as Record<string, unknown>;

    if (
      Object.keys(body).length !== 1 ||
      typeof body.event_key !== "string" ||
      !/^[0-9a-f]{64}$/.test(body.event_key)
    ) {
      return reply("Invalid event payload.", 400);
    }

    const canonicalPayload = [
      "POST",
      ENDPOINT_PATH,
      timestamp,
      requestId,
      body.event_key,
    ].join("\n");

    const expectedSignature =
      await createHmacSignature(canonicalPayload);

    if (
      !constantTimeEqual(
        expectedSignature,
        suppliedSignature,
      )
    ) {
      return reply("Unauthorized.", 401);
    }

    // A valid signed request ID can only be consumed once.
    // Fail closed if the nonce database operation fails.
    const nonceAccepted = await consumeNonce(requestId);

    if (!nonceAccepted) {
      return reply("Request already used or rejected.", 409);
    }

    const event = await getEvent(body.event_key);
    const result = await processDeliveries(event);

    const retryRequired =
      result.limitReached ||
      result.failed > 0 ||
      result.unrecorded > 0 ||
      result.stale > 0;

    console.log(JSON.stringify({
      event: "publication_notification_processed",
      table: event.table_name,
      sent: result.sent,
      failed: result.failed,
      unrecorded: result.unrecorded,
      stale: result.stale,
      batches: result.batches,
      retry_required: retryRequired,
    }));

    return reply(
      retryRequired
        ? "Notification processing stopped with deliveries potentially remaining."
        : "Publication notification processing completed.",
      retryRequired ? 202 : 200,
      {
        sent: result.sent,
        failed: result.failed,
        unrecorded: result.unrecorded,
        stale: result.stale,
        retry_required: retryRequired,
      },
    );
  } catch (error) {
    console.error(
      "Publication notification processing failed:",
      error instanceof Error
        ? error.message
        : "Unknown internal error.",
    );

    return reply(
      "Could not process publication notification.",
      500,
    );
  }
});
