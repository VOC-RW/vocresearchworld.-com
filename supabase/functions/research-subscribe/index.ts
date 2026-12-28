// VOC Research World — Research Subscription Edge Function
// Review implementation only. Do not deploy until approved.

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

const FUNCTION_URL =
  `${SUPABASE_URL}/functions/v1/research-subscribe`;

const BREVO_LIST_ID = Number(
  Deno.env.get("BREVO_LIST_ID") || "3"
);

const SENDER_EMAIL =
  Deno.env.get("BREVO_SENDER_EMAIL") ||
  "aolaniyan59@gmail.com";

const SENDER_NAME =
  Deno.env.get("BREVO_SENDER_NAME") ||
  "VOC Research World";

const MAX_BODY_SIZE = 10_000;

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
  const allowedOrigin =
    origin && ALLOWED_ORIGINS.has(origin)
      ? origin
      : SITE_URL;

  return new Headers({
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers":
      "authorization, apikey, content-type, x-client-info",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  });
}

function jsonResponse(
  data: unknown,
  status = 200,
  origin: string | null = null,
): Response {
  const headers = corsHeaders(origin);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");

  return new Response(JSON.stringify(data), {
    status,
    headers,
  });
}

function htmlResponse(
  html: string,
  status = 200,
): Response {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const replacements: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };

    return replacements[character];
  });
}

function page(title: string, message: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>${escapeHtml(title)} | VOC Research World</title>
  <style>
    body {
      margin: 0;
      padding: 30px 16px;
      min-height: 100vh;
      box-sizing: border-box;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #f3f6fa;
      color: #17243a;
      font-family: Arial, sans-serif;
    }
    .card {
      width: 100%;
      max-width: 520px;
      box-sizing: border-box;
      padding: 38px 28px;
      border-radius: 14px;
      background: #ffffff;
      text-align: center;
      box-shadow: 0 8px 35px rgba(20, 40, 70, .08);
    }
    h1 {
      color: #12345a;
      font-size: 25px;
      margin: 0 0 16px;
    }
    p {
      color: #536176;
      line-height: 1.7;
      font-size: 16px;
    }
    a {
      display: inline-block;
      margin-top: 18px;
      padding: 12px 22px;
      border-radius: 7px;
      background: #145da0;
      color: white;
      text-decoration: none;
    }
  </style>
</head>
<body>
  <main class="card">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    <a href="${SITE_URL}/">Return to VOC Research World</a>
  </main>
</body>
</html>`;
}

function requireConfiguration(): void {
  if (!SUPABASE_URL || !SERVICE_KEY || !BREVO_API_KEY) {
    throw new Error("Required server configuration is missing.");
  }

  if (!Number.isInteger(BREVO_LIST_ID) || BREVO_LIST_ID <= 0) {
    throw new Error("Invalid Brevo list configuration.");
  }
}

async function db(
  path: string,
  options: RequestInit = {},
): Promise<any> {
  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/${path}`,
    {
      ...options,
      headers: {
        "apikey": SERVICE_KEY,
        "Authorization": `Bearer ${SERVICE_KEY}`,
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
    },
  );

  const responseText = await response.text();

  if (!response.ok) {
    console.error(
      "Database request failed:",
      response.status,
    );
    throw new Error("Database operation failed.");
  }

  if (!responseText) return null;

  return JSON.parse(responseText);
}

async function brevo(
  path: string,
  method: string,
  body: unknown,
): Promise<any> {
  const response = await fetch(
    `https://api.brevo.com/v3/${path}`,
    {
      method,
      headers: {
        "api-key": BREVO_API_KEY,
        "Content-Type": "application/json",
        "Accept": "application/json",
      },
      body: JSON.stringify(body),
    },
  );

  const responseText = await response.text();

  if (!response.ok) {
    console.error(
      "Brevo request failed:",
      response.status,
    );
    throw new Error("Email provider request failed.");
  }

  if (!responseText) return null;

  return JSON.parse(responseText);
}

async function sendConfirmationEmail(
  email: string,
  token: string,
): Promise<void> {
  const confirmationUrl =
    `${FUNCTION_URL}?action=confirm&token=${encodeURIComponent(token)}`;

  const safeEmail = escapeHtml(email);
  const safeUrl = escapeHtml(confirmationUrl);

  await brevo("smtp/email", "POST", {
    sender: {
      name: SENDER_NAME,
      email: SENDER_EMAIL,
    },
    to: [{ email }],
    subject: "Confirm your VOC Research World subscription",
    htmlContent: `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#26364b;line-height:1.7">
        <h2 style="color:#12345a">VOC Research World</h2>
        <p>Thank you for subscribing to research updates from VOC Research World.</p>
        <p>Please confirm your email address to receive publication and research updates.</p>
        <p style="margin:28px 0">
          <a href="${safeUrl}"
             style="background:#145da0;color:#fff;padding:13px 22px;text-decoration:none;border-radius:6px">
            Confirm Subscription
          </a>
        </p>
        <p>If you did not request this subscription, you can ignore this email.</p>
        <p style="font-size:13px;color:#718096">Email address: ${safeEmail}</p>
        <p>VOC Research World<br>Science · Innovation · Global Impact</p>
      </div>
    `,
  });
}

async function sendWelcomeEmail(email: string): Promise<void> {
  await brevo("smtp/email", "POST", {
    sender: {
      name: SENDER_NAME,
      email: SENDER_EMAIL,
    },
    to: [{ email }],
    subject: "Welcome to VOC Research World",
    htmlContent: `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#26364b;line-height:1.7">
        <h2 style="color:#12345a">Welcome to VOC Research World</h2>
        <p>Your email subscription has been confirmed successfully.</p>
        <p>You can now receive updates about our research, publications, scientific projects and knowledge resources.</p>
        <p><a href="${SITE_URL}/publications.html">Explore our publications</a></p>
        <p>VOC Research World<br>Science · Innovation · Global Impact</p>
      </div>
    `,
  });
}

async function claimConfirmation(
  email: string,
): Promise<ClaimResult> {
  const result = await db(
    "rpc/claim_research_subscription_confirmation",
    {
      method: "POST",
      body: JSON.stringify({
        p_email: email,
      }),
    },
  );

  const claim = Array.isArray(result) ? result[0] : result;

  if (!claim || typeof claim !== "object") {
    throw new Error("Invalid subscription claim response.");
  }

  return claim as ClaimResult;
}

async function releaseConfirmation(
  email: string,
  token: string,
  claimedAt: string,
): Promise<void> {
  await db(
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
}

async function handleGet(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const action = url.searchParams.get("action");
  const token = url.searchParams.get("token") || "";

  if (
    !["confirm", "unsubscribe"].includes(action || "") ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(token)
  ) {
    return htmlResponse(
      page(
        "Invalid Link",
        "This link is invalid or incomplete. Please return to the VOC Research World website.",
      ),
      400,
    );
  }

  const subscribers = await db(
    `research_subscribers?select=id,email,status,confirmation_token&confirmation_token=eq.${encodeURIComponent(token)}&limit=1`,
  );

  const subscriber = Array.isArray(subscribers)
    ? subscribers[0] as Subscriber | undefined
    : undefined;

  if (!subscriber) {
    return htmlResponse(
      page(
        "Link Not Found",
        "This subscription link is invalid or may have expired.",
      ),
      404,
    );
  }

  if (action === "unsubscribe") {
    await db(
      `research_subscribers?id=eq.${encodeURIComponent(subscriber.id)}`,
      {
        method: "PATCH",
        headers: {
          "Prefer": "return=minimal",
        },
        body: JSON.stringify({
          status: "unsubscribed",
          unsubscribed_at: new Date().toISOString(),
        }),
      },
    );

    return htmlResponse(
      page(
        "Unsubscribed",
        "Your email subscription has been updated. You will no longer receive research update emails.",
      ),
    );
  }

  if (subscriber.status === "unsubscribed") {
    return htmlResponse(
      page(
        "Subscription Inactive",
        "This subscription is inactive. Please subscribe again through the VOC Research World website.",
      ),
      400,
    );
  }

  if (subscriber.status === "confirmed") {
    return htmlResponse(
      page(
        "Already Confirmed",
        "Your email subscription has already been confirmed. Thank you for being part of VOC Research World.",
      ),
    );
  }

  // Add the subscriber to the existing Brevo list.
  await brevo("contacts", "POST", {
    email: subscriber.email,
    listIds: [BREVO_LIST_ID],
    updateEnabled: true,
  });

  // Only the pending-to-confirmed transition can trigger the welcome email.
  const changed = await db(
    `research_subscribers?id=eq.${encodeURIComponent(subscriber.id)}&status=eq.pending`,
    {
      method: "PATCH",
      headers: {
        "Prefer": "return=representation",
      },
      body: JSON.stringify({
        status: "confirmed",
        confirmed_at: new Date().toISOString(),
      }),
    },
  );

  if (Array.isArray(changed) && changed.length > 0) {
    try {
      await sendWelcomeEmail(subscriber.email);
    } catch {
      // Confirmation remains valid if the welcome email fails.
      console.error("Welcome email delivery failed.");
    }

    return htmlResponse(
      page(
        "Subscription Confirmed",
        "Thank you. Your email address has been confirmed successfully. You will receive research updates from VOC Research World.",
      ),
    );
  }

  // Re-read status if another request completed confirmation first.
  const latest = await db(
    `research_subscribers?select=status&id=eq.${encodeURIComponent(subscriber.id)}&limit=1`,
  );

  const latestStatus = Array.isArray(latest)
    ? latest[0]?.status
    : undefined;

  if (latestStatus === "confirmed") {
    return htmlResponse(
      page(
        "Subscription Confirmed",
        "Your email subscription is confirmed. Thank you for joining VOC Research World.",
      ),
    );
  }

  return htmlResponse(
    page(
      "Unable to Confirm",
      "We could not complete this request. Please try again or contact VOC Research World.",
    ),
    400,
  );
}

async function handlePost(
  request: Request,
  origin: string | null,
): Promise<Response> {
  const contentLength = Number(
    request.headers.get("content-length") || "0",
  );

  if (contentLength > MAX_BODY_SIZE) {
    return jsonResponse(
      { error: "Request is too large." },
      413,
      origin,
    );
  }

  const rawBody = await request.text();

  if (rawBody.length > MAX_BODY_SIZE) {
    return jsonResponse(
      { error: "Request is too large." },
      413,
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
        { error: "Invalid request." },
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

  // Honeypot: silently accept automated submissions without processing them.
  if (
    typeof input.website === "string" &&
    input.website.trim().length > 0
  ) {
    return jsonResponse({
      success: true,
      message: "If the address is eligible, a confirmation email will be sent.",
    }, 200, origin);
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
    success: true,
    message:
      "If the address is eligible, a confirmation email will be sent.",
  };

  const claim = await claimConfirmation(email);

  if (
    claim.outcome === "already_confirmed" ||
    claim.outcome === "cooldown"
  ) {
    return jsonResponse(genericResponse, 200, origin);
  }

  // Accept the migration's claim outcome and the equivalent send label.
  if (
    claim.outcome !== "claimed" &&
    claim.outcome !== "send"
  ) {
    throw new Error("Subscription claim could not be completed.");
  }

  const token = claim.confirmation_token;
  const claimedAt = claim.claimed_at;
  const claimedEmail = claim.email || email;

  if (
    typeof token !== "string" ||
    typeof claimedAt !== "string"
  ) {
    throw new Error("Subscription claim data is incomplete.");
  }

  try {
    await sendConfirmationEmail(claimedEmail, token);
  } catch (error) {
    try {
      await releaseConfirmation(
        claimedEmail,
        token,
        claimedAt,
      );
    } catch {
      console.error("Failed to release subscription email claim.");
    }

    console.error("Confirmation email delivery failed.");
    throw error;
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
      return await handlePost(request, origin);
    }

    return jsonResponse(
      { error: "Method not allowed." },
      405,
      origin,
    );
  } catch (error) {
    console.error(
      "Research subscription request failed:",
      error instanceof Error ? error.message : "Unknown error",
    );

    return jsonResponse(
      { error: "The request could not be completed. Please try again later." },
      500,
      origin,
    );
  }
});
