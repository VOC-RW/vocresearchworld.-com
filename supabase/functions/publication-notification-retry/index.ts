import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY =
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const BREVO_API_KEY = Deno.env.get("BREVO_API_KEY") ?? "";
const RETRY_SECRET =
  Deno.env.get("VOC_PUBLICATION_RETRY_SECRET") ?? "";

const SENDER_EMAIL = "aolaniyan59@gmail.com";
const SENDER_NAME = "VOC Research World";

const MAX_EVENTS = 10;
const CLAIM_BATCH_SIZE = 5;
const CLAIM_LEASE_SECONDS = 1800;
const MAX_ATTEMPTS = 5;

const EMAIL_TIMEOUT_MS = 20000;
const RPC_TIMEOUT_MS = 20000;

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
// 1. CONSTANT-TIME SECRET COMPARISON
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
// 3. SUPABASE RPC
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
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  });

  if (!result.ok) {
    throw new Error(
      `Database operation failed (${result.status}).`,
    );
  }

  const raw = await result.text();

  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error(
      "Database returned an invalid response.",
    );
  }
}

// ============================================================
// 4. FETCH RETRYABLE EVENTS
// ============================================================

async function getRetryableEvents(): Promise<RetryEvent[]> {
  const result = await callRpc<RetryEvent[]>(
    "list_retryable_publication_notification_events",
    {
      p_limit: MAX_EVENTS,
      p_max_attempts: MAX_ATTEMPTS,
    },
  );

  if (!Array.isArray(result)) {
    throw new Error(
      "Retry event lookup returned an invalid response.",
    );
  }

  return result;
}

// ============================================================
// 5. CLAIM DELIVERY BATCH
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
// 6. SEND BREVO EMAIL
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
      `Email provider rejected the request (${result.status}).`,
    );
  }
}

// ============================================================
// 7. COMPLETE DELIVERY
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
// 8. RECORD DELIVERY FAILURE
// ============================================================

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

// ============================================================
// 9. PROCESS ONE EVENT
// ============================================================

async function processEvent(
  event: RetryEvent,
): Promise<{
  sent: number;
  failed: number;
  stale: number;
}> {
  const deliveries = await claimDeliveries(event.event_key);

  if (deliveries.length === 0) {
    return { sent: 0, failed: 0, stale: 0 };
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

        const completed = await completeDelivery(
          event.event_key,
          delivery,
        );

        return completed
          ? "sent" as const
          : "stale" as const;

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
          // The lease will eventually expire and allow
          // another worker to recover this delivery.
          return "unrecorded" as const;
        }
      }
    }),
  );

  return {
    sent: results.filter((item) => item === "sent").length,

    failed: results.filter(
      (item) =>
        item === "failed" ||
        item === "unrecorded" ||
        item === "invalid",
    ).length,

    stale: results.filter(
      (item) => item === "stale",
    ).length,
  };
}

// ============================================================
// 10. MAIN SCHEDULED WORKER
// ============================================================

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return jsonResponse("Method not allowed.", 405);
  }

  if (
    !SUPABASE_URL ||
    !SERVICE_KEY ||
    !BREVO_API_KEY ||
    !RETRY_SECRET
  ) {
    console.error(
      "Publication retry worker configuration is incomplete.",
    );

    return jsonResponse(
      "Service configuration unavailable.",
      503,
    );
  }

  const suppliedSecret =
    req.headers.get("x-voc-retry-secret") ?? "";

  if (!constantTimeEqual(RETRY_SECRET, suppliedSecret)) {
    return jsonResponse("Unauthorized.", 401);
  }

  const contentLength = Number(
    req.headers.get("content-length") ?? "0",
  );

  if (
    !Number.isFinite(contentLength) ||
    contentLength < 0 ||
    contentLength > 4096
  ) {
    return jsonResponse("Invalid request size.", 413);
  }

  try {
    const events = await getRetryableEvents();

    let totalSent = 0;
    let totalFailed = 0;
    let totalStale = 0;
    let processedEvents = 0;

    for (const event of events) {
      if (
        typeof event.event_key !== "string" ||
        !/^[0-9a-f]{64}$/.test(event.event_key) ||
        !["publications", "knowledge_articles"].includes(
          event.table_name,
        ) ||
        typeof event.record_id !== "string" ||
        typeof event.title !== "string" ||
        typeof event.summary !== "string" ||
        ![
          "https://voc-research-world.runs-at.dev/publications.html",
          "https://voc-research-world.runs-at.dev/knowledge.html",
        ].includes(event.publication_url)
      ) {
        console.error(
          "Invalid retry event record encountered.",
        );

        continue;
      }

      const result = await processEvent(event);

      totalSent += result.sent;
      totalFailed += result.failed;
      totalStale += result.stale;

      processedEvents++;
    }

    console.log(JSON.stringify({
      event: "publication_notification_retry_completed",
      events_found: events.length,
      events_processed: processedEvents,
      sent: totalSent,
      failed: totalFailed,
      stale: totalStale,
    }));

    return jsonResponse(
      "Scheduled notification retry completed.",
      200,
      {
        events_found: events.length,
        events_processed: processedEvents,
        sent: totalSent,
        failed: totalFailed,
        stale: totalStale,
      },
    );

  } catch (error) {
    console.error(
      "Publication retry worker failed:",
      error instanceof Error
        ? error.message
        : "Unknown internal error.",
    );

    return jsonResponse(
      "Scheduled retry could not be completed.",
      500,
    );
  }
});
