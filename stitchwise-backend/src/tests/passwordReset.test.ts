/**
 * Password reset by email.
 *
 * Pins the promises this endpoint makes:
 *  1. Forgot-password answers the same 200 body whether or not the account
 *     exists — a stranger cannot use it to find out who has an account.
 *  2. A real account gets a link to the www reset page, and the database keeps
 *     only the SHA-256 hash of the token, with a 30-minute expiry.
 *  3. A token works once. A spent one, an expired one and a made-up one are all
 *     refused, and a good one invalidates the account's other links.
 *
 * No network and no database: `fetch` is stubbed and Prisma is an in-memory
 * double, so the assertions are about behaviour rather than a running server.
 */
import express from "express";
import request from "supertest";
import bcrypt from "bcryptjs";
import { createHash } from "crypto";
import type { PrismaClient } from "@prisma/client";
import {
  FORGOT_PASSWORD_EMAIL_MAX,
  FORGOT_PASSWORD_IP_MAX,
  FORGOT_PASSWORD_RESPONSE,
  createAuthRouter,
} from "../infrastructure/routes/auth";
import {
  PASSWORD_RESET_PAGE_URL,
  PASSWORD_RESET_TTL_MS,
  hashResetToken,
} from "../domain/passwordReset";

type FakeUser = {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  tier: string;
};

type FakeToken = {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
};

const EXISTING = {
  id: "user-1",
  email: "kelli@example.com",
  name: "Kelli",
  passwordHash: "old-hash",
  tier: "PRO",
};

/** The slice of Prisma these two routes touch, in memory. */
function createFakePrisma(seed: FakeUser[]) {
  const users = seed.map((u) => ({ ...u }));
  const tokens: FakeToken[] = [];
  let seq = 0;

  const user = {
    findUnique: async ({ where }: { where: { email?: string; id?: string } }) =>
      users.find(
        (u) =>
          (where.email !== undefined && u.email === where.email) ||
          (where.id !== undefined && u.id === where.id),
      ) ?? null,
    update: async ({ where, data }: { where: { id: string }; data: Partial<FakeUser> }) => {
      const found = users.find((u) => u.id === where.id);
      if (!found) throw new Error("user not found");
      Object.assign(found, data);
      return found;
    },
  };

  const passwordResetToken = {
    create: async ({ data }: { data: Omit<FakeToken, "id" | "usedAt" | "createdAt"> }) => {
      const row: FakeToken = {
        id: `token-${++seq}`,
        usedAt: null,
        createdAt: new Date(),
        ...data,
      };
      tokens.push(row);
      return row;
    },
    findUnique: async ({ where }: { where: { tokenHash: string } }) =>
      tokens.find((t) => t.tokenHash === where.tokenHash) ?? null,
    updateMany: async ({
      where,
      data,
    }: {
      where: { id: string; usedAt: null };
      data: Partial<FakeToken>;
    }) => {
      const row = tokens.find((t) => t.id === where.id && t.usedAt === where.usedAt);
      if (!row) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    },
    deleteMany: async ({ where }: { where: { userId: string; id?: { not: string } } }) => {
      const before = tokens.length;
      for (let i = tokens.length - 1; i >= 0; i--) {
        const t = tokens[i];
        const sameUser = t.userId === where.userId;
        const otherId = !where.id || t.id !== where.id.not;
        if (sameUser && otherId) tokens.splice(i, 1);
      }
      return { count: before - tokens.length };
    },
  };

  const tx = { user, passwordResetToken };
  const client = {
    ...tx,
    $transaction: async <T>(fn: (t: typeof tx) => Promise<T>): Promise<T> => fn(tx),
  };

  return { client, users, tokens };
}

function buildApp(fake: unknown): express.Express {
  const app = express();
  app.use(express.json());
  app.use("/api", createAuthRouter(fake as PrismaClient));
  return app;
}

type FetchCall = { url: string; init: RequestInit };

/** Stubs fetch and records what the provider would have received. */
function stubFetch(): jest.Mock {
  const mock = jest.fn(() =>
    Promise.resolve(new Response(JSON.stringify({ id: "msg_123" }), { status: 200 })),
  );
  (global as unknown as { fetch: unknown }).fetch = mock;
  return mock;
}

function sentBody(fetchMock: jest.Mock, index = 0): Record<string, unknown> {
  const args = fetchMock.mock.calls[index] as [string, RequestInit];
  return JSON.parse(String(args[1].body)) as Record<string, unknown>;
}

/** The token the customer would have clicked out of the email. */
function emailedToken(fetchMock: jest.Mock, index = 0): string {
  const text = String(sentBody(fetchMock, index).text);
  const match = /[?&]token=([A-Za-z0-9_-]+)/.exec(text);
  if (!match) throw new Error(`no token in email body:\n${text}`);
  return match[1];
}

const realFetch = global.fetch;
const realKey = process.env.RESEND_API_KEY;

beforeEach(() => {
  process.env.RESEND_API_KEY = "test-resend-key";
});

afterEach(() => {
  jest.restoreAllMocks();
  (global as unknown as { fetch: unknown }).fetch = realFetch;
  if (realKey === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = realKey;
});

describe("POST /api/auth/forgot-password", () => {
  it("answers the same 200 body for an unknown email and sends nothing", async () => {
    const fake = createFakePrisma([EXISTING]);
    const fetchMock = stubFetch();
    const app = buildApp(fake.client);

    const res = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: "stranger@example.com" })
      .expect(200);

    expect(res.body).toEqual(FORGOT_PASSWORD_RESPONSE);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fake.tokens).toHaveLength(0);
  });

  it("answers the identical body for an existing account", async () => {
    const fake = createFakePrisma([EXISTING]);
    const fetchMock = stubFetch();
    const app = buildApp(fake.client);

    const unknown = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: "stranger@example.com" })
      .expect(200);
    const known = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: EXISTING.email })
      .expect(200);

    expect(known.body).toEqual(unknown.body);
    expect(known.body).toEqual(FORGOT_PASSWORD_RESPONSE);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("emails a www reset link and stores only the SHA-256 hash, expiring in 30 minutes", async () => {
    const fake = createFakePrisma([EXISTING]);
    const fetchMock = stubFetch();
    const app = buildApp(fake.client);

    const before = Date.now();
    await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: EXISTING.email })
      .expect(200);

    const token = emailedToken(fetchMock);
    expect(token.length).toBeGreaterThanOrEqual(32);

    const body = sentBody(fetchMock);
    expect(body.to).toEqual([EXISTING.email]);
    expect(String(body.text)).toContain(`${PASSWORD_RESET_PAGE_URL}?token=${token}`);
    expect(String(body.html)).toContain("reset-password?token=");

    expect(fake.tokens).toHaveLength(1);
    const stored = fake.tokens[0];
    expect(stored.tokenHash).toBe(createHash("sha256").update(token, "utf8").digest("hex"));
    expect(stored.tokenHash).not.toBe(token);
    expect(JSON.stringify(stored)).not.toContain(token);

    const ttl = stored.expiresAt.getTime() - before;
    expect(ttl).toBeGreaterThan(PASSWORD_RESET_TTL_MS - 5_000);
    expect(ttl).toBeLessThanOrEqual(PASSWORD_RESET_TTL_MS + 5_000);
  });

  it("is a clear 503 when the server cannot send email, and mints no token", async () => {
    delete process.env.RESEND_API_KEY;
    const fake = createFakePrisma([EXISTING]);
    const fetchMock = stubFetch();
    const app = buildApp(fake.client);

    const res = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: EXISTING.email })
      .expect(503);

    expect(String(res.body.error)).toContain("RESEND_API_KEY");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fake.tokens).toHaveLength(0);
  });

  it("rate-limits one email address, however many requests arrive", async () => {
    const fake = createFakePrisma([EXISTING]);
    stubFetch();
    const app = buildApp(fake.client);

    for (let i = 0; i < FORGOT_PASSWORD_EMAIL_MAX; i++) {
      await request(app)
        .post("/api/auth/forgot-password")
        .send({ email: EXISTING.email })
        .expect(200);
    }
    await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: EXISTING.email })
      .expect(429);
  });

  it("rate-limits one client address across different addresses", async () => {
    const fake = createFakePrisma([EXISTING]);
    stubFetch();
    const app = buildApp(fake.client);

    for (let i = 0; i < FORGOT_PASSWORD_IP_MAX; i++) {
      await request(app)
        .post("/api/auth/forgot-password")
        .send({ email: `someone-${i}@example.com` })
        .expect(200);
    }
    await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: "someone-more@example.com" })
      .expect(429);
  });
});

describe("POST /api/auth/reset-password", () => {
  async function requestReset(app: express.Express, fetchMock: jest.Mock): Promise<string> {
    await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: EXISTING.email })
      .expect(200);
    return emailedToken(fetchMock, fetchMock.mock.calls.length - 1);
  }

  it("sets a new password with a good token", async () => {
    const fake = createFakePrisma([EXISTING]);
    const fetchMock = stubFetch();
    const app = buildApp(fake.client);
    const token = await requestReset(app, fetchMock);

    const res = await request(app)
      .post("/api/auth/reset-password")
      .send({ token, password: "a-new-password" })
      .expect(200);

    expect(res.body.ok).toBe(true);
    const stored = fake.users.find((u) => u.id === EXISTING.id);
    expect(stored?.passwordHash).not.toBe("old-hash");
    expect(await bcrypt.compare("a-new-password", String(stored?.passwordHash))).toBe(true);
    expect(fake.tokens[0].usedAt).toBeInstanceOf(Date);
  });

  it("refuses the same token a second time", async () => {
    const fake = createFakePrisma([EXISTING]);
    const fetchMock = stubFetch();
    const app = buildApp(fake.client);
    const token = await requestReset(app, fetchMock);

    await request(app)
      .post("/api/auth/reset-password")
      .send({ token, password: "first-new-password" })
      .expect(200);

    const res = await request(app)
      .post("/api/auth/reset-password")
      .send({ token, password: "second-new-password" })
      .expect(400);

    expect(String(res.body.error)).toMatch(/expired|used/i);
    const stored = fake.users.find((u) => u.id === EXISTING.id);
    expect(await bcrypt.compare("first-new-password", String(stored?.passwordHash))).toBe(true);
  });

  it("refuses a token past its 30 minutes and leaves the password alone", async () => {
    const fake = createFakePrisma([EXISTING]);
    const fetchMock = stubFetch();
    const app = buildApp(fake.client);
    const token = await requestReset(app, fetchMock);

    fake.tokens[0].expiresAt = new Date(Date.now() - 1_000);

    await request(app)
      .post("/api/auth/reset-password")
      .send({ token, password: "too-late-password" })
      .expect(400);

    const stored = fake.users.find((u) => u.id === EXISTING.id);
    expect(stored?.passwordHash).toBe("old-hash");
  });

  it("refuses a made-up token", async () => {
    const fake = createFakePrisma([EXISTING]);
    stubFetch();
    const app = buildApp(fake.client);

    await request(app)
      .post("/api/auth/reset-password")
      .send({ token: "not-a-real-token", password: "whatever-123" })
      .expect(400);

    const stored = fake.users.find((u) => u.id === EXISTING.id);
    expect(stored?.passwordHash).toBe("old-hash");
  });

  it("holds the new password to the same rule as signup", async () => {
    const fake = createFakePrisma([EXISTING]);
    const fetchMock = stubFetch();
    const app = buildApp(fake.client);
    const token = await requestReset(app, fetchMock);

    const res = await request(app)
      .post("/api/auth/reset-password")
      .send({ token, password: "short" })
      .expect(400);

    expect(res.body.error).toBe("Validation failed");
    expect(JSON.stringify(res.body)).toContain("at least 8 characters");
    expect(fake.tokens[0].usedAt).toBeNull();
  });

  it("invalidates the account's other outstanding links", async () => {
    const fake = createFakePrisma([EXISTING]);
    const fetchMock = stubFetch();
    const app = buildApp(fake.client);

    const older = await requestReset(app, fetchMock);
    const newer = await requestReset(app, fetchMock);
    expect(fake.tokens).toHaveLength(2);

    await request(app)
      .post("/api/auth/reset-password")
      .send({ token: newer, password: "chosen-once-more" })
      .expect(200);

    expect(fake.tokens).toHaveLength(1);
    expect(fake.tokens[0].tokenHash).toBe(hashResetToken(newer));

    await request(app)
      .post("/api/auth/reset-password")
      .send({ token: older, password: "an-older-attempt" })
      .expect(400);
  });
});
