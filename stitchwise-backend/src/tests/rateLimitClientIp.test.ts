/**
 * Regression pin for the shared rate-limit bucket (gap 87).
 *
 * Behind the platform proxy, with `trust proxy` unset, `req.ip` was the proxy
 * address, so every visitor shared one 100/min bucket: one busy visitor locked
 * the whole shop out (and express-rate-limit logged
 * ERR_ERL_UNEXPECTED_X_FORWARDED_FOR). The fix is a real hop count (1) plus a
 * limiter keyed on the client address, so two visitors get two buckets and a
 * forged X-Forwarded-For entry cannot mint new ones.
 */
import express from "express";
import request from "supertest";
import fs from "node:fs";
import path from "node:path";
import {
  applyProxyTrust,
  createApiRateLimiter,
  RATE_LIMIT_MAX,
  TRUST_PROXY_HOPS,
} from "../infrastructure/http/rateLimit";

const CLIENT_A = "203.0.113.10";
const CLIENT_B = "198.51.100.7";

/** The same wiring createApp() uses: trust the proxy, then limit. */
function buildApp(): express.Express {
  const app = express();
  applyProxyTrust(app);
  app.use(createApiRateLimiter());
  app.get("/api/ping", (req, res) => {
    res.json({ ip: req.ip });
  });
  return app;
}

async function exhaust(app: express.Express, forwardedFor: string): Promise<void> {
  for (let i = 0; i < RATE_LIMIT_MAX; i += 1) {
    await request(app).get("/api/ping").set("X-Forwarded-For", forwardedFor).expect(200);
  }
}

describe("rate limiter keys on the client address", () => {
  it("trusts exactly one proxy hop, not a boolean", () => {
    const app = buildApp();
    expect(app.get("trust proxy")).toBe(1);
    expect(TRUST_PROXY_HOPS).toBe(1);
  });

  it("resolves req.ip to the visitor the proxy appended", async () => {
    const app = buildApp();
    const res = await request(app).get("/api/ping").set("X-Forwarded-For", CLIENT_A).expect(200);
    expect(res.body.ip).toBe(CLIENT_A);
  });

  it("gives two different X-Forwarded-For addresses separate buckets", async () => {
    const app = buildApp();

    // Visitor A uses up their whole allowance...
    await exhaust(app, CLIENT_A);
    await request(app).get("/api/ping").set("X-Forwarded-For", CLIENT_A).expect(429);

    // ...and visitor B is untouched: their own bucket starts full.
    await request(app).get("/api/ping").set("X-Forwarded-For", CLIENT_B).expect(200);
  });

  it("a forged leftmost X-Forwarded-For entry cannot mint a new bucket", async () => {
    const app = buildApp();

    // The proxy appends the real client address on the right; a client that
    // prepends its own value on the left must not get a fresh bucket each time.
    for (let i = 0; i < RATE_LIMIT_MAX; i += 1) {
      await request(app)
        .get("/api/ping")
        .set("X-Forwarded-For", `10.0.0.${i}, ${CLIENT_A}`)
        .expect(200);
    }
    await request(app).get("/api/ping").set("X-Forwarded-For", `10.9.9.9, ${CLIENT_A}`).expect(429);
  });
});

describe("app.ts wiring", () => {
  const source = fs.readFileSync(path.resolve(__dirname, "..", "app.ts"), "utf8");

  it("applies proxy trust before mounting the limiter", () => {
    expect(source.indexOf("applyProxyTrust(app)")).toBeGreaterThan(-1);
    expect(source.indexOf("applyProxyTrust(app)")).toBeLessThan(
      source.indexOf("createApiRateLimiter()"),
    );
  });

  it("keeps the Stripe webhook mounted before the limiter", () => {
    const webhook = source.indexOf("createStripeWebhookRouter(prisma)");
    expect(webhook).toBeGreaterThan(-1);
    expect(webhook).toBeLessThan(source.indexOf("createApiRateLimiter()"));
  });
});
