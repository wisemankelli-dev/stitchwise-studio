import { Router, type Request, type Response } from "express";
import {
  CreateProjectSchema,
  UpdateProjectSchema,
} from "../../domain/workshop";
import type { WorkshopRepo } from "../db/workshopRepo";
import { authenticate } from "../middleware/auth";

/** The caller's user id from the verified token, or null when it carries none. */
function callerId(req: Request): string | null {
  const claims = (req as any).user as { userId?: string } | undefined;
  return claims?.userId ?? null;
}

/**
 * Creates a router for solo designer project and user endpoints.
 *
 * @param repo - The WorkshopRepo implementation to use.
 */
export function createWorkshopRouter(repo: WorkshopRepo): Router {
  const router = Router();

  // ─── User Profile ────────────────────────────────────────────────────────

  /**
   * GET /api/me - Get the caller's own profile (including tier).
   *
   * The caller is resolved from the bearer token: by user id first, then by
   * email (a token can outlive a re-created row). No token, an invalid token
   * or a token that matches no user is a 401 — never a demo fallback, which
   * made every signed-in customer look like a free Hobbyist.
   */
  router.get("/me", authenticate, async (req: Request, res: Response) => {
    try {
      const claims = (req as any).user as { userId?: string; email?: string } | undefined;

      let user = claims?.userId ? await repo.getUser(claims.userId) : null;
      if (!user && claims?.email) {
        user = await repo.getUserByEmail(claims.email);
      }

      if (!user) {
        res.status(401).json({ error: "Unknown user for this token" });
        return;
      }

      res.json({
        id: user.id,
        email: user.email,
        name: user.name,
        tier: user.tier,
        createdAt: user.createdAt,
      });
    } catch (err) {
      console.error({ event: "get_user_error", error: String(err) });
      res.status(500).json({ error: "Internal server error" });
    }
  });

  /**
   * GET /api/me/tier - Get just the caller's own tier.
   *
   * Same resolution as GET /api/me: the caller comes from the bearer token, by
   * user id first then by email. No token, an invalid token or a token that
   * matches no user is a 401 — the demo fallback reported Hobbyist to paying
   * customers, and getSubscriptionTier() on the client reads this route.
   */
  router.get("/me/tier", authenticate, async (req: Request, res: Response) => {
    try {
      const claims = (req as any).user as { userId?: string; email?: string } | undefined;

      let user = claims?.userId ? await repo.getUser(claims.userId) : null;
      if (!user && claims?.email) {
        user = await repo.getUserByEmail(claims.email);
      }

      if (!user) {
        res.status(401).json({ error: "Unknown user for this token" });
        return;
      }

      res.json({ tier: user.tier });
    } catch (err) {
      console.error({ event: "get_tier_error", error: String(err) });
      res.status(500).json({ error: "Internal server error" });
    }
  });

  // ─── Projects CRUD ──────────────────────────────────────────────────────

  /**
   * GET /api/projects - List projects for the current user.
   *
   * The list is the caller's own rows and nothing else. There is no demo
   * fallback: a token without a user id is a 401, never a view of somebody
   * else's patterns.
   */
  router.get("/projects", authenticate, async (req: Request, res: Response) => {
    try {
      const userId = callerId(req);
      if (!userId) {
        res.status(401).json({ error: "Unknown user for this token" });
        return;
      }
      const projects = await repo.listProjectsByUser(userId);
      res.json(projects);
    } catch (err) {
      console.error({ event: "list_projects_error", error: String(err) });
      res.status(500).json({ error: "Internal server error" });
    }
  });

  /**
   * POST /api/projects - Create a new project.
   */
  router.post("/projects", authenticate, async (req: Request, res: Response) => {
    try {
      const parsed = CreateProjectSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Validation failed", details: parsed.error.issues });
        return;
      }

      const userId = callerId(req);
      if (!userId) {
        res.status(401).json({ error: "Unknown user for this token" });
        return;
      }

      const project = await repo.createProject({
        name: parsed.data.name,
        data: parsed.data.data ?? "{}",
        userId,
      });
      res.status(201).json(project);
    } catch (err) {
      console.error({ event: "create_project_error", error: String(err) });
      res.status(500).json({ error: "Internal server error" });
    }
  });

  /**
   * GET /api/projects/:id - Get a single project by ID.
   * Supports ?since=ISO_TIMESTAMP for polling — returns 304 if not modified.
   *
   * A pattern belongs to the account that made it. Somebody else's id is a
   * 404, exactly like an id that does not exist — never a 403, which would
   * confirm the id is real.
   */
  router.get("/projects/:id", authenticate, async (req: Request, res: Response) => {
    try {
      const userId = callerId(req);
      if (!userId) {
        res.status(401).json({ error: "Unknown user for this token" });
        return;
      }

      const project = await repo.getProject(req.params.id);
      if (!project || project.userId !== userId) {
        res.status(404).json({ error: "Project not found" });
        return;
      }

      // Polling support: if `since` param is provided and project hasn't changed, return 304
      const since = req.query.since as string | undefined;
      if (since) {
        const sinceDate = new Date(since);
        if (!isNaN(sinceDate.getTime()) && project.updatedAt <= sinceDate) {
          res.status(304).send();
          return;
        }
      }

      res.json(project);
    } catch (err) {
      console.error({ event: "get_project_error", error: String(err) });
      res.status(500).json({ error: "Internal server error" });
    }
  });

  /**
   * PUT /api/projects/:id - Update a project (name and/or data).
   *
   * Authenticated, and only the owner may write. Somebody else's id is a 404.
   */
  router.put("/projects/:id", authenticate, async (req: Request, res: Response) => {
    try {
      const userId = callerId(req);
      if (!userId) {
        res.status(401).json({ error: "Unknown user for this token" });
        return;
      }

      const existing = await repo.getProject(req.params.id);
      if (!existing || existing.userId !== userId) {
        res.status(404).json({ error: "Project not found" });
        return;
      }

      const parsed = UpdateProjectSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Validation failed", details: parsed.error.issues });
        return;
      }
      const project = await repo.updateProject(req.params.id, parsed.data);
      res.json(project);
    } catch (err) {
      console.error({ event: "update_project_error", error: String(err) });
      res.status(500).json({ error: "Internal server error" });
    }
  });

  /**
   * DELETE /api/projects/:id - Delete a project.
   *
   * Authenticated, and only the owner may delete. Somebody else's id is a 404.
   */
  router.delete("/projects/:id", authenticate, async (req: Request, res: Response) => {
    try {
      const userId = callerId(req);
      if (!userId) {
        res.status(401).json({ error: "Unknown user for this token" });
        return;
      }

      const existing = await repo.getProject(req.params.id);
      if (!existing || existing.userId !== userId) {
        res.status(404).json({ error: "Project not found" });
        return;
      }

      await repo.deleteProject(req.params.id);
      res.status(204).send();
    } catch (err) {
      console.error({ event: "delete_project_error", error: String(err) });
      res.status(500).json({ error: "Internal server error" });
    }
  });

  // ─── Sample Designs & Cloning ─────────────────────────────────────────────

  /**
   * GET /api/designs/samples - Fetch curated sample designs for the Featured Gallery.
   * No authentication required — anyone can browse sample designs.
   */
  router.get("/designs/samples", async (_req: Request, res: Response) => {
    try {
      const samples = await repo.listSampleProjects();
      res.json(samples);
    } catch (err) {
      console.error({ event: "list_samples_error", error: String(err) });
      res.status(500).json({ error: "Internal server error" });
    }
  });

  /**
   * POST /api/designs/:id/clone - Clone a sample design into the user's own projects.
   * Only Pro/Studio users can clone. Hobbyists receive a 403 suggesting an upgrade.
   */
  router.post("/designs/:id/clone", authenticate, async (req: Request, res: Response) => {
    try {
      const user = (req as any).user;
      const tier = user?.tier;

      // Enforce tier check: only PRO and STUDIO can clone
      if (tier !== "PRO" && tier !== "STUDIO") {
        res.status(403).json({
          error: "Upgrade required",
          message: "Cloning sample designs is available for Pro and Studio plans. Please upgrade to clone this design.",
        });
        return;
      }

      const newName = req.body?.name;
      const project = await repo.cloneProject(req.params.id, user.userId, newName);
      res.status(201).json(project);
    } catch (err: any) {
      if (err.message === "Project not found" || err.message === "Only sample designs can be cloned") {
        res.status(404).json({ error: err.message });
        return;
      }
      console.error({ event: "clone_project_error", error: String(err) });
      res.status(500).json({ error: "Internal server error" });
    }
  });

  return router;
}