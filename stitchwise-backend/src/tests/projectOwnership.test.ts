/**
 * A pattern belongs to the account that made it.
 *
 * Covers the two holes closed in this change:
 *   1. PUT and DELETE /api/projects/:id had no `authenticate` — anyone with an
 *      id could overwrite or delete somebody's pattern.
 *   2. GET/PUT/DELETE /api/projects/:id never compared project.userId with the
 *      caller — any signed-in user could read, edit or delete another user's
 *      pattern by id.
 *
 * Both answer 404, never 403: a 403 would confirm the id exists.
 *
 * The last block is the owner's own acceptance check at the API level — a
 * pattern saved from one device (token A) is there on a second device signed
 * into the same account (token B), and invisible to a different account.
 */

import request from "supertest";
import { createApp } from "../app";

describe("Patterns belong to the account", () => {
  let app: Awaited<ReturnType<typeof createApp>>;

  let tokenA: string;
  let tokenB: string; // same account as A, a second "device"
  let tokenOther: string; // a different account
  let projectId: string;

  beforeAll(async () => {
    app = await createApp();

    const stamp = Date.now();
    const signup = await request(app)
      .post("/api/auth/signup")
      .send({ email: `owner-${stamp}@stitwise.dev`, password: "password123", name: "Owner A" });
    tokenA = signup.body.token;

    // A second device: signing in again issues a fresh token for the same user.
    const login = await request(app)
      .post("/api/auth/login")
      .send({ email: `owner-${stamp}@stitwise.dev`, password: "password123" });
    tokenB = login.body.token;

    const other = await request(app)
      .post("/api/auth/signup")
      .send({ email: `other-${stamp}@stitwise.dev`, password: "password123", name: "Other B" });
    tokenOther = other.body.token;
  });

  it("creates a project for the caller", async () => {
    const res = await request(app)
      .post("/api/projects")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ name: "Snowflake bag charm", data: JSON.stringify({ note: "made on the phone" }) })
      .expect(201);

    expect(res.body.id).toBeTruthy();
    expect(res.body.name).toBe("Snowflake bag charm");
    projectId = res.body.id;
  });

  it("shows the pattern to the same account from a second device", async () => {
    const res = await request(app)
      .get("/api/projects")
      .set("Authorization", `Bearer ${tokenB}`)
      .expect(200);

    expect(res.body.map((p: { id: string }) => p.id)).toContain(projectId);
  });

  it("does not include it in another account's list", async () => {
    const res = await request(app)
      .get("/api/projects")
      .set("Authorization", `Bearer ${tokenOther}`)
      .expect(200);

    expect(res.body.map((p: { id: string }) => p.id)).not.toContain(projectId);
  });

  it("answers 404 when another account reads it by id", async () => {
    await request(app)
      .get(`/api/projects/${projectId}`)
      .set("Authorization", `Bearer ${tokenOther}`)
      .expect(404);
  });

  it("answers 404 when another account overwrites it by id", async () => {
    await request(app)
      .put(`/api/projects/${projectId}`)
      .set("Authorization", `Bearer ${tokenOther}`)
      .send({ name: "hijacked" })
      .expect(404);

    // …and the owner's copy is untouched.
    const mine = await request(app)
      .get(`/api/projects/${projectId}`)
      .set("Authorization", `Bearer ${tokenA}`)
      .expect(200);
    expect(mine.body.name).toBe("Snowflake bag charm");
  });

  it("answers 404 when another account deletes it by id", async () => {
    await request(app)
      .delete(`/api/projects/${projectId}`)
      .set("Authorization", `Bearer ${tokenOther}`)
      .expect(404);

    await request(app)
      .get(`/api/projects/${projectId}`)
      .set("Authorization", `Bearer ${tokenA}`)
      .expect(200);
  });

  it("answers 401 for PUT and DELETE with no token", async () => {
    await request(app).put(`/api/projects/${projectId}`).send({ name: "no token" }).expect(401);
    await request(app).delete(`/api/projects/${projectId}`).expect(401);

    // Still there.
    await request(app)
      .get(`/api/projects/${projectId}`)
      .set("Authorization", `Bearer ${tokenA}`)
      .expect(200);
  });

  it("answers 401 for the project list with no token", async () => {
    await request(app).get("/api/projects").expect(401);
  });

  it("lets the owner update and delete their own pattern", async () => {
    const updated = await request(app)
      .put(`/api/projects/${projectId}`)
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ name: "Snowflake bag charm (edited)" })
      .expect(200);
    expect(updated.body.name).toBe("Snowflake bag charm (edited)");

    await request(app)
      .delete(`/api/projects/${projectId}`)
      .set("Authorization", `Bearer ${tokenB}`)
      .expect(204);

    await request(app)
      .get(`/api/projects/${projectId}`)
      .set("Authorization", `Bearer ${tokenA}`)
      .expect(404);
  });

  it("keeps a Designer pattern on the account, across devices", async () => {
    // The Designer saves through POST /api/patterns (EmbroideryPattern).
    const grid = [
      [
        { color: "#ffffff", dmcCode: "DMC B5200" },
        { color: "#1e3a8a", dmcCode: "DMC 336" },
      ],
      [
        { color: "#1e3a8a", dmcCode: "DMC 336" },
        { color: "#ffffff", dmcCode: "DMC B5200" },
      ],
    ];
    const saved = await request(app)
      .post("/api/patterns")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        name: "Phone snowflake",
        grid,
        palette: [{ code: "DMC 336", name: "Navy", hex: "#1e3a8a", count: 2 }],
        gridSize: 2,
        stitchCount: 2,
      })
      .expect(201);

    const onComputer = await request(app)
      .get("/api/patterns")
      .set("Authorization", `Bearer ${tokenB}`)
      .expect(200);
    expect(onComputer.body.patterns.map((p: { id: string }) => p.id)).toContain(saved.body.id);

    const onSomeoneElse = await request(app)
      .get("/api/patterns")
      .set("Authorization", `Bearer ${tokenOther}`)
      .expect(200);
    expect(onSomeoneElse.body.patterns.map((p: { id: string }) => p.id)).not.toContain(
      saved.body.id,
    );
  });
});
