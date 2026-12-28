
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const BREVO_API_KEY = Deno.env.get("BREVO_API_KEY") ?? "";
const HOOK_SECRET = Deno.env.get("VOC_PUBLICATION_WEBHOOK_SECRET") ?? "";

const SITE_URL = "https://voc-research-world.runs-at.dev/";
const SENDER_EMAIL = "aolaniyan59@gmail.com";
const SENDER_NAME = "VOC Research World";

const PAGE_SIZE = 500;
const MAX_PAYLOAD_BYTES = 1_000_000;

function response(message: string, status = 200): Response {
  return new Response(JSON.stringify({ message }), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

// Compare secrets without returning early on a character mismatch.
function constantTimeEqual(expected: string, supplied: string): boolean {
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

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]!);
}

// Enforce the body limit against bytes actually received.
// Content-Length is checked separately but is never trusted as the only limit.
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
        await reader.cancel("Request body exceeds the allowed size.");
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

  return new TextDecoder("utf-8", { fatal: true }).decode(body);
}

async function getConfirmedSubscribers(): Promise<{ email: string }[]> {
  const subscribers: { email: string }[] = [];

  for (let offset = 0; ; offset += PAGE_SIZE) {
    const url = new URL(`${SUPABASE_URL}/rest/v1/research_subscribers`);
    url.searchParams.set("select", "email");
    url.searchParams.set("status", "eq.confirmed");
    url.searchParams.set("order", "id.asc");

    const result = await fetch(url, {
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        Range: `${offset}-${offset + PAGE_SIZE - 1}`,
      },
    });

    if (!result.ok) {
      throw new Error(`Subscriber lookup failed (${result.status}).`);
    }

    const page: unknown = await result.json();

    if (!Array.isArray(page)) {
      throw new Error("Subscriber lookup returned an invalid response.");
    }

    subscribers.push(
      ...page.filter(
        (item): item is { email: string } =>
          typeof item?.email === "string" && item.email.length > 0,
      ),
    );

    if (page.length < PAGE_SIZE) break;
  }

  return subscribers;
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
        <h1 style="font-size:24px;margin:12px 0 0">New research published</h1>
      </div>

      <div style="padding:24px;border:1px solid #dce7ed;border-top:0;border-radius:0 0 10px 10px">
        <p>A new research publication is now available:</p>

        <h2 style="font-size:20px;color:#061827">${escapeHtml(title)}</h2>

        ${summary ? `<p>${escapeHtml(summary)}</p>` : ""}

        <p style="margin:28px 0">
          <a href="${link}"
             style="background:#087fb5;color:white;text-decoration:none;padding:13px 20px;border-radius:6px;display:inline-block;font-weight:bold">
            Read on VOC Research World
          </a>
        </p>

        <p style="font-size:12px;color:#657987">
          You received this email because you confirmed your subscription
          to publication updates. To stop receiving updates, use the
          unsubscribe link on the website or contact us at ${SENDER_EMAIL}.
        </p>

        <p style="font-size:12px;color:#657987">
          Science · Innovation · Global Impact
        </p>
      </div>
    </div>
  `;

  const result = await fetch("https://api.brevo.com/v3/smtp/email", {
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
  });

  if (!result.ok) {
    // Do not log the recipient address or provider response body.
    throw new Error(`Brevo delivery failed (${result.status}).`);
  }
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return response("Method not allowed.", 405);
  }

  // Fail closed if required configuration is missing.
  if (!HOOK_SECRET || !SERVICE_KEY || !SUPABASE_URL || !BREVO_API_KEY) {
    console.error("Publication notification configuration is incomplete.");
    return response("Service configuration unavailable.", 503);
  }

  const suppliedSecret = req.headers.get("x-voc-hook-secret") ?? "";

  if (!constantTimeEqual(HOOK_SECRET, suppliedSecret)) {
    return response("Unauthorized.", 401);
  }

  // Reject an obviously oversized request before reading its body.
  const contentLengthHeader = req.headers.get("content-length");

  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);

    if (
      !Number.isFinite(contentLength) ||
      contentLength < 0 ||
      contentLength > MAX_PAYLOAD_BYTES
    ) {
      return response("Payload too large or invalid.", 413);
    }
  }

  try {
    let rawBody: string;

    try {
      rawBody = await readBoundedBody(req, MAX_PAYLOAD_BYTES);
    } catch (error) {
      if (error instanceof Error && error.message === "PAYLOAD_TOO_LARGE") {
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

    if (
      payload.schema !== "public" ||
      !["publications", "knowledge_articles"].includes(
        String(payload.table),
      ) ||
      !payload.record ||
      typeof payload.record !== "object" ||
      Array.isArray(payload.record)
    ) {
      return response("Ignored unsupported event.");
    }

    const record = payload.record as Record<string, unknown>;

    const oldRecord =
      payload.old_record &&
      typeof payload.old_record === "object" &&
      !Array.isArray(payload.old_record)
        ? payload.old_record as Record<string, unknown>
        : null;

    // Notify only when a record enters the published state.
    if (
      record.status !== "published" ||
      oldRecord?.status === "published"
    ) {
      return response("No new publication transition; ignored.");
    }

    const title = (
      typeof record.title === "string" && record.title.trim()
        ? record.title.trim()
        : "New research"
    ).slice(0, 300);

    const summary = (
      typeof record.abstract === "string"
        ? record.abstract
        : typeof record.excerpt === "string"
          ? record.excerpt
          : ""
    ).trim().slice(0, 700);

    const page = payload.table === "knowledge_articles"
      ? "knowledge.html"
      : "publications.html";

    const link = `${SITE_URL}${page}`;

    const subscribers = await getConfirmedSubscribers();

    let sent = 0;
    let failed = 0;

    // Preserve sequential delivery and isolate individual delivery failures.
    for (const subscriber of subscribers) {
      try {
        await sendEmail(subscriber.email, title, summary, link);
        sent++;
      } catch (error) {
        failed++;
        console.warn(
          "A publication notification email failed:",
          String(error),
        );
      }
    }

    // Do not log subscriber addresses or other subscriber personal data.
    console.log(JSON.stringify({
      event: "publication_notification_processed",
      table: payload.table,
      sent,
      failed,
    }));

    return response(
      `Processed publication event. Emails sent: ${sent}; failed: ${failed}.`,
    );
  } catch (error) {
    console.error(
      "Publication notification processing failed:",
      String(error),
    );

    return response("Could not process publication notification.", 500);
  }
});
