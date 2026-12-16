/**
 * Outbound email routes (gap 57).
 *
 *   POST /api/contact            — public. A visitor's message is validated and
 *                                  emailed to the business inbox, with reply_to
 *                                  set to the visitor so the owner can just hit
 *                                  reply. Rate-limited per client address: it is
 *                                  the only unauthenticated endpoint that causes
 *                                  the business to send mail.
 *   POST /api/admin/test-email   — guarded by x-admin-key (PATTERN_ADMIN_SECRET,
 *                                  the same gate as the other admin routes).
 *                                  Sends one test message to an address in the
 *                                  body, so "can this site send email at all?"
 *                                  is answered by a real email rather than a log.
 *
 * A missing RESEND_API_KEY is always a 503 with a plain reason — never a 500,
 * and never a 200 that pretends something was sent.
 */
import { Router, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { clientAddressKey } from "../http/rateLimit";
import {
  CONTACT_INBOX,
  isEmailConfigured,
  sendEmail,
  type SendEmailResult,
} from "../services/emailService";

/** Contact-form window: long enough that a refresh cannot flood the inbox. */
export const CONTACT_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

/** Messages allowed from one client address per window. */
export const CONTACT_RATE_LIMIT_MAX = 5;

const ContactSchema = z.object({
  name: z.string().trim().min(1, "Your name is required").max(120),
  email: z.string().trim().email("A valid email address is required").max(200),
  message: z.string().trim().min(1, "A message is required").max(5000),
});

const TestEmailSchema = z.object({
  to: z.string().trim().email("A valid recipient address is required").max(200),
});

const NOT_CONFIGURED =
  "Email is not configured on this server: RESEND_API_KEY is missing. " +
  "Add the key and try again.";

/** Maps a failed send onto the HTTP answer the caller deserves. */
function failureResponse(res: Response, result: Extract<SendEmailResult, { ok: false }>): void {
  if (result.reason === "not_configured") {
    res.status(503).json({ error: NOT_CONFIGURED });
    return;
  }
  res.status(502).json({ error: `The email could not be sent: ${result.message}` });
}

/** The contact-form body as the owner reads it in her inbox. */
function contactBody(name: string, email: string, message: string): string {
  return [
    "New message from the StitchWise Studio website.",
    "",
    `Name:  ${name}`,
    `Email: ${email}`,
    `Received: ${new Date().toISOString()}`,
    "",
    "Message:",
    message,
  ].join("\n");
}

export function createContactRouter(): Router {
  const router = Router();

  // One bucket per visitor for the contact form only — the global /api limiter
  // still applies, this just stops one address filling the inbox.
  const contactLimiter = rateLimit({
    windowMs: CONTACT_RATE_LIMIT_WINDOW_MS,
    max: CONTACT_RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: clientAddressKey,
    message: { error: "Too many messages sent. Please try again later." },
  });

  router.post("/contact", contactLimiter, async (req: Request, res: Response) => {
    // Check configuration before anything else: with no key there is nothing
    // this endpoint can do, and the caller must hear that plainly (503).
    if (!isEmailConfigured()) {
      res.status(503).json({ error: NOT_CONFIGURED });
      return;
    }

    const parsed = ContactSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Validation failed", details: parsed.error.issues });
      return;
    }

    const { name, email, message } = parsed.data;
    try {
      const result = await sendEmail({
        to: CONTACT_INBOX,
        subject: `Website message from ${name}`,
        text: contactBody(name, email, message),
        replyTo: email,
      });
      if (!result.ok) {
        failureResponse(res, result);
        return;
      }
      res.status(200).json({ ok: true });
    } catch (err) {
      console.error({ event: "contact_email_error", error: String(err) });
      res.status(500).json({ error: "Internal server error" });
    }
  });

  router.post("/admin/test-email", async (req: Request, res: Response) => {
    const secret = process.env.PATTERN_ADMIN_SECRET;
    if (!secret) {
      res.status(503).json({ error: "Email admin is not configured" });
      return;
    }
    if (req.headers["x-admin-key"] !== secret) {
      res.status(401).json({ error: "Invalid admin key" });
      return;
    }

    if (!isEmailConfigured()) {
      res.status(503).json({ error: NOT_CONFIGURED });
      return;
    }

    const parsed = TestEmailSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Validation failed", details: parsed.error.issues });
      return;
    }

    try {
      const result = await sendEmail({
        to: parsed.data.to,
        subject: "StitchWise Studio test email",
        text: [
          "This is a test message from the StitchWise Studio website.",
          "",
          "If you are reading it, the site can send email.",
          `Sent: ${new Date().toISOString()}`,
        ].join("\n"),
      });
      if (!result.ok) {
        failureResponse(res, result);
        return;
      }
      res.status(200).json({ ok: true, id: result.id });
    } catch (err) {
      console.error({ event: "test_email_error", error: String(err) });
      res.status(500).json({ error: "Internal server error" });
    }
  });

  return router;
}
