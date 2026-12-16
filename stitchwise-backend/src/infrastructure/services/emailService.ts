/**
 * Outbound email through Resend's REST API (gap 57).
 *
 * The site could never send email: the contact page was a `mailto:` link, so a
 * message from a visitor only ever existed if their own mail client opened. This
 * service is the one place that talks to the email provider, using plain `fetch`
 * against Resend's HTTP API — no new dependency, nothing to install at publish
 * time (which matters: the deploy tree's `node_modules` lives in /tmp and is
 * rebuilt from the lockfile).
 *
 * Configuration is read from the environment at call time, never cached at
 * import: the owner's secrets are injected into the running process, so a key
 * saved today works without a rebuild.
 *
 *   RESEND_API_KEY — the API key. Missing means "email is not configured", and
 *                    every caller must report that as a clear 503.
 *   EMAIL_FROM     — the From header. Defaults to Resend's own onboarding
 *                    address, which can send without a verified domain.
 *
 * `sendEmail` never throws and never reports success it did not get: it returns
 * a discriminated result, so a route can only answer 200 when the provider
 * actually accepted the message.
 */

/** Resend's send endpoint. */
export const RESEND_API_URL = "https://api.resend.com/emails";

/** Fallback From header — Resend's shared test sender. */
export const DEFAULT_EMAIL_FROM = "StitchWise Studio <onboarding@resend.dev>";

/** Where a contact-form message goes. The customer-facing business address. */
export const CONTACT_INBOX = "stitchwiseandco@gmail.com";

/** Give up on a stalled request rather than hanging the visitor's form. */
export const EMAIL_TIMEOUT_MS = 10_000;

export type SendEmailInput = {
  /** One recipient, or several. */
  to: string | string[];
  subject: string;
  /** Plain-text body — always sent, so the message is readable everywhere. */
  text: string;
  /** Optional HTML body. */
  html?: string;
  /** Where a reply to this message should go (the visitor, for contact mail). */
  replyTo?: string;
};

export type SendEmailFailureReason =
  /** No RESEND_API_KEY in the environment — nothing was attempted. */
  | "not_configured"
  /** The provider answered with a non-2xx status. */
  | "rejected"
  /** The provider could not be reached at all. */
  | "unreachable";

export type SendEmailResult =
  | { ok: true; id: string | null }
  | { ok: false; reason: SendEmailFailureReason; status?: number; message: string };

/** The configured From header, or the Resend test sender. */
export function emailFrom(): string {
  const from = process.env.EMAIL_FROM?.trim();
  return from && from.length > 0 ? from : DEFAULT_EMAIL_FROM;
}

/** True when a key is present. Never reveals the key itself. */
export function isEmailConfigured(): boolean {
  const key = process.env.RESEND_API_KEY?.trim();
  return Boolean(key && key.length > 0);
}

/**
 * Send one message. Returns a result — it does not throw, so a route cannot
 * turn a provider failure into an unhandled 500 or, worse, a silent success.
 */
export async function sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    return {
      ok: false,
      reason: "not_configured",
      message: "Email is not configured: RESEND_API_KEY is missing.",
    };
  }

  const payload: Record<string, unknown> = {
    from: emailFrom(),
    to: Array.isArray(input.to) ? input.to : [input.to],
    subject: input.subject,
    text: input.text,
  };
  if (input.html) payload.html = input.html;
  if (input.replyTo) payload.reply_to = input.replyTo;

  let response: Response;
  try {
    response = await fetch(RESEND_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
    });
  } catch (err) {
    console.error({ event: "send_email_unreachable", error: String(err) });
    return {
      ok: false,
      reason: "unreachable",
      message: "Could not reach the email service.",
    };
  }

  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    // Resend answers { statusCode, name, message }. Keep the message for the
    // log and for the operator-facing reply; it never contains the key.
    const detail =
      body && typeof body === "object" && typeof (body as { message?: unknown }).message === "string"
        ? (body as { message: string }).message
        : `HTTP ${response.status}`;
    console.error({
      event: "send_email_rejected",
      status: response.status,
      detail,
    });
    return {
      ok: false,
      reason: "rejected",
      status: response.status,
      message: detail,
    };
  }

  const id =
    body && typeof body === "object" && typeof (body as { id?: unknown }).id === "string"
      ? (body as { id: string }).id
      : null;
  return { ok: true, id };
}
