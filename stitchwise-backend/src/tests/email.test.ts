/**
 * Outbound email (gap 57).
 *
 * Pins the three promises the owner is waiting on:
 *  1. The public contact form really reaches the business inbox, with reply_to
 *     set to the visitor, so hitting reply answers the visitor.
 *  2. The admin test send is guarded by x-admin-key and answers a real result.
 *  3. A missing RESEND_API_KEY is a clear 503 — never a 500 and never a 200 that
 *     pretends something was sent.
 *
 * No network: `fetch` is stubbed, so the payload the provider would receive is
 * asserted directly.
 */
import express from "express";
import request from "supertest";
import {
  CONTACT_RATE_LIMIT_MAX,
  createContactRouter,
} from "../infrastructure/routes/contact";
import { CONTACT_INBOX, DEFAULT_EMAIL_FROM } from "../infrastructure/services/emailService";

const ADMIN_KEY = "test-admin-secret";
const VISITOR = { name: "Kelli", email: "kelli@example.com", message: "Do you ship to the UK?" };

type FetchCall = { url: string; init: RequestInit };

function buildApp(): express.Express {
  const app = express();
  app.use(express.json());
  app.use("/api", createContactRouter());
  return app;
}

/** Stubs fetch and records what the provider would have received. */
function stubFetch(impl?: (call: FetchCall) => Promise<Response>): jest.Mock {
  const mock = jest.fn((url: string, init: RequestInit) => {
    const call = { url, init };
    return impl
      ? impl(call)
      : Promise.resolve(new Response(JSON.stringify({ id: "msg_123" }), { status: 200 }));
  });
  (global as unknown as { fetch: unknown }).fetch = mock;
  return mock;
}

/** jest records the call as [url, init]. */
function callAt(fetchMock: jest.Mock, index = 0): FetchCall {
  const args = fetchMock.mock.calls[index] as [string, RequestInit];
  return { url: args[0], init: args[1] };
}

function sentBody(call: FetchCall): Record<string, unknown> {
  return JSON.parse(String(call.init.body)) as Record<string, unknown>;
}

const realFetch = global.fetch;
const realKey = process.env.RESEND_API_KEY;
const realFrom = process.env.EMAIL_FROM;
const realAdmin = process.env.PATTERN_ADMIN_SECRET;

beforeEach(() => {
  delete process.env.RESEND_API_KEY;
  delete process.env.EMAIL_FROM;
  process.env.PATTERN_ADMIN_SECRET = ADMIN_KEY;
});

afterEach(() => {
  jest.restoreAllMocks();
  (global as unknown as { fetch: unknown }).fetch = realFetch;
  if (realKey === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = realKey;
  if (realFrom === undefined) delete process.env.EMAIL_FROM;
  else process.env.EMAIL_FROM = realFrom;
  if (realAdmin === undefined) delete process.env.PATTERN_ADMIN_SECRET;
  else process.env.PATTERN_ADMIN_SECRET = realAdmin;
});

describe("POST /api/contact", () => {
  it("is a clear 503 when RESEND_API_KEY is missing, and sends nothing", async () => {
    const fetchMock = stubFetch();
    const res = await request(buildApp()).post("/api/contact").send(VISITOR).expect(503);

    expect(String(res.body.error)).toContain("RESEND_API_KEY");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("emails the business inbox with reply_to set to the visitor", async () => {
    process.env.RESEND_API_KEY = "re_test_key";
    const fetchMock = stubFetch();

    const res = await request(buildApp()).post("/api/contact").send(VISITOR).expect(200);
    expect(res.body).toEqual({ ok: true });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = callAt(fetchMock);
    expect(call.url).toBe("https://api.resend.com/emails");
    expect((call.init.headers as Record<string, string>).Authorization).toBe("Bearer re_test_key");

    const body = sentBody(call);
    expect(body.from).toBe(DEFAULT_EMAIL_FROM);
    expect(body.to).toEqual([CONTACT_INBOX]);
    expect(body.reply_to).toBe(VISITOR.email);
    expect(String(body.text)).toContain(VISITOR.message);
    expect(String(body.text)).toContain(VISITOR.name);
  });

  it("uses EMAIL_FROM when the owner sets one", async () => {
    process.env.RESEND_API_KEY = "re_test_key";
    process.env.EMAIL_FROM = "StitchWise Studio <hello@stitchwisestudio.com>";
    const fetchMock = stubFetch();

    await request(buildApp()).post("/api/contact").send(VISITOR).expect(200);
    expect(sentBody(callAt(fetchMock)).from).toBe(
      "StitchWise Studio <hello@stitchwisestudio.com>",
    );
  });

  it("rejects a message without the required fields", async () => {
    process.env.RESEND_API_KEY = "re_test_key";
    const fetchMock = stubFetch();

    await request(buildApp()).post("/api/contact").send({ name: "Kelli", email: "nope" }).expect(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports a provider rejection as 502, never as success", async () => {
    process.env.RESEND_API_KEY = "re_test_key";
    stubFetch(() =>
      Promise.resolve(
        new Response(JSON.stringify({ message: "Domain is not verified" }), { status: 403 }),
      ),
    );

    const res = await request(buildApp()).post("/api/contact").send(VISITOR).expect(502);
    expect(String(res.body.error)).toContain("Domain is not verified");
  });

  it("reports an unreachable provider as 502, never as success", async () => {
    process.env.RESEND_API_KEY = "re_test_key";
    stubFetch(() => Promise.reject(new Error("ECONNREFUSED")));

    await request(buildApp()).post("/api/contact").send(VISITOR).expect(502);
  });

  it("rate-limits one client address", async () => {
    process.env.RESEND_API_KEY = "re_test_key";
    stubFetch();
    const app = buildApp();

    for (let i = 0; i < CONTACT_RATE_LIMIT_MAX; i += 1) {
      await request(app).post("/api/contact").send(VISITOR).expect(200);
    }
    await request(app).post("/api/contact").send(VISITOR).expect(429);
  });
});

describe("POST /api/admin/test-email", () => {
  it("is a clear 503 when RESEND_API_KEY is missing", async () => {
    const fetchMock = stubFetch();
    const res = await request(buildApp())
      .post("/api/admin/test-email")
      .set("x-admin-key", ADMIN_KEY)
      .send({ to: "owner@example.com" })
      .expect(503);

    expect(String(res.body.error)).toContain("RESEND_API_KEY");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a missing or wrong admin key", async () => {
    process.env.RESEND_API_KEY = "re_test_key";
    const fetchMock = stubFetch();

    await request(buildApp()).post("/api/admin/test-email").send({ to: "a@b.com" }).expect(401);
    await request(buildApp())
      .post("/api/admin/test-email")
      .set("x-admin-key", "wrong")
      .send({ to: "a@b.com" })
      .expect(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends one test message to the address in the body", async () => {
    process.env.RESEND_API_KEY = "re_test_key";
    const fetchMock = stubFetch();

    const res = await request(buildApp())
      .post("/api/admin/test-email")
      .set("x-admin-key", ADMIN_KEY)
      .send({ to: "owner@example.com" })
      .expect(200);

    expect(res.body).toEqual({ ok: true, id: "msg_123" });
    const body = sentBody(callAt(fetchMock));
    expect(body.to).toEqual(["owner@example.com"]);
    expect(String(body.subject)).toContain("test");
  });
});
