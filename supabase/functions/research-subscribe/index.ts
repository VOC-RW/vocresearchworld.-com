import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const SUPABASE_URL = (
  Deno.env.get("SUPABASE_URL") || ""
).replace(/\/$/, "");

const SERVICE_KEY =
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ||
  Deno.env.get("SERVICE_ROLE_KEY") ||
  Deno.env.get("SERVICE_KEY") ||
  "";

const BREVO_API_KEY = Deno.env.get("BREVO_API_KEY") || "";

const SITE_URL = (
  Deno.env.get("SITE_URL") ||
  "https://voc-research-world.runs-at.dev"
).replace(/\/$/, "");

const FUNCTION_URL = (
  Deno.env.get("FUNCTION_URL") ||
  `${SUPABASE_URL}/functions/v1/research-subscribe`
).replace(/\/$/, "");

const BREVO_LIST_ID = Number(Deno.env.get("BREVO_LIST_ID") || "3");

const SENDER_EMAIL =
  Deno.env.get("BREVO_SENDER_EMAIL") ||
  "aolaniyan59@gmail.com";

const SENDER_NAME =
  Deno.env.get("BREVO_SENDER_NAME") ||
  "VOC Research World";

const MAX_BODY_SIZE = 10_000;
const NETWORK_TIMEOUT_MS = 20_000;

const ALLOWED_ORIGINS = new Set([
  "https://voc-research-world.runs-at.dev",
  "https://voc-rw.github.io",
]);

type Subscriber = {
  id: string;
  email: string;
  status: "pending" | "confirmed" | "unsubscribed";
  confirmation_token: string;
};

type ClaimResult = {
  outcome: string;
  email?: string;
  confirmation_token?: string;
  claimed_at?: string;
};

function corsHeaders(origin: string | null): Headers {
  const headers = new Headers({
    "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Vary": "Origin",
    "Cache-Control": "no-store",
  });

  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
  }

  return headers;
}

function jsonResponse(
  data: unknown,
  status = 200,
  origin: string | null = null,
): Response {
  const headers = corsHeaders(origin);
  headers.set("Content-Type", "application/json");
  headers.set("X-Content-Type-Options", "nosniff");

  return new Response(JSON.stringify(data), {
    status,
    headers,
  });
}

function htmlResponse(
  title: string,
  message: string,
  status = 200,
): Response {
  const safeTitle = escapeHtml(title);
  const safeMessage = escapeHtml(message);

  return new Response(
    `<!doctype html>
    <html lang="en">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <meta name="robots" content="noindex,nofollow">
      <title>${safeTitle} | VOC Research World</title>
      <style>
        body {
          margin: 0;
          padding: 24px;
          background: #f3f7fa;
          font-family: Arial, sans-serif;
          color: #142c3d;
        }
        main {
          max-width: 600px;
          margin: 70px auto;
          background: white;
          padding: 35px;
          border-radius: 12px;
          box-shadow: 0 8px 35px rgba(0,0,0,.07);
        }
        h1 { color: #061827; }
        a { color: #087fb5; }
      </style>
    </head>
    <body>
      <main>
        <h1>${safeTitle}</h1>
        <p>${safeMessage}</p>
        <p><a href="${SITE_URL}">Return to VOC Research World</a></p>
      </main>
    </body>
    </html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
      },
    },
  );
}

function actionPage(
  action: "confirm" | "unsubscribe",
  token: string,
): Response {
  const isConfirm = action === "confirm";

  const title = isConfirm
    ? "Confirm your subscription"
    : "Confirm your unsubscribe request";

  const message = isConfirm
    ? "Please confirm that you want to receive research and publication updates from VOC Research World."
    : "Please confirm that you want to stop receiving research and publication update emails.";

  const buttonText = isConfirm
    ? "Confirm Subscription"
    : "Unsubscribe";

  const safeToken = escapeHtml(token);
  const safeTitle = escapeHtml(title);
  const safeMessage = escapeHtml(message);
  const safeButton = escapeHtml(buttonText);

  return new Response(
    `<!doctype html>
    <html lang="en">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <meta name="robots" content="noindex,nofollow">
      <title>${safeTitle} | VOC Research World</title>
      <style>
        body {
          margin: 0;
          padding: 24px;
          background: #f3f7fa;
          font-family: Arial, sans-serif;
          color: #142c3d;
        }
        main {
          max-width: 600px;
          margin: 70px auto;
          background: white;
          padding: 35px;
          border-radius: 12px;
          box-shadow: 0 8px 35px rgba(0,0,0,.07);
          text-align: center;
        }
        h1 { color: #061827; }
        p { line-height: 1.7; }
        button {
          display: inline-block;
          border: 0;
          border-radius: 6px;
          padding: 14px 24px;
          background: #087fb5;
          color: white;
          font-size: 16px;
          font-weight: bold;
          cursor: pointer;
        }
        button:hover { background: #06658f; }
        a { color: #087fb5; }
      </style>
    </head>
    <body>
      <main>
        <h1>${safeTitle}</h1>
        <p>${safeMessage}</p>
        <form method="POST" action="${FUNCTION_URL}">
          <input type="hidden" name="action" value="${action}">
          <input type="hidden" name="token" value="${safeToken}">
          <button type="submit">${safeButton}</button>
        </form>
        <p><a href="${SITE_URL}">Return to VOC Research World</a></p>
      </main>
    </body>
    </html>`,
    {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      },
    },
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

function validToken(token: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    .test(token);
}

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

function requireConfiguration(): void {
  if (
    !SUPABASE_URL ||
    !SERVICE_KEY ||
    !BREVO_API_KEY ||
    !FUNCTION_URL ||
    !Number.isInteger(BREVO_LIST_ID) ||
    BREVO_LIST_ID <= 0
  ) {
    throw new Error("Required subscription service configuration is missing.");
  }
}

async function rest(
  path: string,
  options: RequestInit = {},
): Promise<Response> {
  return await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS),
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
}

async function brevo(
  path: string,
  method: string,
  body?: unknown,
): Promise<Response> {
  return await fetch(`https://api.brevo.com/v3/${path}`, {
    method,
    signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS),
    headers: {
      "api-key": BREVO_API_KEY,
      accept: "application/json",
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function registerBrevoContact(email: string): Promise<void> {
  const response = await brevo("contacts", "POST", {
    email,
    listIds: [BREVO_LIST_ID],
    updateEnabled: true,
  });

  if (!response.ok) {
    console.error(
      "Brevo contact registration failed. HTTP status:",
      response.status,
    );

    throw new Error(
      `Brevo contact registration failed (${response.status}).`,
    );
  }
}

async function sendConfirmationEmail(
  email: string,
  token: string,
): Promise<void> {
  const confirmationUrl =
    `${FUNCTION_URL}?action=confirm&token=${encodeURIComponent(token)}`;

  const safeEmail = escapeHtml(email);
  const safeUrl = escapeHtml(confirmationUrl);

  const result = await brevo("smtp/email", "POST", {
    sender: {
      name: SENDER_NAME,
      email: SENDER_EMAIL,
    },
    to: [{ email }],
    subject: "Confirm your VOC Research World subscription",
    htmlContent: `
      <div style="font-family:Arial,sans-serif;line-height:1.7;color:#142c3d;max-width:620px;margin:auto">
        <div style="background:#061827;padding:24px;color:white">
          <h2>VOC RESEARCH WORLD</h2>
          <p>Science · Innovation · Global Impact</p>
        </div>
        <div style="padding:25px;border:1px solid #dce7ed">
          <h2>Confirm your subscription</h2>
          <p>Please confirm your email address to receive publication and research updates.</p>
          <p>
            <a href="${safeUrl}"
              style="display:inline-block;background:#087fb5;color:white;text-decoration:none;padding:13px 20px;border-radius:6px">
              Review Subscription
            </a>
          </p>
          <p>Opening this link will not confirm your subscription automatically. You must press the confirmation button on the page.</p>
          <p>If you did not request this subscription, you can ignore this email.</p>
          <p style="font-size:13px;color:#718096">Email address: ${safeEmail}</p>
        </div>
      </div>
    `,
  });

  if (!result.ok) {
    throw new Error(`Confirmation email provider failed (${result.status}).`);
  }
}

async function sendWelcomeEmail(email: string): Promise<void> {
  const result = await brevo("smtp/email", "POST", {
    sender: {
      name: SENDER_NAME,
      email: SENDER_EMAIL,
    },
    to: [{ email }],
    subject: "Welcome to VOC Research World",
    htmlContent: `
      <div style="font-family:Arial,sans-serif;line-height:1.7;color:#142c3d;max-width:620px;margin:auto">
        <div style="background:#061827;padding:24px;color:white">
          <h2>VOC RESEARCH WORLD</h2>
          <p>Science · Innovation · Global Impact</p>
        </div>
        <div style="padding:25px;border:1px solid #dce7ed">
          <h2>Subscription confirmed</h2>
          <p>Your email subscription has been confirmed successfully.</p>
          <p>Thank you for joining our research community.</p>
          <p><a href="${SITE_URL}">Visit VOC Research World</a></p>
        </div>
      </div>
    `,
  });

  if (!result.ok) {
    throw new Error(`Welcome email provider failed (${result.status}).`);
  }
}

async function claimConfirmation(email: string): Promise<ClaimResult> {
  const response = await rest(
    "rpc/claim_research_subscription_confirmation",
    {
      method: "POST",
      body: JSON.stringify({ p_email: email }),
    },
  );

  if (!response.ok) {
    throw new Error(`Subscription claim failed (${response.status}).`);
  }

  const data: unknown = await response.json();
  const claim = Array.isArray(data) ? data[0] : data;

  if (!claim || typeof claim !== "object") {
    throw new Error("Subscription claim returned an invalid response.");
  }

  return claim as ClaimResult;
}

async function releaseConfirmation(
  email: string,
  token: string,
  claimedAt: string,
): Promise<void> {
  const response = await rest(
    "rpc/release_research_subscription_confirmation",
    {
      method: "POST",
      body: JSON.stringify({
        p_email: email,
        p_token: token,
        p_claimed_at: claimedAt,
      }),
    },
  );

  if (!response.ok) {
    throw new Error(`Subscription claim release failed (${response.status}).`);
  }
}

async function findSubscriber(token: string): Promise<Subscriber | null> {
  const lookup = await rest(
    `research_subscribers?select=id,email,status,confirmation_token&confirmation_token=eq.${encodeURIComponent(token)}&limit=1`,
  );

  if (!lookup.ok) {
    throw new Error(`Subscription lookup failed (${lookup.status}).`);
  }

  const rows: Subscriber[] = await lookup.json();
  return rows[0] || null;
}

/*
 * GET only displays the action page.
 * It does not modify subscriber records or call Brevo.
 */
async function handleGet(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const action = url.searchParams.get("action");
  const token = url.searchParams.get("token") || "";

  if (
    !["confirm", "unsubscribe"].includes(action || "") ||
    !validToken(token)
  ) {
    return htmlResponse(
      "Invalid link",
      "This link is invalid or incomplete. Please return to the VOC Research World website.",
      400,
    );
  }

  const subscriber = await findSubscriber(token);

  if (!subscriber) {
    return htmlResponse(
      "Invalid or expired link",
      "This subscription link is no longer valid.",
      404,
    );
  }

  if (action === "confirm") {
    if (subscriber.status === "unsubscribed") {
      return htmlResponse(
        "Subscription inactive",
        "This subscription is inactive. Please subscribe again through the VOC Research World website.",
      );
    }

    if (subscriber.status === "confirmed") {
      return htmlResponse(
        "Already confirmed",
        "Your email subscription has already been confirmed. Thank you for being part of VOC Research World.",
      );
    }

    return actionPage("confirm", token);
  }

  if (subscriber.status === "unsubscribed") {
    return htmlResponse(
      "Already unsubscribed",
      "This email address is already unsubscribed.",
    );
  }

  return actionPage("unsubscribe", token);
}

/*
 * POST performs the requested action only after the visitor
 * explicitly submits the HTML confirmation form.
 */
async function handleTokenPost(request: Request): Promise<Response> {
  let rawBody: string;

  try {
    rawBody = await readBoundedBody(request, MAX_BODY_SIZE);
  } catch (error) {
    if (error instanceof Error && error.message === "PAYLOAD_TOO_LARGE") {
      return htmlResponse(
        "Request too large",
        "The request exceeded the permitted size.",
        413,
      );
    }

    return htmlResponse(
      "Invalid request",
      "The request could not be processed.",
      400,
    );
  }

  const form = new URLSearchParams(rawBody);
  const action = form.get("action") || "";
  const token = form.get("token") || "";

  if (
    !["confirm", "unsubscribe"].includes(action) ||
    !validToken(token)
  ) {
    return htmlResponse(
      "Invalid link",
      "This request is invalid or incomplete.",
      400,
    );
  }

  const subscriber = await findSubscriber(token);

  if (!subscriber) {
    return htmlResponse(
      "Invalid or expired link",
      "This subscription link is no longer valid.",
      404,
    );
  }

  if (action === "unsubscribe") {
    if (subscriber.status === "unsubscribed") {
      return htmlResponse(
        "Already unsubscribed",
        "This email address is already unsubscribed.",
      );
    }

    const result = await rest(
      `research_subscribers?id=eq.${encodeURIComponent(subscriber.id)}&confirmation_token=eq.${encodeURIComponent(token)}&status=neq.unsubscribed`,
      {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          status: "unsubscribed",
          unsubscribed_at: new Date().toISOString(),
        }),
      },
    );

    if (!result.ok) {
      throw new Error(`Unsubscribe update failed (${result.status}).`);
    }

    return htmlResponse(
      "Unsubscribed",
      "Your email subscription has been updated. You will no longer receive research update emails.",
    );
  }

  if (subscriber.status === "unsubscribed") {
    return htmlResponse(
      "Subscription inactive",
      "This subscription is inactive. Please subscribe again through the VOC Research World website.",
    );
  }

  if (subscriber.status === "confirmed") {
    return htmlResponse(
      "Already confirmed",
      "Your email subscription has already been confirmed.",
    );
  }

  /*
   * Register/update the Brevo contact before changing
   * the database status to confirmed.
   */
  await registerBrevoContact(subscriber.email);

  const update = await rest(
    `research_subscribers?id=eq.${encodeURIComponent(subscriber.id)}&status=eq.pending&confirmation_token=eq.${encodeURIComponent(token)}`,
    {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        status: "confirmed",
        confirmed_at: new Date().toISOString(),
      }),
    },
  );

  if (!update.ok) {
    throw new Error(`Subscription confirmation failed (${update.status}).`);
  }

  const updatedRows: Subscriber[] = await update.json();

  if (updatedRows.length > 0) {
    try {
      await sendWelcomeEmail(subscriber.email);
    } catch (error) {
      console.error("Welcome email delivery failed.");

      return htmlResponse(
        "Subscription confirmed",
        "Your email address is confirmed. Your subscription is active, but the welcome email could not be delivered.",
      );
    }

    return htmlResponse(
      "Subscription confirmed",
      "Thank you. Your email address has been confirmed successfully. You will receive research updates from VOC Research World.",
    );
  }

  /*
   * Another request may have completed confirmation concurrently.
   * Only the request that changes pending to confirmed sends
   * the welcome email.
   */
  const latest = await rest(
    `research_subscribers?select=status&id=eq.${encodeURIComponent(subscriber.id)}&limit=1`,
  );

  if (!latest.ok) {
    throw new Error(`Subscription status check failed (${latest.status}).`);
  }

  const latestRows: { status: string }[] = await latest.json();

  if (latestRows[0]?.status === "confirmed") {
    return htmlResponse(
      "Subscription confirmed",
      "Your email subscription is confirmed. Thank you for joining VOC Research World.",
    );
  }

  return htmlResponse(
    "Unable to confirm",
    "This subscription could not be confirmed. Please return to the website and try again.",
    409,
  );
}

async function handlePost(
  request: Request,
  origin: string | null,
): Promise<Response> {
  const contentLengthHeader = request.headers.get("content-length");

  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);

    if (
      !Number.isFinite(contentLength) ||
      contentLength < 0 ||
      contentLength > MAX_BODY_SIZE
    ) {
      return jsonResponse(
        { error: "Request is too large or invalid." },
        413,
        origin,
      );
    }
  }

  let rawBody: string;

  try {
    rawBody = await readBoundedBody(request, MAX_BODY_SIZE);
  } catch (error) {
    if (error instanceof Error && error.message === "PAYLOAD_TOO_LARGE") {
      return jsonResponse(
        { error: "Request is too large." },
        413,
        origin,
      );
    }

    return jsonResponse(
      { error: "Invalid request body." },
      400,
      origin,
    );
  }

  let input: Record<string, unknown>;

  try {
    const parsed: unknown = JSON.parse(rawBody);

    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      return jsonResponse(
        { error: "Invalid request body." },
        400,
        origin,
      );
    }

    input = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse(
      { error: "Invalid JSON request." },
      400,
      origin,
    );
  }

  // Honeypot: silently accept bot submissions without sending email.
  if (
    typeof input.website === "string" &&
    input.website.trim().length > 0
  ) {
    return jsonResponse(
      { message: "If the address is eligible, a confirmation email will be sent." },
      200,
      origin,
    );
  }

  if (typeof input.email !== "string") {
    return jsonResponse(
      { error: "A valid email address is required." },
      400,
      origin,
    );
  }

  const email = input.email.trim().toLowerCase();

  if (
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    return jsonResponse(
      { error: "A valid email address is required." },
      400,
      origin,
    );
  }

  const genericResponse = {
    message: "If the address is eligible, a confirmation email will be sent.",
  };

  const claim = await claimConfirmation(email);

  if (
    claim.outcome === "already_confirmed" ||
    claim.outcome === "cooldown"
  ) {
    return jsonResponse(genericResponse, 200, origin);
  }

  if (
    claim.outcome !== "claimed" ||
    typeof claim.confirmation_token !== "string" ||
    typeof claim.claimed_at !== "string"
  ) {
    throw new Error("Subscription claim returned an unexpected result.");
  }

  const token = claim.confirmation_token;
  const claimedAt = claim.claimed_at;
  const claimedEmail = claim.email || email;

  try {
    await sendConfirmationEmail(claimedEmail, token);
  } catch (error) {
    console.error("Confirmation email delivery failed.");

    try {
      await releaseConfirmation(claimedEmail, token, claimedAt);
    } catch (releaseError) {
      console.error("Failed to release subscription email claim.");
      // Do not log raw provider or network error details.
    }

    return jsonResponse(genericResponse, 200, origin);
  }

  return jsonResponse(genericResponse, 200, origin);
}

Deno.serve(async (request: Request): Promise<Response> => {
  const origin = request.headers.get("origin");

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: corsHeaders(origin),
    });
  }

  try {
    requireConfiguration();

    if (request.method === "GET") {
      return await handleGet(request);
    }

    if (request.method === "POST") {
      const contentType = (
        request.headers.get("content-type") || ""
      ).toLowerCase();

      if (
        contentType.includes(
          "application/x-www-form-urlencoded",
        )
      ) {
        return await handleTokenPost(request);
      }

      if (contentType.includes("application/json")) {
        return await handlePost(request, origin);
      }

      return jsonResponse(
        { error: "Unsupported content type." },
        415,
        origin,
      );
    }

    return jsonResponse(
      { error: "Method not allowed." },
      405,
      origin,
    );
  } catch (error) {
    console.error("Research subscription request failed.");

    return jsonResponse(
      { error: "The subscription service is temporarily unavailable." },
      503,
      origin,
    );
  }
});
