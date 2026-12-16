/**
 * Password reset by email — the pieces that are worth testing on their own.
 *
 * The reset link is a bearer secret: whoever holds it can choose the password
 * for the account. So the database never sees the token itself, only its
 * SHA-256 hash — a leaked backup of the table cannot be turned back into a
 * working link. The token is 32 random bytes, base64url-encoded, and it works
 * exactly once, for 30 minutes.
 *
 * The link always points at www: the bare domain does not resolve, so a reset
 * mail built on it would be dead on arrival.
 */
import { createHash, randomBytes } from "crypto";

/** How long a reset link stays good for. */
export const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;

/** Entropy behind one token. */
export const PASSWORD_RESET_TOKEN_BYTES = 32;

/** The page that asks for the new password. Always the www host. */
export const PASSWORD_RESET_PAGE_URL = "https://www.stitchwisestudio.com/app/#/reset-password";

/** A fresh, unguessable token. Only ever shown to the user, never stored. */
export function generateResetToken(): string {
  return randomBytes(PASSWORD_RESET_TOKEN_BYTES).toString("base64url");
}

/** The only form of a token that is ever written down. */
export function hashResetToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** The link the customer clicks in the email. */
export function resetPasswordUrl(token: string): string {
  return `${PASSWORD_RESET_PAGE_URL}?token=${encodeURIComponent(token)}`;
}

/** When a token minted now stops working. */
export function resetTokenExpiry(now: Date = new Date()): Date {
  return new Date(now.getTime() + PASSWORD_RESET_TTL_MS);
}

/** True once the link is past its 30 minutes. */
export function isResetTokenExpired(expiresAt: Date, now: Date = new Date()): boolean {
  return expiresAt.getTime() <= now.getTime();
}

/** The message body the customer receives. Plain text, readable everywhere. */
export function resetEmailText(token: string, email: string, name?: string | null): string {
  const url = resetPasswordUrl(token);
  return [
    `Hi${name ? ` ${name}` : ""},`,
    "",
    `Someone asked to reset the password for the StitchWise Studio account ${email}.`,
    "",
    "Open this link to choose a new password:",
    url,
    "",
    "The link works once and expires in 30 minutes.",
    "",
    "If you did not ask for this, ignore this email — your password stays exactly as it is.",
  ].join("\n");
}

/** The same message in HTML, for inboxes that prefer it. */
export function resetEmailHtml(token: string, email: string, name?: string | null): string {
  const url = resetPasswordUrl(token);
  const escapedUrl = url.replace(/&/g, "&amp;");
  return [
    `<p>Hi${name ? ` ${escapeHtml(name)}` : ""},</p>`,
    `<p>Someone asked to reset the password for the StitchWise Studio account <strong>${escapeHtml(email)}</strong>.</p>`,
    `<p><a href="${escapedUrl}">Choose a new password</a></p>`,
    `<p>The link works once and expires in 30 minutes.</p>`,
    `<p>If you did not ask for this, ignore this email — your password stays exactly as it is.</p>`,
  ].join("\n");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
