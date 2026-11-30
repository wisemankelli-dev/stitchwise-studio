/**
 * TEMPORARY diagnostic endpoint — added to measure what address the platform's
 * proxies actually deliver to this process. Remove once the measurement is read.
 *
 * GET /api/_diag/ip — requires x-admin-key matching PATTERN_ADMIN_SECRET.
 * Answers 404 (not 401) to anything else, so the route's existence is not
 * advertised to the public.
 *
 * Returns the raw inputs only; it does not interpret them:
 *   ip                     — req.ip as Express resolved it (trust proxy applied)
 *   remoteAddress          — the TCP peer (req.socket.remoteAddress)
 *   xForwardedFor          — the raw X-Forwarded-For header string, if sent
 *   xRealIp                — X-Real-IP header, if sent
 *   forwarded              — Forwarded header, if sent
 *   cloudfrontViewerAddress — CloudFront-Viewer-Address header, if sent
 */
import { Router, type Request, type Response } from "express";

/** Single header value as a string (headers may arrive as string[]). */
function headerValue(req: Request, name: string): string | null {
  const raw = req.headers[name];
  if (raw === undefined) return null;
  return Array.isArray(raw) ? raw.join(", ") : raw;
}

export function createDiagIpRouter(): Router {
  const router = Router();

  router.get("/_diag/ip", (req: Request, res: Response) => {
    const secret = process.env.PATTERN_ADMIN_SECRET;
    const key = req.headers["x-admin-key"];
    // Fail closed and indistinguishably: no secret configured, no key given, or
    // a wrong key all look like a route that does not exist.
    if (!secret || typeof key !== "string" || key !== secret) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    res.status(200).json({
      ip: req.ip ?? null,
      remoteAddress: req.socket?.remoteAddress ?? null,
      xForwardedFor: headerValue(req, "x-forwarded-for"),
      xRealIp: headerValue(req, "x-real-ip"),
      forwarded: headerValue(req, "forwarded"),
      cloudfrontViewerAddress: headerValue(req, "cloudfront-viewer-address"),
    });
  });

  return router;
}
