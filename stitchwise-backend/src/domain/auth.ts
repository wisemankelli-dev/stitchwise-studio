import { z } from "zod";

// ─── Auth Types ────────────────────────────────────────────────────────────

export interface SignupInput {
  email: string;
  password: string;
  name: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface AuthPayload {
  userId: string;
  email: string;
  name: string;
  tier: string;
}

export interface AuthTokens {
  token: string;
  user: AuthPayload;
}

export interface JwtPayload {
  userId: string;
  email: string;
}

// ─── Zod Schemas ───────────────────────────────────────────────────────────

/**
 * The one password rule in the product. Signup and password reset both use it,
 * so a password accepted at signup can always be chosen again on reset — and a
 * reset can never set a password signup would have refused.
 */
export const PasswordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(128);

export const SignupSchema = z.object({
  email: z.string().email("Valid email is required"),
  password: PasswordSchema,
  name: z.string().min(1, "Name is required").max(200),
});

/** A request for a reset link. The answer never depends on whether it exists. */
export const ForgotPasswordSchema = z.object({
  email: z.string().trim().email("Valid email is required").max(200),
});

/** Spending a reset link. */
export const ResetPasswordSchema = z.object({
  token: z.string().trim().min(1, "A reset token is required").max(200),
  password: PasswordSchema,
});

export const LoginSchema = z.object({
  email: z.string().email("Valid email is required"),
  password: z.string().min(1, "Password is required"),
});