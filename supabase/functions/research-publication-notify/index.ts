
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const BREVO_API_KEY = Deno.env.get("BREVO_API_KEY") ?? "";
const HOOK_SECRET = Deno.env.get("VOC_PUBLICATION_WEBHOOK_SECRET") ?? "";

const SITE_URL = "https://voc-research-world.runs-at.dev/";
const SENDER_EMAIL = "aolaniyan59@gmail.com";
const SENDER_NAME = "VOC Research World";

const PAGE_SIZE = 500;
const MAX_SUBSCRIBERS = 50000;
const MAX_PAYLOAD_BYTES = 1_000_000;

const CLAIM_BATCH_SIZE = 5;
const CLAIM_LEASE_SECONDS = 1800;
const MAX_ATTEMPTS = 5;

const MAX_RUNTIME_MS = 90_000;
const EMAIL_TIMEOUT_MS = 20_000;

type Subscriber = {
  id: string;
};

type Delivery = {
  subscriber_id: string;
  email: string;
  attempt: number;
};

type DeliveryResult = {
  sent: number;
  failed: number;
  unrecorded: number;
  stale: number;
  batches: number;
  limitReached: boolean;
};

function response(
  message: string,
  status = 200,
  extra: Record<string, unknown> = {},
): Response {
  return new Response(
    JSON.stringify({ message, ...extra }),
    {
      status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    },
  );
}

// ============================================================
// 1. WEBHOOK SECRET COMPARISON
// ============================================================

function constantTimeEqual(
  expected: string,
  supplied: string,
): boolean {
  const encoder = new TextEncoder();
  const a = encoder.encode(expected);
  const b = encoder.encode(supplied);

  if (b.length > 512) return false;

  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);

  for (let i = 0; i < length; i++) {
    difference |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }

  return difference === 0;
}

// ============================================================
// 2. HTML ESCAPING
// ============================================================

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]!);
}

// ============================================================
// 3. BOUNDED REQUEST BODY READER
// ============================================================

async function readBoundedBody(
  request: Request,
  maximumBytes: number,
): Promise<string> {
  const reader = request.body?.getReader();

  if (!reader) {
    throw new Error("Request body is missing.");
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) break;
      if (!value) continue;

      totalBytes += value.byteLength;

      if (totalBytes > maximumBytes) {
        try {
          await reader.cancel("Payload too large.");
        } catch {
          // The payload limit remains enforced.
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

// ============================================================
// 4. SUPABASE REST RPC HELPER
// ============================================================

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
    signal: AbortSignal.timeout(20000),
  });

  if (!result.ok) {
    throw new Error(`Database RPC failed (${result.status}).`);
  }

  const raw = await result.text();

  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error("Database RPC returned an invalid response.");
  }
}

// ============================================================
// 5. GET CONFIRMED SUBSCRIBER IDS
// ============================================================

async function getConfirmedSubscriberIds(): Promise<string[]> {
  const subscribers: string[] = [];

  for (
    let offset = 0;
    ;
    offset += PAGE_SIZE
  ) {
    const url = new URL(
      "/rest/v1/research_subscribers",
      SUPABASE_URL,
    );

    url.searchParams.set("select", "id");
    url.searchParams.set("status", "eq.confirmed");
    url.searchParams.set("order", "id.asc");

    const result = await fetch(url, {
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        Range: `${offset}-${offset + PAGE_SIZE - 1}`,
      },
      signal: AbortSignal.timeout(20000),
    });

    if (!result.ok) {
      throw new Error(
        `Subscriber lookup failed (${result.status}).`,
      );
    }

    const page: unknown = await result.json();

    if (!Array.isArray(page)) {
      throw new Error(
        "Subscriber lookup returned an invalid response.",
      );
    }

    for (const item of page) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as Record<string, unknown>).id === "string"
      ) {
        subscribers.push(
          (item as Record<string, string>).id,
        );
      }
    }

    if (subscribers.length > MAX_SUBSCRIBERS) {
      throw new Error(
        "Subscriber count exceeds the configured safety limit.",
      );
    }

    if (page.length < PAGE_SIZE) break;
  }

  return subscribers;
}

// ============================================================
// 6. CREATE DETERMINISTIC EVENT KEY
// ============================================================

async function createEventKey(
  table: string,
  recordId: string,
  updatedAt: string,
): Promise<string> {
  const canonicalEvent = JSON.stringify({
    schema: "public",
    table,
    recordId,
    updatedAt,
    transition: "published",
  });

  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonicalEvent),
  );

  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

// ============================================================
// 7. SEND ONE BREVO EMAIL
// ============================================================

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

          <a
            href="${link}"
            style="background:#087fb5;color:white;text-decoration:none;padding:13px 20px;border-radius:6px;display:inline-block;font-weight:bold"
          >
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

        subject: `New research published: ${title}`,

        htmlContent: html,
      }),

      signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
    },
  );

  if (!result.ok) {
    throw new Error(
      `Brevo delivery failed (${result.status}).`,
    );
  }
}

// ============================================================
// 8. PREPARE EVENT AND RECIPIENT SNAPSHOT
// ============================================================

async function prepareEvent(
  eventKey: string,
  table: string,
  recordId: string,
  title: string,
  summary: string,
  link: string,
  subscriberIds: string[],
): Promise<boolean> {
  const result = await callRpc<boolean>(
    "prepare_publication_notification_event",
    {
      p_event_key: eventKey,
      p_table_name: table,
      p_record_id: recordId,
      p_title: title,
      p_summary: summary,
      p_publication_url: link,
      p_subscriber_ids: subscriberIds,
    },
  );

  if (typeof result !== "boolean") {
    throw new Error(
      "Event preparation returned an invalid response.",
    );
  }

  return result;
}

// ============================================================
// 9. CLAIM DELIVERY BATCH
// ============================================================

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
    throw new Error(
      "Delivery claim returned an invalid response.",
    );
  }

  return result;
}

// ============================================================
// 10. COMPLETE A DELIVERY
// ============================================================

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

// ============================================================
// 11. MARK A DELIVERY FAILED
// ============================================================

async function failDelivery(
  eventKey: string,
  delivery: Delivery,
  errorMessage: string,
): Promise<boolean> {
  return await callRpc<boolean>(
    "fail_publication_notification_delivery",
    {
      p_event_key: eventKey,
      p_subscriber_id: delivery.subscriber_id,
      p_attempt: delivery.attempt,
      p_error: errorMessage.slice(0, 200),
    },
  );
}

// ============================================================
// 12. PROCESS CLAIMED DELIVERIES
// ============================================================

async function processDeliveries(
  eventKey: string,
  title: string,
  summary: string,
  link: string,
): Promise<DeliveryResult> {
  const startedAt = Date.now();

  let sent = 0;
  let failed = 0;
  let unrecorded = 0;
  let stale = 0;
  let batches = 0;

  while (Date.now() - startedAt < MAX_RUNTIME_MS) {
    const deliveries = await claimDeliveries(eventKey);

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

    const results = await Promise.all(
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

        // Phase 1: Send the email.
        try {
          await sendEmail(
            delivery.email,
            title,
            summary,
            link,
          );
        } catch {
          try {
            const recorded = await failDelivery(
              eventKey,
              delivery,
              "Email delivery failed.",
            );

            return recorded
              ? "failed" as const
              : "stale" as const;
          } catch {
            return "unrecorded" as const;
          }
        }

        // Phase 2: Record successful delivery.
        // Never mark a potentially accepted email as failed
        // merely because completion recording failed.
        try {
          const completed = await completeDelivery(
            eventKey,
            delivery,
          );

          return completed
            ? "sent" as const
            : "stale" as const;
        } catch {
          return "unrecorded" as const;
        }
      }),
    );

    const batchNeedsRetry = results.some(
      (item) =>
        item === "failed" ||
        item === "unrecorded" ||
        item === "stale" ||
        item === "invalid",
    );

    for (const item of results) {
      if (item === "sent") sent++;

      if (item === "failed" || item === "invalid") {
        failed++;
      }

      if (item === "unrecorded") {
        unrecorded++;
      }

      if (item === "stale") {
        stale++;
      }
    }

    if (batchNeedsRetry) {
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

// ============================================================
// 13. MAIN WEBHOOK HANDLER
// ============================================================

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return response("Method not allowed.", 405);
  }

  // Enforce the same secret length contract as the database.
  if (
    HOOK_SECRET.length < 32 ||
    HOOK_SECRET.length > 512 ||
    HOOK_SECRET.trim() !== HOOK_SECRET ||
    !SERVICE_KEY ||
    !SUPABASE_URL ||
    !BREVO_API_KEY
  ) {
    console.error(
      "Publication notification configuration is incomplete or invalid.",
    );

    return response(
      "Service configuration unavailable.",
      503,
    );
  }

  // Authenticate webhook.
  const suppliedSecret =
    req.headers.get("x-voc-hook-secret") ?? "";

  if (!constantTimeEqual(HOOK_SECRET, suppliedSecret)) {
    return response("Unauthorized.", 401);
  }

  // Check declared payload size.
  const contentLengthHeader =
    req.headers.get("content-length");

  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);

    if (
      !Number.isFinite(contentLength) ||
      contentLength < 0 ||
      contentLength > MAX_PAYLOAD_BYTES
    ) {
      return response(
        "Payload too large or invalid.",
        413,
      );
    }
  }

  try {
    let rawBody: string;

    try {
      rawBody = await readBoundedBody(
        req,
        MAX_PAYLOAD_BYTES,
      );
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "PAYLOAD_TOO_LARGE"
      ) {
        return response("Payload too large.", 413);
      }

      throw error;
    }

    let parsed: unknown;

    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return response("Invalid JSON payload.", 400);
    }

    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      return response("Invalid event payload.", 400);
    }

    const payload = parsed as Record<string, unknown>;

    const table = payload.table;

    if (
      payload.schema !== "public" ||
      (
        table !== "publications" &&
        table !== "knowledge_articles"
      ) ||
      !payload.record ||
      typeof payload.record !== "object" ||
      Array.isArray(payload.record)
    ) {
      return response("Ignored unsupported event.");
    }

    const record =
      payload.record as Record<string, unknown>;

    const oldRecord =
      payload.old_record &&
      typeof payload.old_record === "object" &&
      !Array.isArray(payload.old_record)
        ? payload.old_record as Record<string, unknown>
        : null;

    // Notify only when the record enters published status.
    if (
      record.status !== "published" ||
      oldRecord?.status === "published"
    ) {
      return response(
        "No new publication transition; ignored.",
      );
    }

    // Validate source identity and update timestamp.
    const recordId =
      typeof record.id === "string"
        ? record.id
        : "";

    const updatedAt =
      typeof record.updated_at === "string"
        ? record.updated_at
        : "";

    const uuidPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (
      !uuidPattern.test(recordId) ||
      !updatedAt ||
      !Number.isFinite(Date.parse(updatedAt))
    ) {
      return response(
        "Publication event is missing valid identity data.",
        400,
      );
    }

    const title =
      typeof record.title === "string"
        ? record.title.trim().slice(0, 300)
        : "";

    if (!title) {
      return response(
        "Publication title is invalid.",
        400,
      );
    }

    const summary = (
      typeof record.abstract === "string"
        ? record.abstract
        : typeof record.excerpt === "string"
          ? record.excerpt
          : ""
    ).trim().slice(0, 700);

    const page =
      table === "knowledge_articles"
        ? "knowledge.html"
        : "publications.html";

    const link = `${SITE_URL}${page}`;

    // Stable event identity for identical webhook replays.
    const eventKey = await createEventKey(
      table,
      recordId,
      updatedAt,
    );

    // Get confirmed subscriber IDs.
    const subscriberIds =
      await getConfirmedSubscriberIds();

    // Create the event once. On a replay, outstanding
    // deliveries are still processed.
    const eventCreated = await prepareEvent(
      eventKey,
      table,
      recordId,
      title,
      summary,
      link,
      subscriberIds,
    );

    // Process pending and retryable delivery records.
    const result = await processDeliveries(
      eventKey,
      title,
      summary,
      link,
    );

    const retryRequired =
      result.limitReached ||
      result.failed > 0 ||
      result.unrecorded > 0 ||
      result.stale > 0;

    console.log(JSON.stringify({
      event: "publication_notification_processed",
      table,
      event_created: eventCreated,
      sent: result.sent,
      failed: result.failed,
      unrecorded: result.unrecorded,
      stale: result.stale,
      batches: result.batches,
      processing_limit_reached: result.limitReached,
      retry_required: retryRequired,
    }));

    if (retryRequired) {
      return response(
        "Notification processing stopped with deliveries potentially remaining.",
        202,
        {
          sent: result.sent,
          failed: result.failed,
          unrecorded: result.unrecorded,
          stale: result.stale,
          retry_required: true,
        },
      );
    }

    return response(
      "Publication notification processing completed.",
      200,
      {
        sent: result.sent,
        failed: result.failed,
        unrecorded: result.unrecorded,
        stale: result.stale,
        retry_required: false,
      },
    );

  } catch (error) {
    // Avoid exposing internal details to webhook callers.
    console.error(
      "Publication notification processing failed:",
      error instanceof Error
        ? error.message
        : "Unknown internal error.",
    );

    return response(
      "Could not process publication notification.",
      500,
    );
  }
});
