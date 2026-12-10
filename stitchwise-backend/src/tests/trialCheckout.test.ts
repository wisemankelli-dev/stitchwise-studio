/**
 * A trial checkout must upgrade the account exactly like a paid one.
 *
 * Owner 12-08: both paid plans start with a 7-day free trial. Stripe reports a
 * trial checkout as `payment_status: "no_payment_required"` — not `"paid"` —
 * because no money has moved yet. If anything in the webhook ever gates the
 * upgrade on payment status, a trial customer would pay nothing on day 1
 * (correct) and get no plan at all (wrong).
 *
 * The other half of the same promise: a trial cancelled on day 3 must put the
 * account back on HOBBYIST. Otherwise cancelling a trial is a free permanent
 * upgrade, and the "cancel before day 8 and you are never charged" offer turns
 * into "cancel on day 3 and keep Pro forever".
 *
 * These tests drive the real route with a real Stripe signature over the real
 * payload (`generateTestHeaderString`), so the signature check, the event
 * parser, `extractCheckoutData` and the tier grant all run as they do live.
 * Only the network is absent: no Stripe API call is made, which is also why
 * they work with the placeholder secret key on this box.
 */
import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { createApp } from "../app";
import { stripe } from "../infrastructure/services/stripeClient";
import { resetPendingSubscriptionTableCache } from "../domain/pendingSubscription";

const WEBHOOK_SECRET = "whsec_trial_checkout_test";

type Session = {
  eventId: string;
  email: string;
  customerId: string;
  subscriptionId: string;
};

describe("Stripe webhook — a trial checkout is a real upgrade", () => {
  let app: Awaited<ReturnType<typeof createApp>>;
  let prisma: PrismaClient;
  let seq = 0;

  beforeAll(async () => {
    // The route reads the signing secret from the environment on every delivery.
    process.env.WEBHOOK_SECRET = WEBHOOK_SECRET;
    app = await createApp();
    prisma = new PrismaClient();
    resetPendingSubscriptionTableCache();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  function ids(label: string): Session & { email: string } {
    seq += 1;
    const stamp = `${Date.now()}-${seq}`;
    return {
      eventId: `evt_trial_${label}_${stamp}`,
      email: `trial-${label}-${stamp}@stitchwise.dev`,
      customerId: `cus_trial_${label}_${stamp}`,
      subscriptionId: `sub_trial_${label}_${stamp}`,
    };
  }

  async function signup(email: string): Promise<string> {
    const res = await request(app)
      .post("/api/auth/signup")
      .send({ email, password: "password123", name: "Trial Buyer" })
      .expect(201);
    expect(res.body.user.tier).toBe("HOBBYIST");
    return res.body.token as string;
  }

  /** Returns the supertest request so a caller can chain `.expect(status)`. */
  function deliver(event: unknown) {
    const payload = JSON.stringify(event);
    const signature = stripe.webhooks.generateTestHeaderString({
      payload,
      secret: WEBHOOK_SECRET,
    });
    return request(app)
      .post("/api/payments/webhook")
      .set("stripe-signature", signature)
      .set("Content-Type", "application/json")
      .send(payload);
  }

  /** What Stripe sends when checkout finishes — paid or on a trial. */
  function checkoutCompleted(
    s: Session,
    paymentStatus: "paid" | "no_payment_required",
  ) {
    return {
      id: s.eventId,
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          id: `cs_${s.eventId}`,
          object: "checkout.session",
          mode: "subscription",
          status: "complete",
          payment_status: paymentStatus,
          customer: s.customerId,
          customer_email: s.email,
          subscription: s.subscriptionId,
          metadata: { tier: "PRO" },
        },
      },
    };
  }

  /** What Stripe sends when a subscription ends — including a trial cancelled. */
  function subscriptionDeleted(s: Session) {
    return {
      id: `${s.eventId}_deleted`,
      object: "event",
      type: "customer.subscription.deleted",
      data: {
        object: {
          id: s.subscriptionId,
          object: "subscription",
          customer: s.customerId,
          status: "canceled",
        },
      },
    };
  }

  async function account(email: string) {
    const user = await prisma.user.findUnique({ where: { email } });
    expect(user).not.toBeNull();
    return user!;
  }

  it("grants PRO on a trial checkout (payment_status no_payment_required)", async () => {
    const s = ids("trial-grant");
    await signup(s.email);

    const res = await deliver(checkoutCompleted(s, "no_payment_required")).expect(200);
    expect(res.body).toEqual({ received: true });

    const user = await account(s.email);
    expect(user.tier).toBe("PRO");
    expect(user.stripeCustomerId).toBe(s.customerId);
    expect(user.stripeSubscriptionId).toBe(s.subscriptionId);
  });

  it("grants PRO on a paid checkout too — the trial is not a special case", async () => {
    const s = ids("paid-grant");
    await signup(s.email);

    await deliver(checkoutCompleted(s, "paid")).expect(200);

    const user = await account(s.email);
    expect(user.tier).toBe("PRO");
    expect(user.stripeSubscriptionId).toBe(s.subscriptionId);
  });

  it("returns the account to HOBBYIST when the trial is cancelled", async () => {
    const s = ids("trial-cancel");
    await signup(s.email);

    await deliver(checkoutCompleted(s, "no_payment_required")).expect(200);
    expect((await account(s.email)).tier).toBe("PRO");

    // Cancelled on day 3: never charged, so the plan must end with the trial.
    await deliver(subscriptionDeleted(s)).expect(200);

    const user = await account(s.email);
    expect(user.tier).toBe("HOBBYIST");
    expect(user.stripeSubscriptionId).toBeNull();
    // The customer id is kept: it is the account's billing identity.
    expect(user.stripeCustomerId).toBe(s.customerId);
  });

  it("does not restore PRO when the checkout event is replayed after the cancellation", async () => {
    const s = ids("trial-replay");
    await signup(s.email);

    const checkout = checkoutCompleted(s, "no_payment_required");
    await deliver(checkout).expect(200);
    await deliver(subscriptionDeleted(s)).expect(200);
    expect((await account(s.email)).tier).toBe("HOBBYIST");

    // Stripe retries are common; a retried checkout must not re-upgrade.
    const replay = await deliver(checkout).expect(200);
    expect(replay.body).toMatchObject({ received: true, duplicate: true });
    expect((await account(s.email)).tier).toBe("HOBBYIST");
  });

  it("does not apply a trial cancelled before the buyer created an account", async () => {
    const s = ids("trial-cancel-before-signup");

    // Checkout with an email that has no account yet — held, not applied.
    const held = await deliver(checkoutCompleted(s, "no_payment_required")).expect(200);
    expect(held.body).toEqual({ received: true, pending: true });

    // The trial is cancelled before they ever sign up.
    await deliver(subscriptionDeleted(s)).expect(200);

    // Signing up afterwards must not hand out the cancelled trial's PRO.
    const res = await request(app)
      .post("/api/auth/signup")
      .send({ email: s.email, password: "password123", name: "Late Buyer" })
      .expect(201);

    expect(res.body.user.tier).toBe("HOBBYIST");
    const user = await account(s.email);
    expect(user.tier).toBe("HOBBYIST");
    expect(user.stripeSubscriptionId).toBeNull();
  });
});
