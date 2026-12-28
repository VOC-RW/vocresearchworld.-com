import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const BREVO_API_KEY = Deno.env.get("BREVO_API_KEY") ?? "";

const SITE_URL = "https://voc-research-world.runs-at.dev/";
const FUNCTION_URL =
  "https://wngsqgjkendxqmlgwvjy.supabase.co/functions/v1/research-subscribe";

const BREVO_LIST_ID = 3;
const SENDER_EMAIL = "aolaniyan59@gmail.com";
const SENDER_NAME = "VOC Research World";

const MAX_BODY_BYTES = 10_000;

const ALLOWED_ORIGINS = new Set([
  "https://voc-research-world.runs-at.dev",
  "https://voc-rw.github.io/vocresearchworld.-com",
  "https://voc-rw.github.io",
]);

function cors(origin: string | null) {
  const allow =
    origin && ALLOWED_ORIGINS.has(origin)
      ? origin
      : "https://voc-research-world.runs-at.dev";

  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers":
      "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Vary": "Origin",
  };
}

function json(
  data: unknown,
  status = 200,
  origin: string | null = null,
) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...cors(origin),
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function page(title: string, message: string, status = 200) {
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
    </head>
    <body style="margin:0;background:#f3f8fa;font:16px Arial,sans-serif;color:#142c3d">
      <main style="max-width:650px;margin:8vh auto;padding:32px;background:white;border:1px solid #dce7ed;border-radius:14px">
        <p style="color:#1687c9;font-weight:bold;letter-spacing:.12em">
          VOC RESEARCH WORLD
        </p>
        <h1>${safeTitle}</h1>
        <p style="line-height:1.7">${safeMessage}</p>
        <p>
          <a href="${SITE_URL}" style="color:#087fb5;font-weight:bold">
            Return to VOC Research World
          </a>
        </p>
      </main>
    </body>
    </html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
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

function validEmail(email: string): boolean {
  return email.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function validUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    .test(value);
}

function checkConfiguration(): boolean {
  return Boolean(SUPABASE_URL && SERVICE_KEY && BREVO_API_KEY);
}

async function db(
  path: string,
  init: RequestInit = {},
): Promise<any> {
  if (!SERVICE_KEY || !SUPABASE_URL) {
    throw new Error("Database configuration unavailable.");
  }

  const result = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
      ...(init.headers ?? {}),
    },
  });

  const body = await result.text();

  if (!result.ok) {
    throw new Error(`Database request failed (${result.status}).`);
  }

  return body ? JSON.parse(body) : [];
}

async function brevo(path: string, body: unknown): Promise<any> {
  if (!BREVO_API_KEY) {
    throw new Error("Email provider configuration unavailable.");
  }

  const result = await fetch(`https://api.brevo.com/v3/${path}`, {
    method: "POST",
    headers: {
      "api-key": BREVO_API_KEY,
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

  const responseText = await result.text();

  if (!result.ok) {
    // Do not expose provider response bodies or subscriber information.
    throw new Error(`Email provider request failed (${result.status}).`);
  }

  return responseText ? JSON.parse(responseText) : {};
}

async function sendConfirmationEmail(
  email: string,
  token: string,
): Promise<void> {
  const confirmUrl =
    `${FUNCTION_URL}?action=confirm&token=${encodeURIComponent(token)}`;

  await brevo("smtp/email", {
    sender: {
      name: SENDER_NAME,
      email: SENDER_EMAIL,
    },
    to: [{ email }],
    subject: "Confirm your VOC Research World subscription",
    htmlContent: `
      <div style="font-family:Arial,sans-serif;color:#142c3d;line-height:1.7;max-width:620px;margin:auto">
        <h2 style="color:#071827">VOC Research World</h2>

        <p>
          Thank you for your interest in our research and scientific publications.
        </p>

        <p>
          Please confirm that you want to receive email updates when
          new research and articles are published.
        </p>

        <p style="margin:28px 0">
          <a href="${confirmUrl}"
             style="background:#087fb5;color:#fff;text-decoration:none;padding:13px 20px;border-radius:6px;display:inline-block;font-weight:bold">
            Confirm subscription
          </a>
        </p>

        <p>
          If you did not request these updates, you can ignore this email.
        </p>

        <p style="font-size:12px;color:#657987">
          Science · Innovation · Global Impact
        </p>
      </div>
    `,
  });
}

async function sendWelcomeEmail(email: string): Promise<void> {
  await brevo("smtp/email", {
    sender: {
      name: SENDER_NAME,
      email: SENDER_EMAIL,
    },
    to: [{ email }],
    subject: "Welcome to VOC Research World!",
    htmlContent: `
      <div style="font-family:Arial,sans-serif;color:#142c3d;line-height:1.7;max-width:620px;margin:auto">
        <h2 style="color:#071827">Welcome to VOC Research World!</h2>

        <p>
          Thank you for confirming your subscription and joining our
          growing global community.
        </p>

        <p>
          VOC Research World is committed to promoting scientific research,
          innovation, knowledge sharing and global impact.
        </p>

        <p>As a subscriber, you can look forward to receiving:</p>

        <ul>
          <li>Newly published research and scientific articles</li>
          <li>Updates on research projects and innovations</li>
          <li>Scientific discoveries and developments</li>
          <li>Educational resources and opportunities for collaboration</li>
        </ul>

        <p>
          Whether you are a student, researcher, scientist, academic writer
          or innovator, we are delighted to have you with us.
        </p>

        <p>
          Together, let us advance knowledge, inspire innovation and create
          meaningful global impact.
        </p>

        <p>
          <a href="${SITE_URL}" style="color:#087fb5;font-weight:bold">
            Explore VOC Research World
          </a>
        </p>

        <p>
          Warm regards,<br>
          <strong>VOC Research World Editorial Team</strong>
        </p>

        <p style="font-size:12px;color:#657987">
          Science · Innovation · Global Impact
        </p>
      </div>
    `,
  });
}

// Claim a confirmation send through the atomic database function.
async function claimConfirmation(email: string): Promise<any> {
  const result = await db("rpc/claim_research_subscription_confirmation", {
    method: "POST",
    body: JSON.stringify({ p_email: email }),
  });

  return Array.isArray(result) ? result[0] : result;
}

// Release only the exact claim if Brevo delivery fails.
async function releaseConfirmationClaim(
  email: string,
  token: string,
  claimedAt: string,
): Promise<void> {
  await db("rpc/release_research_subscription_confirmation", {
    method: "POST",
    body: JSON.stringify({
      p_email: email,
      p_token: token,
      p_claimed_at: claimedAt,
    }),
  });
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");

  if (req.method === "OPTIONS") {
    return new Response("ok", {
      headers: cors(origin),
    });
  }

  if (!checkConfiguration()) {
    console.error("Newsletter function configuration is incomplete.");

    if (req.method === "GET") {
      return page(
        "Temporarily unavailable",
        "This service is temporarily unavailable. Please try again later.",
        503,
      );
    }

    return json(
      { error: "Service temporarily unavailable." },
      503,
      origin,
    );
  }

  try {
    const url = new URL(req.url);

    // Confirmation and unsubscribe links.
    if (req.method === "GET") {
      const action = url.searchParams.get("action");
      const token = url.searchParams.get("token");

      if (!token || !validUuid(token)) {
        return page(
          "Invalid link",
          "This link is invalid or incomplete.",
          400,
        );
      }

      if (action !== "confirm" && action !== "unsubscribe") {
        return page(
          "Invalid link",
          "This subscription link does not contain a supported action.",
          400,
        );
      }

      const rows = await db(
        `research_subscribers?select=id,email,status,confirmation_token&confirmation_token=eq.${encodeURIComponent(token)}&limit=1`,
      );

      const subscriber = rows[0];

      if (!subscriber) {
        return page(
          "Link expired",
          "We could not find a subscription matching this link. You can return to our website and subscribe again.",
          404,
        );
      }

      if (action === "confirm") {
        if (subscriber.status === "unsubscribed") {
          return page(
            "Subscription not active",
            "This email address was unsubscribed. Please use the website form if you want to subscribe again.",
          );
        }

        if (subscriber.status === "confirmed") {
          return page(
            "Subscription confirmed",
            "Your email is already confirmed. Thank you for being part of VOC Research World.",
          );
        }

        // Add the contact to the existing Brevo list.
        await brevo("contacts", {
          email: subscriber.email,
          listIds: [BREVO_LIST_ID],
          updateEnabled: true,
        });

        // Only one concurrent confirmation request can change pending
        // to confirmed and trigger the welcome email.
        const changed = await db(
          `research_subscribers?id=eq.${encodeURIComponent(subscriber.id)}&status=eq.pending`,
          {
            method: "PATCH",
            body: JSON.stringify({
              status: "confirmed",
              confirmed_at: new Date().toISOString(),
              confirmation_sent_at: null,
            }),
          },
        );

        if (changed.length > 0) {
          try {
            await sendWelcomeEmail(subscriber.email);
          } catch {
            // A welcome-email failure must not undo confirmation.
            console.error("Welcome email delivery failed.");
          }

          return page(
            "Subscription confirmed",
            "Thank you. Your email is confirmed, and you will receive updates when new research is published.",
          );
        }

        // Another request may have confirmed or unsubscribed the record.
        const latest = await db(
          `research_subscribers?select=status& id=eq.${encodeURIComponent(subscriber.id)}&limit=1`
            .replace("?select=status& id=", "?select=status&id="),
        );

        if (latest[0]?.status === "unsubscribed") {
          return page(
            "Subscription not active",
            "This email address is no longer subscribed.",
          );
        }

        return page(
          "Subscription confirmed",
          "Your subscription has already been processed. Thank you for your interest in VOC Research World.",
        );
      }

      // Unsubscribe behaviour retained from the existing endpoint.
      await db(
        `research_subscribers?id=eq.${encodeURIComponent(subscriber.id)}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            status: "unsubscribed",
            unsubscribed_at: new Date().toISOString(),
            confirmation_sent_at: null,
          }),
        },
      );

      return page(
        "Unsubscribed",
        "You will no longer receive VOC Research World publication notifications.",
      );
    }

    if (req.method !== "POST") {
      return json(
        { error: "Method not allowed." },
        405,
        origin,
      );
    }

    // Read the body once and enforce a small request-size limit.
    const rawBody = await req.text();

    if (new TextEncoder().encode(rawBody).length > MAX_BODY_BYTES) {
      return json(
        { error: "Request too large." },
        413,
        origin,
      );
    }

    let input: {
      email?: unknown;
      website?: unknown;
    };

    try {
      input = JSON.parse(rawBody);
    } catch {
      return json(
        { error: "Please submit a valid email address." },
        400,
        origin,
      );
    }

    // Honeypot: silently accept automated submissions without processing.
    if (
      typeof input.website === "string" &&
      input.website.trim().length > 0
    ) {
      return json(
        {
          message:
            "If the address can be subscribed, a confirmation email will be sent.",
        },
        200,
        origin,
      );
    }

    const email = typeof input.email === "string"
      ? input.email.trim().toLowerCase()
      : "";

    if (!validEmail(email)) {
      return json(
        { error: "Enter a valid email address." },
        400,
        origin,
      );
    }

    // All valid requests receive the same public response.
    // The database decides whether a send is allowed.
    const genericMessage =
      "If the address can be subscribed, a confirmation email will be sent.";

    const claim = await claimConfirmation(email);

    if (!claim || typeof claim.outcome !== "string") {
      throw new Error("Subscription claim returned an invalid result.");
    }

    if (claim.outcome === "already_confirmed" ||
        claim.outcome === "cooldown") {
      return json({ message: genericMessage }, 200, origin);
    }

    if (
      claim.outcome !== "claimed" ||
      typeof claim.email !== "string" ||
      typeof claim.confirmation_token !== "string" ||
      typeof claim.claimed_at !== "string"
    ) {
      throw new Error("Subscription claim could not be completed.");
    }

    try {
      await sendConfirmationEmail(
        claim.email,
        claim.confirmation_token,
      );
    } catch (emailError) {
      try {
        await releaseConfirmationClaim(
          claim.email,
          claim.confirmation_token,
          claim.claimed_at,
        );
      } catch {
        console.error("Failed to release newsletter confirmation claim.");
      }

      console.error(
        "Newsletter confirmation delivery failed:",
        String(emailError),
      );

      return json(
        { error: "We could not send the confirmation email. Please try again later." },
        503,
        origin,
      );
    }

    return json(
      { message: genericMessage },
      200,
      origin,
    );
  } catch (error) {
    console.error(
      "research-subscribe processing failed:",
      String(error),
    );

    return json(
      {
        error:
          "We could not complete the request right now. Please try again later.",
      },
      500,
      origin,
    );
  }
});
