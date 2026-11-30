/**
 * Client-address rate limiting behind the platform proxy.
 *
 * The app is always served through the platform's single reverse proxy, so
 * every request arrives from the proxy's socket address. With `trust proxy`
 * unset, `req.ip` is that one proxy address and the whole shop shares a single
 * 100/min bucket: one busy visitor locks everyone else out (gap 87, and the
 * `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR` warning in the logs).
 *
 * `trust proxy = 1` — a real hop count, never `true` — tells Express to trust
 * exactly one hop, so `req.ip` becomes the address that hop appended to
 * `X-Forwarded-For`: the visitor. `true` would trust every hop and read the
 * leftmost entry, which a client can forge to mint unlimited buckets.
 */
import type { Application, Request } from "express";
import rateLimit from "express-rate-limit";

/** Reverse proxies in front of the app: exactly one, the platform's. */
export const TRUST_PROXY_HOPS = 1;

export const RATE_LIMIT_WINDOW_MS = 60 * 1000;

/** Requests allowed per client address per window. */
export const RATE_LIMIT_MAX = 100;

/**
 * Trust exactly one proxy hop so `req.ip` is the visitor, not the proxy.
 * Must run before the rate limiter is mounted.
 */
export function applyProxyTrust(app: Application): void {
  app.set("trust proxy", TRUST_PROXY_HOPS);
}

/**
 * One bucket per client address. Keyed on `req.ip`, which `applyProxyTrust`
 * resolves through the single trusted hop; never on the socket address, which
 * is the same for every visitor. (`ipKeyGenerator` from express-rate-limit is
 * ESM-only in 7.5.1 and this backend compiles to CommonJS, so the key is taken
 * from `req.ip` directly — the same value the library's default uses.)
 */
export function clientAddressKey(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? "unknown";
}

/** Per-client-address limiter: one bucket per visitor, never one per shop. */
export function createApiRateLimiter(): ReturnType<typeof rateLimit> {
  return rateLimit({
    windowMs: RATE_LIMIT_WINDOW_MS,
    max: RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: clientAddressKey,
  });
}
