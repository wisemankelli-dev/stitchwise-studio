import { Router, type Request, type Response } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import rateLimit from "express-rate-limit";
import { PrismaClient } from "@prisma/client";
import {
  ForgotPasswordSchema,
  LoginSchema,
  ResetPasswordSchema,
  SignupSchema,
} from "../../domain/auth";
import {
  generateResetToken,
  hashResetToken,
  isResetTokenExpired,
  resetEmailHtml,
  resetEmailText,
  resetTokenExpiry,
} from "../../domain/passwordReset";
import { materializePendingPurchases } from "../../domain/patternGrants";
import { applyPendingSubscription } from "../../domain/pendingSubscription";
import { clientAddressKey } from "../http/rateLimit";
import { JWT_SECRET } from "../middleware/auth";
import { PrismaCollageRepo } from "../db/prismaCollageRepo";
import { isEmailConfigured, sendEmail } from "../services/emailService";

const SALT_ROUNDS = 10;
const TOKEN_EXPIRY = "7d";

/** Reset requests allowed from one client address per window. */
export const FORGOT_PASSWORD_IP_MAX = 5;
export const FORGOT_PASSWORD_IP_WINDOW_MS = 15 * 60 * 1000;

/** Reset requests allowed for one email address per window — a mailbox guard. */
export const FORGOT_PASSWORD_EMAIL_MAX = 3;
export const FORGOT_PASSWORD_EMAIL_WINDOW_MS = 60 * 60 * 1000;

/** Attempts to spend a reset token from one client address per window. */
export const RESET_PASSWORD_IP_MAX = 10;
export const RESET_PASSWORD_IP_WINDOW_MS = 15 * 60 * 1000;

/**
 * The answer to every forgot-password request, whether or not the account
 * exists. Same status, same body, same words: the endpoint must never tell a
 * stranger which addresses have accounts.
 */
export const FORGOT_PASSWORD_RESPONSE = {
  ok: true,
  message:
    "If an account exists for that email, a link to reset the password is on its way. " +
    "Check your inbox, including the spam folder.",
};

/** One message for a link that is unknown, already spent, or past its time. */
const INVALID_RESET_TOKEN =
  "This reset link is not valid. It may have expired or already been used — request a new one.";

const EMAIL_NOT_CONFIGURED =
  "Email is not configured on this server: RESEND_API_KEY is missing. " +
  "Add the key and try again.";

/**
 * Rate-limit key for the per-email bucket. Falls back to the client address
 * when the body carries no usable address, so a malformed request still lands
 * in a bucket rather than sharing one global key.
 */
function emailKey(req: Request): string {
  const raw = (req.body as { email?: unknown } | undefined)?.email;
  const email = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return email.length > 0 ? `email:${email}` : `ip:${clientAddressKey(req)}`;
}

export function createAuthRouter(prisma: PrismaClient): Router {
  const router = Router();
  // Collage purchases materialise into the buyer's Collage studio on login.
  const collageRepo = new PrismaCollageRepo(prisma);

  // One bucket per visitor, and one per mailbox. A visitor refreshing the form
  // cannot flood an inbox, and a stranger cannot post one address to death.
  const forgotByIp = rateLimit({
    windowMs: FORGOT_PASSWORD_IP_WINDOW_MS,
    max: FORGOT_PASSWORD_IP_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: clientAddressKey,
    message: { error: "Too many reset requests. Please try again later." },
  });
  const forgotByEmail = rateLimit({
    windowMs: FORGOT_PASSWORD_EMAIL_WINDOW_MS,
    max: FORGOT_PASSWORD_EMAIL_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: emailKey,
    message: { error: "Too many reset requests for this email. Please try again later." },
  });
  const resetByIp = rateLimit({
    windowMs: RESET_PASSWORD_IP_WINDOW_MS,
    max: RESET_PASSWORD_IP_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: clientAddressKey,
    message: { error: "Too many attempts. Please try again later." },
  });

  /**
   * POST /api/auth/signup - Register a new user.
   */
  router.post("/auth/signup", async (req: Request, res: Response) => {
    try {
      const parsed = SignupSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Validation failed", details: parsed.error.issues });
        return;
      }

      const { email, password, name } = parsed.data;

      // Check if user already exists
      const existing = await prisma.user.findUnique({ where: { email } });
      if (existing) {
        res.status(409).json({ error: "A user with this email already exists" });
        return;
      }

      // Hash password
      const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

      // Create user
      const user = await prisma.user.create({
        data: { email, passwordHash, name, tier: "HOBBYIST" },
      });

      // A subscription paid with this email before the account existed is
      // applied here, so the first sign-in already lands on the paid tier.
      const paid = await applyPendingSubscription(prisma, user.email);
      const tier = paid?.tier ?? user.tier;

      // Generate token
      const token = jwt.sign({ userId: user.id, email: user.email, tier }, JWT_SECRET, {
        expiresIn: TOKEN_EXPIRY,
      });

      // Grant any purchased Pattern Library patterns to this account.
      await materializePendingPurchases(prisma, user.email, user.id, collageRepo);
      res.status(201).json({
        token,
        user: { userId: user.id, email: user.email, name: user.name, tier },
      });
    } catch (err) {
      console.error({ event: "signup_error", error: String(err) });
      res.status(500).json({ error: "Internal server error" });
    }
  });

  /**
   * POST /api/auth/login - Authenticate an existing user.
   */
  router.post("/auth/login", async (req: Request, res: Response) => {
    try {
      const parsed = LoginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Validation failed", details: parsed.error.issues });
        return;
      }

      const { email, password } = parsed.data;

      // Find user
      const user = await prisma.user.findUnique({ where: { email } });
      if (!user) {
        res.status(401).json({ error: "Invalid email or password" });
        return;
      }

      // Verify password
      const valid = await bcrypt.compare(password, user.passwordHash);
      if (!valid) {
        res.status(401).json({ error: "Invalid email or password" });
        return;
      }

      // A subscription paid with this email before the account existed is
      // applied here, so the first sign-in already lands on the paid tier.
      const paid = await applyPendingSubscription(prisma, user.email);
      const tier = paid?.tier ?? user.tier;

      // Generate token
      const token = jwt.sign({ userId: user.id, email: user.email, tier }, JWT_SECRET, {
        expiresIn: TOKEN_EXPIRY,
      });

      // Grant any purchased Pattern Library patterns to this account.
      await materializePendingPurchases(prisma, user.email, user.id, collageRepo);
      res.json({
        token,
        user: { userId: user.id, email: user.email, name: user.name, tier },
      });
    } catch (err) {
      console.error({ event: "login_error", error: String(err) });
      res.status(500).json({ error: "Internal server error" });
    }
  });

  /**
   * POST /api/auth/forgot-password — email a reset link.
   *
   * Answers 200 with the same body whether or not the account exists, so the
   * endpoint cannot be used to find out who has an account here. The one
   * different answer is 503 when the server cannot send email at all: that is
   * the same for every address, so it reveals nothing about any of them.
   *
   * The token is never stored: only its SHA-256 hash, with a 30-minute expiry.
   */
  router.post(
    "/auth/forgot-password",
    forgotByIp,
    forgotByEmail,
    async (req: Request, res: Response) => {
      if (!isEmailConfigured()) {
        res.status(503).json({ error: EMAIL_NOT_CONFIGURED });
        return;
      }

      const parsed = ForgotPasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Validation failed", details: parsed.error.issues });
        return;
      }

      const { email } = parsed.data;

      try {
        const user = await prisma.user.findUnique({ where: { email } });
        if (user) {
          const token = generateResetToken();
          await prisma.passwordResetToken.create({
            data: {
              userId: user.id,
              tokenHash: hashResetToken(token),
              expiresAt: resetTokenExpiry(),
            },
          });

          const result = await sendEmail({
            to: user.email,
            subject: "Reset your StitchWise Studio password",
            text: resetEmailText(token, user.email, user.name),
            html: resetEmailHtml(token, user.email, user.name),
          });
          if (!result.ok) {
            // The customer still hears "check your inbox" — that answer may not
            // depend on the account — but the operator needs the reason.
            console.error({
              event: "password_reset_email_failed",
              reason: result.reason,
              status: result.status,
            });
          }
        }
      } catch (err) {
        // Same rule: a failure behind the scenes never changes the answer.
        console.error({ event: "forgot_password_error", error: String(err) });
      }

      res.status(200).json(FORGOT_PASSWORD_RESPONSE);
    },
  );

  /**
   * POST /api/auth/reset-password — spend a reset link.
   *
   * The token works once: it is claimed inside the transaction that writes the
   * new password, so two racing requests cannot both succeed. Every other
   * outstanding link for that account is deleted in the same transaction.
   */
  router.post("/auth/reset-password", resetByIp, async (req: Request, res: Response) => {
    const parsed = ResetPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Validation failed", details: parsed.error.issues });
      return;
    }

    const { token, password } = parsed.data;

    try {
      const record = await prisma.passwordResetToken.findUnique({
        where: { tokenHash: hashResetToken(token) },
      });
      if (!record || record.usedAt !== null || isResetTokenExpired(record.expiresAt)) {
        res.status(400).json({ error: INVALID_RESET_TOKEN });
        return;
      }

      const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
      const spent = await prisma.$transaction(async (tx) => {
        const claim = await tx.passwordResetToken.updateMany({
          where: { id: record.id, usedAt: null },
          data: { usedAt: new Date() },
        });
        if (claim.count !== 1) return false;
        await tx.user.update({ where: { id: record.userId }, data: { passwordHash } });
        await tx.passwordResetToken.deleteMany({
          where: { userId: record.userId, id: { not: record.id } },
        });
        return true;
      });

      if (!spent) {
        res.status(400).json({ error: INVALID_RESET_TOKEN });
        return;
      }

      res.status(200).json({
        ok: true,
        message: "Your password has been changed. Sign in with your new password.",
      });
    } catch (err) {
      console.error({ event: "reset_password_error", error: String(err) });
      res.status(500).json({ error: "Internal server error" });
    }
  });

  return router;
}