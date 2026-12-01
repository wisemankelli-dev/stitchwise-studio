/**
 * AI Collage Generation API Routes.
 *
 * Endpoints:
 *   POST /api/ai/collage/text-to-collage  — Generate a collage layout from a text prompt
 *   POST /api/ai/collage/image-to-collage — Convert an uploaded image to collage layers
 */
import { Router, type Request, type Response } from "express";
import multer from "multer";
import { TextToCollageSchema, ImageToCollageSchema, type PatternRegion } from "../../domain/ai/collageAI";
import { generateCollageImage, imageUrlToCollageLayers, imageBufferToCollageLayers, generateCollageLayoutFromPrompt, attachMockPiecesToCollage } from "../services/openaiCollageService";
import { generateCollagePatternPdf } from "../services/collagePdfExporter";
import { closestFabricColorFromHex } from "../../domain/collage/fabricColors";
import { authenticate } from "../middleware/auth";
import { checkAILimit, chargeAIUnit, refundAIUnit, isPremiumTier, type AIChargeReceipt } from "../middleware/aiRateLimit";
import { createAIJob } from "../services/aiJobStore";

/**
 * Build printable pattern regions from a traced collage's cut pieces.
 *
 * Traced pieces carry normalized bounding boxes (0-1 of the art image) and a
 * dominant colour; the pattern sheet wants numbered boxes in canvas pixels.
 * Pixel-space boxes (any coordinate above 1) are passed through unchanged so a
 * colour-segmented collage works the same way.
 */
export function regionsFromPieces(
  pieces: unknown,
  canvasWidth: number,
  canvasHeight: number,
): PatternRegion[] {
  if (!Array.isArray(pieces)) return [];
  const regions: PatternRegion[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i] as { bounds?: Record<string, unknown>; color?: unknown } | null;
    const bounds = piece?.bounds;
    if (!bounds) continue;
    const x = Number(bounds.x);
    const y = Number(bounds.y);
    const width = Number(bounds.width);
    const height = Number(bounds.height);
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) continue;
    const normalized = x <= 1 && y <= 1 && width <= 1 && height <= 1;
    const hex = typeof piece?.color === "string" && /^#[0-9a-f]{6}$/i.test(piece.color)
      ? piece.color
      : "#f8f8f8";
    regions.push({
      number: regions.length + 1,
      suggestedColor: closestFabricColorFromHex(hex).name,
      suggestedHex: hex,
      x: normalized ? x * canvasWidth : x,
      y: normalized ? y * canvasHeight : y,
      width: normalized ? width * canvasWidth : width,
      height: normalized ? height * canvasHeight : height,
    });
  }
  return regions;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB max
  fileFilter: (_req, file, cb) => {
    const allowed = ["image/png", "image/jpeg", "image/webp", "image/gif"];
    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error("Unsupported file type. Allowed: PNG, JPEG, WebP, GIF"));
    }
  },
});

/**
 * Creates a router for AI Collage generation endpoints.
 */
export function createAICollageRouter(): Router {
  const router = Router();

  // NOTE: GET /api/ai/usage used to live here; it now lives in
  // routes/aiUsage.ts (createAIUsageRouter) so the allowance snapshot is owned
  // by one small read-only router instead of the collage routes. Same path,
  // same handler behaviour, plus remainingToday/remainingMonth.

  /**
   * POST /api/ai/collage/text-to-collage
   *
   * Generate a collage layout from a text description.
   * Uses OpenAI AI to generate an image, then converts it to fabric layers.
   * Falls back to smart mock generation when no API key is configured.
   *
   * Request body: { prompt: string, gridSize?: 16|24|32|48|64, negativePrompt?: string }
   * Response: { success: true, data: CollageGenerationResult }
   */
  router.post(
    "/ai/collage/text-to-collage",
    authenticate,
    checkAILimit,
    async (req: Request, res: Response) => {
      // The unit for this request (set just before the job starts); refunded in
      // the catch below if the request dies before the job owns it.
      let charge: AIChargeReceipt | undefined;
      try {
        const parsed = TextToCollageSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            error: "Validation failed",
            details: parsed.error.issues,
          });
          return;
        }
        const { prompt, gridSize, blockSize, negativePrompt, premiumModel } = parsed.data;
        const premium = premiumModel === true && isPremiumTier((req as any).user?.tier);
        // Grid matches the quilt block size — minimum 12×12
        const resolvedGridSize = Math.max(12, blockSize || 12);
        // Slow AI path: run the whole pipeline (OpenAI artwork generation →
        // organic quilt conversion, deterministic fallback included) in the
        // background. Respond 202 + jobId so the request never exceeds the
        // platform gateway's ~30s upstream timeout.
        // The allowance unit is spent HERE, after validation and immediately
        // before the job — a 400 body costs nothing, and a job that fails gives
        // the unit back (aiJobStore's catch).
        charge = chargeAIUnit((req as any).user?.userId);
        const jobId = createAIJob(async () => {
          const t0 = Date.now();
          console.info(JSON.stringify({ event: "collage_job_start", prompt, t: new Date().toISOString() }));
          let generation;
          try {
            generation = await Promise.race([
              generateCollageImage(prompt, negativePrompt, premium),
              // Backstop only: the Gemini call itself is bounded (90s AbortSignal
              // per attempt, fail-fast on 4xx), and the premium pro model +
              // segmentation of rich art legitimately takes 2–4 minutes. 300s
              // gives the real pipeline room; mock fallback is a last resort.
              new Promise< never>((_, reject) =>
                setTimeout(() => reject(new Error("AI generation timed out")), 300_000),
              ),
            ]);
          } catch (err) {
            console.warn({ event: "collage_ai_fallback", error: String(err), elapsedMs: Date.now() - t0 });
            const collage = generateCollageLayoutFromPrompt(prompt, gridSize);
            // Mock fallback still produces scrapbook pieces (rendered mock art cutouts),
            // but it is flagged so the UI can be honest that this is a placeholder,
            // not the real artwork.
            const withPieces = await attachMockPiecesToCollage(collage);
            return { success: true, data: { ...withPieces, isFallback: true, prompt } };
          }
          if (generation?.url) {
            // Real AI generation — convert image to collage layers
            console.info(JSON.stringify({ event: "collage_image_ok", elapsedMs: Date.now() - t0 }));
            const collage = await imageUrlToCollageLayers(generation.url, resolvedGridSize);
            console.info(JSON.stringify({ event: "collage_job_done", elapsedMs: Date.now() - t0, pieces: Array.isArray(collage.pieces) ? collage.pieces.length : undefined }));
            return {
              success: true,
              data: {
                ...collage,
                previewUrl: generation.url,
                prompt,
                blockSize,
                artworkUrl: generation.url,
              },
            };
          }
          throw new Error("AI image generation returned no image");
        }, charge);
        charge = undefined; // the running job owns the unit from here on
        res.status(202).json({ jobId });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (charge) refundAIUnit(charge.userId, charge.date, charge.jobId);
        console.error({ event: "text_to_collage_error", error: message });
        res.status(500).json({ success: false, error: message });
      }
    },
  );

  /**
   * POST /api/ai/collage/image-to-collage
   *
   * Convert an uploaded image (PNG, JPEG, WebP, GIF) to collage fabric layers.
   * Multipart form: file (image) + gridSize (optional)
   *
   * Response: { success: true, data: CollageGenerationResult }
   */
  router.post(
    "/ai/collage/image-to-collage",
    authenticate,
    checkAILimit,
    upload.single("file"),
    async (req: Request, res: Response) => {
      // Charged after validation, refunded if the conversion throws — an
      // empty/invalid upload no longer costs a unit.
      let charge: AIChargeReceipt | undefined;
      try {
        // Coerce string gridSize to number (form data sends strings)
        const body = {
          ...req.body,
          gridSize: req.body.gridSize ? Number(req.body.gridSize) : undefined,
        };
        const parsed = ImageToCollageSchema.safeParse(body);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            error: "Validation failed",
            details: parsed.error.issues,
          });
          return;
        }
        if (!req.file) {
          res.status(400).json({
            success: false,
            error: "No image file provided. Upload a file with field name 'file'",
          });
          return;
        }
        const { gridSize } = parsed.data;
        charge = chargeAIUnit((req as any).user?.userId);
        // Convert the uploaded image buffer to collage layers
        const collage = await imageBufferToCollageLayers(req.file.buffer, gridSize);
        res.json({
          success: true,
          data: collage,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (charge) refundAIUnit(charge.userId, charge.date, charge.jobId);
        console.error({ event: "image_to_collage_error", error: message });
        res.status(500).json({ success: false, error: message });
      }
    },
  );

  // POST /api/ai/collage/export-pdf — Export collage pattern as printable PDF
  router.post("/collage/export-pdf", async (req: Request, res: Response) => {
    try {
      const { name, blockSize, regions, pieces, canvasWidth, canvasHeight } = req.body;

      const canvasW = canvasWidth || 400;
      const canvasH = canvasHeight || 400;

      // A traced collage carries its cut pieces and an empty `regions` array —
      // tracing follows ink boundaries, so there is no colour region list. The
      // pattern sheet needs numbered areas, so derive them from the piece
      // bounding boxes instead of refusing the export.
      const patternRegions: PatternRegion[] =
        Array.isArray(regions) && regions.length > 0
          ? regions
          : regionsFromPieces(pieces, canvasW, canvasH);

      if (patternRegions.length === 0) {
        res.status(400).json({ success: false, error: "No pattern regions provided" });
        return;
      }

      const pdfBuffer = await generateCollagePatternPdf({
        name: name || "Collage Pattern",
        blockSize: blockSize || 12,
        regions: patternRegions,
        canvasWidth: canvasW,
        canvasHeight: canvasH,
      });

      const safeName = (name || "collage_pattern").replace(/[^a-zA-Z0-9_-]/g, "_");
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${safeName}.pdf"`);
      res.setHeader("Content-Length", pdfBuffer.length);
      res.send(pdfBuffer);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error({ event: "collage_pdf_export_error", error: message });
      res.status(500).json({ success: false, error: message });
    }
  });

  return router;
}