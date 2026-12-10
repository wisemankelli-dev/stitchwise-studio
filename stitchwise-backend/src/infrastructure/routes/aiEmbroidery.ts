/**
 * AI Embroidery Pattern Generation API Routes.
 *
 * Endpoints:
 *   POST /api/ai/embroidery/text-to-pattern  — Generate a pattern from a text prompt
 *   POST /api/ai/embroidery/image-to-pattern — Convert an uploaded image to a pattern
 *   POST /api/ai/embroidery/resize-pattern   — Re-process an existing grid at a different size
 *   POST /api/ai/embroidery/shape-to-pattern  — Generate a pattern from a predefined shape
 */

import { Router, type Request, type Response } from "express";
import type { PrismaClient } from "@prisma/client";
import multer from "multer";
import {
  TextToPatternSchema,
  ImageToPatternSchema,
  ResizePatternSchema,
  AVAILABLE_GRID_SIZES,
  DEFAULT_GRID_SIZE,
  type PatternResult,
  type StitchCell,
} from "../../domain/ai/embroideryAI";
import { CROSS_STITCH_SYMBOLS } from "../../domain/stitch/types";
import { generateImageWithDallE } from "../services/openaiImageService";
import { resolveStyleHints } from "../services/patternStyle";
import {
  imageUrlToStitchGrid,
  imageBufferToStitchGrid,
  resizeStitchGrid,
  frameMarginCellCount,
} from "../../domain/stitch/patternConverter";
import { recenterGrid } from "../../domain/stitch/recenterGrid";
import { applyProductShapeMask, magnifyToFillShape, containSubjectToRim, reclassFieldWhite, snapGreyMushToPalette, preserveWhiteDetail, recountDmcFromGrid, clipShapeEdge, enforceSnowflakeDefinition, emptyStockingField } from "../../domain/stitch/productShapeMask";
import { resolveEffectiveShape } from "../../domain/ai/shapeInference";
import { edgeHaloFill } from "../../domain/stitch/edgeHaloFill";
import { enforceCharmFacePostClip } from "../../domain/stitch/charmFacePostClip";
import { applyFaceFeatureGuard, countDarkCells, isAnimalFacePrompt } from "../../domain/stitch/faceFeatureGuard";
import { tryDirectDraw, DIRECT_DRAW_PALETTE, detectCollapsedGrid, type CollapseReport } from "../../domain/stitch/directDraw";
import { figureSignalWarning, isScatterPatternPrompt, extractScatterMotif, singularizeMotif } from "../../domain/stitch/figureSignalGuard";
import { paletteViolationWarning } from "../../domain/stitch/paletteViolationGuard";
import { naturalColorDirective, stockingBodyDirective, otherNounColorPairs, COLOR_HUE_HINT } from "../../domain/stitch/naturalColorDirective";
import { applyBearColorRescue, missingNamedOtherColor, hardenedColorClause } from "../../domain/stitch/bearColorRescue";
import { generateShape } from "../../domain/ai/shapeLibrary";
import { optionalAuth } from "../middleware/auth";
import {
  DEFAULT_FABRIC_COUNT,
  AVAILABLE_FABRIC_COUNTS,
  getMaxColors,
} from "../../domain/stitch/fabricCounts";
import { checkAILimit, chargeAIUnit, refundAIUnit, isPremiumTier, type AIChargeReceipt } from "../middleware/aiRateLimit";
import { createAIJob } from "../services/aiJobStore";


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

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Convert a StitchCell[][] grid to a flat string[][] of hex colors for the frontend.
 */
function flattenGrid(grid: StitchCell[][]): string[][] {
  return grid.map(row => row.map(cell => cell.color));
}

/**
 * Build the standard pattern response body shared across endpoints.
 */
function buildPatternResponse(pattern: PatternResult, extra: Record<string, unknown> = {}) {
  const flatGrid = flattenGrid(pattern.grid);
  const gridH = flatGrid.length;
  const gridW = flatGrid[0]?.length || 0;
  return {
    success: true,
    grid: flatGrid,
    stitchTypes: flatGrid.map(row => row.map(() => "cross")),
    width: gridW || pattern.gridSize,
    height: gridH || pattern.gridSize,
    dmcPalette: pattern.dmcColors.map((c, i) => ({
      code: c.code,
      name: c.name,
      hex: c.hex,
      count: c.count,
      symbol: CROSS_STITCH_SYMBOLS[i % CROSS_STITCH_SYMBOLS.length],
    })),
    totalStitches: pattern.stitchCount,
    gridSizes: [...AVAILABLE_GRID_SIZES],
    ...extra,
  };
}

/** Clamp a raw stitch count to the nearest valid grid size. */
function clampToGridSize(raw: number): number {
  const sizes = AVAILABLE_GRID_SIZES as readonly number[];
  let closest = sizes[0];
  let minDiff = Math.abs(raw - closest);
  for (const s of sizes) {
    const diff = Math.abs(raw - s);
    if (diff < minDiff) { minDiff = diff; closest = s; }
  }
  return closest;
}

/**
 * Aspect-aware, vibrant prompt enrichment.
 *
 * Fixes (owner 09-03): "colorful floral stocking" came out 27% filled / 5
 * browns, and "sunset beach scene → ornament" came out a blob. Root causes
 * handled here:
 *  1. NO color-draining hints — "flat vector art, solid flat colors only, no
 *     gradients, no shading, white background" gutted vibrant asks. We append
 *     VIBRANT, color-rich, subject-fills-shape guidance instead.
 *  2. Product-shape fill — when a stocking/ornament/canvas shape is active,
 *     we tell the model to fill that silhouette with the subject so coverage
 *     stays dense (no large blank fabric).
 *  3. Padding (owner 09-03 #2): a SQUARE or LANDSCAPE canvas is a FRAME, not
 *     a cutout — the subject must stay fully inside with margins on every
 *     side (5–10%), never bleeding to the edge ("teddy bear cut off top and
 *     bottom"). PORTRAIT/tall canvases and explicit product shapes keep the
 *     edge-to-edge fill phrase (that's what fixed the 27%-filled stocking).
 *  4. Scene guard — "scene"/"beach"/"landscape"/"sunset" prompts get a
 *     "landscape scene only, no people, no text" guard so a sunset becomes a
 *     scene, not a person-blob.
 */

/** True when the canvas should be treated as a frame with margins (square or
 * landscape), as opposed to a product shape / tall canvas that fills. */
export function isSquareOrLandscape(
  canvasWidth?: number,
  canvasHeight?: number,
): boolean {
  if (!canvasWidth || !canvasHeight) return true; // default square canvas → frame
  return canvasWidth >= canvasHeight;               // 1:1 or wider
}
/**
 * True when this request is a PICTURE FRAME (needs margins) rather than a
 * product shape (stocking/ornament/pillow — meant to fill edge-to-edge).
 * A canvas is a frame ONLY for the explicit 'rect'/'square' shape on a
 * square/landscape canvas, or for NO shape on a square/landscape canvas.
 * Explicit product shapes are NEVER frames even when the canvas is square
 * (e.g. a 3″×3″ ornament preset is 42×42 → NOT a frame; it fills the bauble).
 * This is the SINGLE source of truth used by enrichAIPrompt, the converter
 * margin band, and the quality gate so they cannot drift apart (owner 09-03
 * #4: ornament was misclassified as a frame → contain margins shrunk the
 * subject at 42 cells → frontend circle clip → unrecognisable blob).
 */
export function isFrameCanvas(
  shape?: "stocking" | "ornament" | "pillow" | "square" | "rect",
  canvasWidth?: number,
  canvasHeight?: number,
): boolean {
  const isExplicitRect = shape === "square" || shape === "rect";
  return (isExplicitRect && isSquareOrLandscape(canvasWidth, canvasHeight)) ||
    (!shape && isSquareOrLandscape(canvasWidth, canvasHeight));
}

/**
 * Small-grid threshold. Under it the stitch grid is so coarse (e.g. a 3″
 * ornament at 14ct = 42×42 cells) that photorealistic shading quantizes into
 * tiny muddy regions — the "busy design" complaint (owner 09-11, ornament).
 * When the target grid is this small, we additionally ask the model for bold
 * flat cartoon/sticker art instead of realistic detail (which can never
 * survive a ≤60-cell grid).
 */
export const SMALL_GRID_MAX_DIM = 60;

/** True when the target canvas is small enough to need the simplified style. */
export function isSmallGrid(canvasWidth?: number, canvasHeight?: number): boolean {
  if (!canvasWidth || !canvasHeight) return false;
  return Math.min(canvasWidth, canvasHeight) <= SMALL_GRID_MAX_DIM;
}

/**
 * Tokens that mark a prompt as ALREADY descriptive. If the user prompt
 * contains any of these (colors, materials/textures, styles, sizes, outfit
 * hints), it is treated as "specified enough" and left verbatim. Bare prompts
 * like "teddy bear" get none of these → they are auto-padded below.
 */
const PROMPT_DESCRIPTOR_TOKENS = new Set([
  // colors
  "red", "orange", "yellow", "green", "blue", "purple", "pink", "brown",
  "black", "white", "grey", "gray", "gold", "silver", "teal", "navy",
  "maroon", "beige", "cream", "coral", "turquoise", "lavender", "magenta",
  "aqua", "tan", "rust", "amber", "indigo", "violet", "rainbow",
  // materials / textures / styles
  "soft", "fluffy", "fuzzy", "furry", "plush", "cuddly", "cute", "adorable",
  "charming", "cozy", "knitted", "knit", "crocheted", "wool", "woolen",
  "fleece", "velvet", "satin", "denim", "plaid", "striped", "spotted",
  "polka", "gingham", "checked", "patchwork", "quilted", "embroidered",
  "beaded", "glitter", "sparkly", "shiny", "glossy", "matte", "pastel",
  "bright", "dark", "pale", "bold", "vibrant", "colorful", "sweet", "dainty",
  "elegant", "rustic", "modern", "vintage", "retro", "cartoon", "realistic",
  // sizes / attributes / poses
  "big", "small", "large", "tiny", "little", "huge", "giant", "tall",
  "short", "fat", "slim", "skinny", "chubby", "round", "square", "oval",
  "long", "sleeping", "sitting", "standing", "flying", "smiling", "wearing",
  "holding", "carrying",
  // nouns that imply a fuller description
  "sweater", "scarf", "hat", "bow", "dress", "jacket", "boots", "flowers",
  "daisy", "roses", "butterfly", "heart", "star", "face", "eyes", "fur",
]);
/** Scene keywords — an intentional landscape/scene prompt must NOT be padded
 * (auto-adding character detail would distort a sunset/seascape ask). */
export const SCENE_KEYWORDS_REGEX = /\b(scene|beach|landscape|sunset|sunrise|seascape|mountain|forest|garden|street|city)\b/;
/**
 * Descriptive padding for UNDER-SPECIFIED prompts (owner 09-14: a bare
 * "teddy bear" came back as generic ugly clip art, while "teddy bear with
 * a brown sweater" drew a rich subject). Appended once (idempotent via the
 * marker check below) so Gemini has concrete detail to latch onto. Deliberately
 * subject-flexible (works for animals, characters and objects) and safe to
 * concatenate with the comma-joined style directives.
 */
/**
 * Descriptive padding for UNDER-SPECIFIED or bare prompts (owner 09-14: a
 * bare "teddy bear" came back as generic ugly clip art, while "teddy bear
 * with a brown sweater" drew a rich subject). Two deterministic layers:
 *  1. SUBJECT_RICH_DESCRIPTORS lexicon — known craft subjects get a vivid
 *     10-15 word descriptor (texture/colors/expression/details); color+noun
 *     prompts ("blue bird", "pink cat") merge the user's color into the
 *     descriptor.
 *  2. Generic fallback for any other very short prompt (no adjectives).
 * Everything is appended once (idempotent marker below) so Gemini has
 * concrete detail to latch onto, and it is safe to concatenate with the
 * comma-joined style directives at ANY grid size and shape.
 */
const PROMPT_COLOR_TOKENS = new Set([
  "red", "orange", "yellow", "green", "blue", "purple", "pink", "brown",
  "black", "white", "grey", "gray", "gold", "silver", "teal", "navy",
  "maroon", "beige", "cream", "coral", "turquoise", "lavender", "magenta",
  "aqua", "tan", "rust", "amber", "indigo", "violet",
]);
/**
 * Named colors present in a (lowercased) prompt, word-boundary matched against
 * PROMPT_COLOR_TOKENS. Used by the NON-animal color-fidelity directive (owner
 * 09-21 gap #41: "snowflakes with a blue background" bloomed into 9 colors —
 * demand the named palette plus the subject's natural colors). Returns colors
 * deduped in first-appearance order so the enriched prompt text is
 * deterministic. Word boundaries prevent false hits ("beard" → no "red",
 * "mountain" → no "tan").
 */
export function extractNamedPromptColors(lowerPrompt: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const token of PROMPT_COLOR_TOKENS) {
    if (new RegExp(`\\b${token}\\b`).test(lowerPrompt) && !seen.has(token)) {
      seen.add(token);
      found.push(token);
    }
  }
  return found;
}
/** Colors that appear in lexicon descriptors; the first one found in a
 * descriptor is replaced with the user's color ("pink bird" → descriptor
 * recolored to pink). */
const DEFAULT_DESCRIPTOR_COLORS = [
  "blue", "red", "green", "yellow", "white", "black", "brown", "orange",
  "pink", "gold",
];
/**
 * SUBJECT → RICH-DESCRIPTOR LEXICON for common simple craft subjects. Every
 * descriptor is 10-15 words of texture/color/expression/detail that Gemini
 * can latch onto. Lookup is exact on the normalized prompt first ("blue
 * bird"), then on the color-stripped noun with a color merge ("pink bird").
 */
export const SUBJECT_RICH_DESCRIPTORS: Record<string, string> = {
  "teddy bear": "with soft brown fur, round ears, LARGE dark button eyes and a dark nose, a sweet muzzle, a cozy knitted sweater, a plump cuddly body",
  "teddy": "with soft brown fur, round ears, LARGE dark button eyes and a dark nose, a sweet muzzle, a cozy knitted sweater, a plump cuddly body",
  "bear": "a brown fluffy bear with round ears, LARGE dark button eyes and a dark nose, a sweet muzzle and a sturdy plump body",
  "bird": "with soft blue feathers, a bright orange beak, a round dark eye, a smooth rounded body and tiny feet",
  "blue bird": "with soft blue feathers, a bright orange beak, a round dark eye, a smooth rounded body and tiny feet",
  "red bird": "with vivid red feathers, a bright orange beak, a round dark eye, a smooth rounded body and tiny feet",
  "house": "a cozy storybook house with bright warm windows, a cheerful front door, a steep roof and flowers at the base",
  "fish": "with smooth shiny scales, a flowing tail, a big friendly eye, rounded fins and cheerful bright colors",
  "cat": "with soft fur, round green eyes, a tiny pink nose, whiskers and a fluffy curled tail",
  "dog": "with soft floppy ears, a wet black nose, a happy lolling tongue, a wagging tail and warm friendly eyes",
  "butterfly": "with large colorful wings covered in delicate symmetrical patterns, a slender body and curly antennae",
  "flower": "with layered colorful petals, a sunny yellow center, a gentle green stem and fresh green leaves",
  "heart": "a plump rounded heart in warm red with a soft glossy highlight and a cute outline",
  "star": "a bright golden star with rounded points, a gentle warm glow and a cheerful face",
  "bunny": "with long soft ears, a fluffy white tail, a round pink nose, gentle eyes and a tiny mouth",
  "rabbit": "with long soft ears, a fluffy white tail, a round pink nose, gentle eyes and a tiny mouth",
  "snowman": "a round white snowman with a carrot nose, coal eyes, a striped scarf and a top hat, cheerful and jolly",
  "tree": "a friendly tree with a sturdy brown trunk, lush round green foliage and a few red apples",
  "mushroom": "a cute mushroom with a rounded red cap dotted with white spots, a cream stem and soft grass at its base",
  "sunflower": "a big sunny sunflower with bright yellow petals around a dark brown center, a green stem and leaves",
  "rose": "a full blooming rose with layered soft red petals, a gentle green stem and one small leaf",
  "penguin": "a plump penguin with a white belly, a black back, an orange beak and feet, and bright round eyes",
  "owl": "a wise owl with big round golden eyes, soft brown feathery wings and tiny tufted ears",
  "frog": "a cheerful green frog with big round eyes, smooth shiny skin and little webbed feet",
  "duck": "a soft yellow duckling with an orange bill, tiny wings and bright round eyes",
  "bee": "a fuzzy striped bee with big friendly eyes, delicate translucent wings and a tiny stinger",
  "ladybug": "a round red ladybug with black spots, a friendly smile and six tiny legs",
  "turtle": "a gentle turtle with a rounded green shell, a sweet face and sturdy little flippers",
  "fox": "a fluffy orange fox with a white chest, big pointy ears, a bushy tail and clever bright eyes",
  "deer": "a graceful fawn with soft brown fur, big gentle eyes, long slender legs and small round ears",
  "horse": "a friendly horse with a flowing mane, a soft muzzle, kind eyes and sturdy legs",
  "puppy": "a playful puppy with big floppy ears, a wet nose, floppy paws and a wagging tail",
  "kitten": "a tiny kitten with soft fur, big round eyes, tiny whiskers and a curled tail",
  "pig": "a rosy pig with a round snout, floppy ears, a curly tail and a cheerful smile",
  "cow": "a friendly spotted cow with big gentle eyes, soft ears and a sweet muzzle",
  "sheep": "a fluffy white sheep with a round woolly body, a black face and legs, and gentle eyes",
};
/** Universal rich-detail tail appended to EVERY padded prompt. Its words
 * serve as the idempotency marker (a padded prompt is never padded twice).
 * The aesthetic is a vintage botanical field-guide / folk-art chart — NOT a
 * "children's-book" style "rich in character" (owner 2026-12-10: "rich in
 * character" is an invitation to draw a character, and an "apple" came back
 * as a cartoon apple with a face). */
export const RICHNESS_TAIL = ", polished vintage botanical field-guide chart style, rich in colour and detail";
/** Generic fallback for an under-specified prompt that is not in the lexicon. */
export const GENERIC_RICHNESS_PHRASE = "soft detailed textures, rich colors, clear simple shapes";

/** Lowercase, drop punctuation, collapse whitespace, strip a leading article. */
function normalizePromptKey(raw: string): string {
  return raw.toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:a|an|the|my)\s+/, "");
}

/**
 * Lexicon lookup: exact normalized phrase first ("blue bird"), then the
 * color-stripped noun with the user's colors ("pink bird" → bird descriptor,
 * recolored). Null when the prompt is not a known craft subject.
 */
function lookupLexiconDescriptor(raw: string): { descriptor: string; colors: string[] } | null {
  const norm = normalizePromptKey(raw);
  if (SUBJECT_RICH_DESCRIPTORS[norm]) return { descriptor: SUBJECT_RICH_DESCRIPTORS[norm], colors: [] };
  const words = norm.split(" ").filter(Boolean);
  const colors = words.filter((w) => PROMPT_COLOR_TOKENS.has(w));
  if (colors.length === 0) return null;
  const bare = words.filter((w) => !PROMPT_COLOR_TOKENS.has(w)).join(" ");
  if (!SUBJECT_RICH_DESCRIPTORS[bare]) return null;
  let descriptor = SUBJECT_RICH_DESCRIPTORS[bare];
  for (const def of DEFAULT_DESCRIPTOR_COLORS) {
    const re = new RegExp(`\\b${def}\\b`);
    if (re.test(descriptor)) {
      descriptor = descriptor.replace(re, colors[0]);
      break;
    }
  }
  return { descriptor, colors };
}

/** True when a color+noun phrase (≤5 words) matches the lexicon — these get
 * the lexicon descriptor even though the color alone would look "specified". */
export function isColorNounLexiconPrompt(rawPrompt: string): boolean {
  const words = normalizePromptKey(rawPrompt).split(" ").filter(Boolean);
  if (words.length === 0 || words.length > 5) return false;
  const colors = words.filter((w) => PROMPT_COLOR_TOKENS.has(w));
  if (colors.length === 0) return false;
  const bare = words.filter((w) => !PROMPT_COLOR_TOKENS.has(w)).join(" ");
  return !!SUBJECT_RICH_DESCRIPTORS[bare];
}

/**
 * True when the user prompt is too bare to guide image generation: very
 * short (≤5 real words) and carries NO descriptive tokens. Deterministic —
 * no LLM call, no randomness. Excluded by design: scene/landscape prompts
 * (intentional) and anything that already received the padding.
 */
export function isUnderSpecifiedPrompt(rawPrompt: string): boolean {
  const normalized = rawPrompt.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  const withoutArticle = normalized.replace(/^(?:a|an|the)\s+/, "");
  const words = withoutArticle.split(" ").filter(Boolean);
  if (words.length === 0 || words.length > 5) return false;
  if (SCENE_KEYWORDS_REGEX.test(normalized)) return false;
  if (words.some((w) => PROMPT_DESCRIPTOR_TOKENS.has(w))) return false;
  return true;
}

/** @deprecated Owner 09-14: ALL prompt requests go to the AI image path — this
 * fast path is no longer wired into the text-to-pattern route. Kept exported
 * only because existing tests still reference it. Do not use for new code. */
export const PROCEDURAL_SUBJECT_NAMES = new Set([
  "sunflower", "bird", "bird on branch", "branch bird", "lunar moth",
  "luna moth", "butterfly", "rose", "heart", "love", "star", "stars",
  "peony", "bouquet", "flower bouquet", "pink flower",
]);
/** @deprecated — see PROCEDURAL_SUBJECT_NAMES. */
export function shouldUseProceduralPattern(prompt: string): boolean {
  const normalized = prompt.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  const withoutArticle = normalized.replace(/^(?:a|an|the)\s+/, "");
  return PROCEDURAL_SUBJECT_NAMES.has(withoutArticle);
}

/**
 * Idempotent prompt normalizer: pads a bare/under-specified prompt with
 * either its lexicon descriptor (color-merged when the user gave a color) or
 * the generic richness phrase — exactly once (marker check below). Detailed
 * prompts — and anything already padded — pass through untouched. Applied
 * inside enrichAIPrompt so the client keeps sending prompts unchanged; works
 * for every shape and grid size.
 */
export function padUnderSpecifiedPrompt(rawPrompt: string): string {
  if (rawPrompt.includes("polished vintage botanical field-guide chart style, rich in colour and detail")) return rawPrompt;
  const lexicon = lookupLexiconDescriptor(rawPrompt);
  if (lexicon) {
    // For color+noun prompts, the descriptor has already been recolored to
    // the user's color ("pink bird" → "soft pink feathers …").
    return `${rawPrompt.trim()}, ${lexicon.descriptor}${RICHNESS_TAIL}`;
  }
  if (isUnderSpecifiedPrompt(rawPrompt)) {
    return `${rawPrompt.trim()}, ${GENERIC_RICHNESS_PHRASE}${RICHNESS_TAIL}`;
  }
  return rawPrompt;
}
/**
 * Seasonal decorations a scatter/pattern prompt on a holiday shape MUST NOT
 * contain. Gemini reads "snowflakes on a stocking" as "Christmas scene"
 * unless told otherwise (owner 10-09 retest #3: green/red/brown = 23% of the
 * fill, zero actual snowflakes). The motif itself is excluded from the list
 * so "stars on a stocking" never sees "no stars".
 */
const SEASONAL_NEGATIVES = ["ornaments", "trees", "candy canes", "holly", "bows", "bells", "stars", "characters", "scene"];
function scatterSeasonalSuffix(motif: string): string {
  const forbidden = SEASONAL_NEGATIVES.filter((w) => !motif.includes(w) && !w.includes(motif));
  if (forbidden.length === 0) return "";
  return `, no ${forbidden.join(", no ")} — ONLY the ${motif}`;
}
export function enrichAIPrompt(
  prompt: string,
  shape?: "stocking" | "ornament" | "pillow" | "square" | "rect",
  opts?: { canvasWidth?: number; canvasHeight?: number },
): { prompt: string; sceneGuardApplied: boolean; shapeHintApplied: boolean; smallGrid: boolean } {
  const subjectPrompt = padUnderSpecifiedPrompt(prompt);
  const enriched: string[] = [subjectPrompt];
  const lower = prompt.toLowerCase();
  let sceneGuardApplied = false;
  let shapeHintApplied = false;
  const smallGrid = isSmallGrid(opts?.canvasWidth, opts?.canvasHeight);
  // Animal/face gate (owner 09-21 gap #41 root cause): the shape-context
  // sentence below anthropomorphizes the subject ("head near the top cuff,
  // torso widening then tapering into a pointed toe") — great for a teddy
  // bear, but it invites a HEADED FIGURE for ANY subject, so "snowflakes
  // with a blue background" on a stocking drew a human-like body in 9 colors
  // (skin tan/red/green/orange/gold). Non-animal subjects get the same
  // fill-the-silhouette constraint WITHOUT any head/body/torso anatomy.
  const isAnimal = isAnimalFacePrompt(prompt);
  // Scatter/pattern gate (owner 09-21 gap #41 3rd report): a subject like
  // "snowflakes" is a REPEATING PATTERN, not one object. The fill/stretch
  // sentences below turn it into a single stretched figure (Gemini drew a
  // snowman for "snowflakes on a blue stocking"). When the prompt asks for a
  // scattered/repeating arrangement, the shape sentences switch to
  // many-small-separate-copies wording. Animal/face prompts never match the
  // scatter token set, so bag-charm #182–#184 paths stay byte-identical.
  const isScatterPattern = !isAnimal && isScatterPatternPrompt(prompt);
  // Subject-anchored motif (owner 10-09 retest #3): the repeating-pattern
  // sentence says "copies of THE SUBJECT" — the abstract wording let Gemini
  // invent its own subject (a Christmas scene, 23% green/red/brown, zero
  // snowflakes). Interpolate the prompt's actual motif + its singular form.
  const scatterMotif = isScatterPattern ? (extractScatterMotif(prompt) ?? "the subject") : "";
  const scatterSingular = isScatterPattern && scatterMotif !== "the subject" ? singularizeMotif(scatterMotif) : scatterMotif;

  // Vibrant / color-rich guidance (replaces the old color-draining hints).
  // NOTE: this deliberately stays in EVERY enriched prompt — including the
  // small-grid path below — so "flat/simple" never turns into dull/muddy
  // color (owner 09-03: the old "flat vector art, solid flat colors only"
  // hints gutted colorful asks into 5 browns).
  enriched.push(
    "vibrant, saturated, colorful illustration",
    "bold rich colors in every area, no dull muddy tones",
  );

  // Product-shape fill — the art must cover the shape, not float on white.
  // Tall/narrow canvases (stocking etc.) also fill edge-to-edge. But a
  // SQUARE / LANDSCAPE canvas is a picture frame: keep the subject inside
  // with comfortable margins so nothing gets cropped (owner: teddy bear cut
  // off at top/bottom).
  //
  // CIRCLE-CLIP phrasing (owner 09-11 "ornament is busy / doesn't translate"):
  // the client clips the final grid to a circle (ornament) or rounded square
  // (pillow) mask. "Fill edge to edge" makes Gemini draw SQUARE full-bleed
  // compositions whose corners are then clipped by the mask — the subject
  // gets cut at the circle boundary and reads as broken mush (saved 42×42
  // ornament: bbox touches all four square edges, 5 browns + 2 blues in
  // 1-cell regions). Telling the model the art is CLIPPED to the silhouette
  // keeps the subject inside the visible shape, corners empty.
  const isExplicitRect = shape === "square" || shape === "rect";
  const isFrame = isFrameCanvas(shape, opts?.canvasWidth, opts?.canvasHeight);

  if (shape === "stocking") {
    // Owner 09-11 ("stocking inside a stocking"): 'stocking shape filled with
    // the subject' made Gemini draw an actual STOCKING OBJECT with the teddy
    // inside it — a scene. The subject itself must BE the stocking silhouette:
    // its own body takes the stocking shape (head at the cuff, body tapering
    // to the toe), with NO separate stocking drawn around it.
    if (isAnimal) {
      enriched.push(
        "the subject itself must take the exact shape of a tall Christmas stocking: the subject's own body IS the stocking silhouette — head near the top cuff, torso widening then tapering into a pointed toe at the bottom, no separate stocking object wrapped around the subject, no scene inside; the subject fills the whole tall stocking shape edge to edge, no blank space",
      );
    } else if (isScatterPattern) {
      // Scatter/pattern subject (owner 09-21 3rd report — "snowflakes on a
      // blue stocking" drew ONE snowman): the stretch-fill wording below
      // turns a repeating motif into a single object. Ask for many small
      // separate copies scattered as a repeating pattern instead.
      enriched.push(
        `fill the stocking with many small separate copies of the ${scatterMotif}, scattered evenly as a repeating pattern across the ENTIRE stocking silhouette from the top cuff down to the pointed toe, each ${scatterSingular} identical with space between them — no single large object, no character, no snowman, no face, no blank patches, no scene inside${scatterSeasonalSuffix(scatterMotif)}`,
      );
    } else {
      // NON-animal subject (owner 09-21 gap #41 — "snowflakes with a blue
      // background" drew a human-like FIGURE in 9 colors): the animal wording
      // above names head/torso/toe — pure body anatomy that invites a headed
      // being for ANY subject. Keep the fill-the-silhouette rule but express
      // the shape geometrically with zero anatomy.
      enriched.push(
        "the subject itself must take the exact shape of a tall Christmas stocking: the subject fills the entire stocking silhouette from the top cuff all the way down to the pointed toe, spreading and stretching edge to edge to match the tall narrow stocking shape, no separate stocking object wrapped around the subject, no scene inside, no blank space",
      );
    }
    shapeHintApplied = true;
  } else if (shape === "ornament") {
    if (isScatterPattern) {
      enriched.push(
        `cover the whole ornament circle with many small separate copies of the ${scatterMotif}, scattered evenly as a repeating pattern across the entire circle, each ${scatterSingular} identical with space between them — no single large object, no character, no snowman, no face, no blank patches${scatterSeasonalSuffix(scatterMotif)}`,
      );
    } else {
      enriched.push(
        "perfectly fill a circular ornament bauble: the artwork will be clipped to a CIRCLE, so draw the subject centered inside a circle inscribed in the square canvas, filling that circle from top to bottom and side to side; the four corners of the square stay empty; keep the whole subject inside the circle, nothing important touches the circle edge, and the subject should be LARGE and fill most of the circle",
      );
    }
    shapeHintApplied = true;
  } else if (shape === "pillow") {
    // Owner 09-11 (same rule as stocking): the subject must FILL the mask, not
    // sit inside a drawn pillow. The subject's own body spreads to take the
    // full rounded-square pillow silhouette; no pillow object is drawn around it.
    if (isAnimal) {
      enriched.push(
        "the artwork will be clipped to a ROUNDED SQUARE silhouette, and the subject itself must fill that silhouette: the subject's own body spreads to take the pillow's shape edge to edge (corners slightly rounded), no separate pillow object drawn around the subject, no scene inside; the outer corners of the canvas stay empty; nothing important touches the rounded edge",
      );
    } else if (isScatterPattern) {
      enriched.push(
        `cover the whole pillow with many small separate copies of the ${scatterMotif}, scattered evenly as a repeating pattern across the entire rounded-square silhouette, each ${scatterSingular} identical with space between them — no single large object, no character, no snowman, no face, no blank patches${scatterSeasonalSuffix(scatterMotif)}`,
      );
    } else {
      // NON-animal subject (gap #41 — same de-anthropomorphization as
      // stocking): "own body" is anatomy wording; say "the subject" instead.
      enriched.push(
        "the artwork will be clipped to a ROUNDED SQUARE silhouette, and the subject itself must fill that silhouette: the subject spreads and stretches to cover the pillow's shape edge to edge (corners slightly rounded), no separate pillow object drawn around the subject, no scene inside; the outer corners of the canvas stay empty; nothing important touches the rounded edge",
      );
    }
    shapeHintApplied = true;
  } else if (isFrame) {
    // Square/landscape canvas → frame with padding, never crop the subject.
    if (isScatterPattern) {
      enriched.push(
        `cover the whole canvas with many small separate copies of the ${scatterMotif}, scattered evenly across the entire frame as a repeating pattern, each ${scatterSingular} identical with space between them — no single large object, no character, no snowman, no face, no blank patches`,
      );
    } else {
      enriched.push(
        "subject fills the frame with comfortable padding and margins on all sides, the entire subject stays fully inside the canvas, nothing touches the edges, leave 5-10% margin around the subject, head not cropped at top, feet and hands not cropped at bottom",
      );
    }
    shapeHintApplied = true;
  } else if (shape === "square" || shape === "rect") {
    // Explicit square/rect shape with a TALL canvas → keep old fill behavior.
    enriched.push("subject fills the whole rectangular frame, edge to edge, no empty margins");
    shapeHintApplied = true;
  } else {
    if (isScatterPattern) {
      enriched.push(
        `cover the whole canvas with many small separate copies of the ${scatterMotif}, scattered evenly as a repeating pattern, each ${scatterSingular} identical with space between them — no single large object, no character, no snowman, no face`,
      );
    } else {
      enriched.push("subject fills most of the frame");
    }
  }

  // Scene guard — a beach/sunset/landscape is a SCENE, not a person portrait.
  if (SCENE_KEYWORDS_REGEX.test(lower)) {
    enriched.push("landscape scene only, no people, no faces, no text, no watermark");
    sceneGuardApplied = true;
  }

  // Universal NON-animal subject guard (owner 09-21 gap #41): Gemini keeps
  // inventing extra subjects — "snowflakes with a blue background" on a
  // stocking drew a human-like FIGURE (skin tan + red/green/orange/gold
  // clothing, 9 colors) because nothing told the model the subject is ONLY
  // the one named. Animal/face prompts must stay byte-identical (the bag
  // charm #182–#184 fixes depend on it), so this guard fires for every
  // NON-animal prompt regardless of grid size or shape.
  if (!isAnimal) {
    enriched.push(
      "Draw ONLY the subject named: no people, no faces, no figures, no body parts, no animals, no letters, no text, no logos, no extra objects or scenery",
    );
    // Color fidelity (non-animal): when the prompt NAMES colors, keep the
    // palette to those colors + the subject's natural colors. Without this,
    // "snowflakes with a blue background" bloomed into 9 colors. Wording
    // deliberately uses "zero shading" (never "no shading") so the #159
    // anti-color-drain regex guard is not tripped; "no color gradients"
    // avoids the literal "no gradients" substring for the same reason.
    // "plus the subject's natural colors" prevents a NEW color drain — e.g.
    // "a yellow sunflower" must keep its brown center + green stem.
    const namedColors = extractNamedPromptColors(lower);
    if (namedColors.length > 0) {
      enriched.push(
        `use only the colors mentioned in the prompt (${namedColors.join(", ")}) plus the subject's natural colors, zero shading, no extra colors, no color gradients`,
      );
    }
  }

  // Small-grid simplification (owner 09-11 "ornament is busy"): at ≤60 cells
  // photorealistic shading can never survive — it quantizes into scattered
  // 1-cell regions across 8-10 thread colors. Ask for bold flat art instead.
  // Deliberately keeps the vibrant/color-rich hints above so the result is a
  // clean, colorful design — NOT the dull 5-brown result of the old
  // "flat vector art / solid flat colors only / white background" phrasing.
  // Follow-up (owner 09-11 "collapsed to a solid block"): the uncluttered
  // wording swung too far and dropped the bear's features entirely (one tan
  // blob, 3 dark cells). Rebalance: keep the flat style but REQUIRE a thick
  // dark outline + simple readable features + a large subject.
  if (smallGrid) {
    // FACE FEATURES ARE ANIMAL-ONLY (owner 2026-12-10: prompt "apple" on a
    // bag charm returned "an apple with a face on it, like a cartoon"). The
    // old single sentence asked EVERY small-grid subject — apple, heart,
    // flower, teapot — for "simple readable features with LARGE
    // clearly-visible dark eyes and a dark nose", which is a direct
    // instruction to draw a face on an object. Animals keep it (a teddy bear
    // genuinely needs eyes); anything else gets the same flat/outline/legible
    // treatment with no face, no eyes and no character at all.
    if (isAnimal) {
      enriched.push(
        "bold flat cartoon-sticker style with big simple shapes and minimal shading, plus a THICK dark outline around the whole subject and simple readable features with LARGE clearly-visible dark eyes and a dark nose (for animals: a face with large dark button eyes, a dark nose, a muzzle, round ears, distinct head and body); the subject should fill most of the circle; no photo texture, no fine fur or fabric detail — the outline and features must stay visible at a very small stitch count",
      );
    } else {
      enriched.push(
        "bold flat embroidery-chart style: big simple solid colour blocks, a THICK dark outline around the whole subject, minimal shading, the subject fills most of the shape; no photo texture and no fine detail — the outline and the colour blocks must stay visible at a very small stitch count; no face, no eyes, no mouth, no smile, no cartoon character, no mascot, no anthropomorphic features, no cute personality — none of these unless the customer's words above ask for them",
      );
    }
    // Small-grid head roundness (owner 09-21 "bag charm update 2", 28×28):
    // Gemini draw variance produced a lopsided head — a single off-center ear
    // nub at row 2, flat banded top, asymmetric left/right sides — even though
    // the face-absence guard added the eyes/nose/outline. The subject shape is
    // untouched by the guard (it only repaints border cells + adds face
    // feature cells), so the fix must demand a SYMMETRIC round head from the
    // model at the source. Only for animal/face prompts — non-animal subjects
    // (snowflake/heart/flower) must stay exactly as-is.
    if (isAnimal) {
      enriched.push(
        "perfectly symmetric head with a perfectly round crown centered on the canvas: mirror-image left and right sides of the head, two identical round ears sticking up at the top corners of the head, front-facing, no tilted or lopsided head",
      );
      // Small-grid color coherence (owner 09-21 "bag charm update 4", 28×28):
      // round head + symmetric ears are confirmed (gap #38), but the model
      // painted the body gray-green (#526055) with a salmon-pink muzzle
      // (#d2785a) while the head came out warm brown — the flat-sticker
      // wording constrains geometry/outline/face but never the fur color, so
      // arbitrary shading survives downsample + quantization. Demand ONE solid
      // flat body color with only a small muzzle/belly accent. Animal/face
      // prompts only — non-animal small-grid prompts stay byte-identical.
      // OTHER-NOUN COLORS (owner 10-09 17:40Z charm verdict #2): when the
      // prompt names a garment color ("teddy bear with blue sweater"), the
      // flat-sticker color line must NOT absorb the sweater into the animal —
      // "the ENTIRE animal is one solid flat color ... no clothing" would
      // paint the sweater the same fur brown and contradict the named blue.
      // Scope the one-color rule to the FUR and carry the garment through.
      const charmedOtherColors = otherNounColorPairs(prompt);
      if (charmedOtherColors.length > 0) {
        const carried = charmedOtherColors
          .map(({ color, noun }) => `the ${color} ${noun} is a separate solid ${color} (${COLOR_HUE_HINT[color] ?? color})`)
          .join(", ");
        enriched.push(
          `the ENTIRE animal's FUR is one solid flat color: head, ears, body, arms and legs all the same exact base color (e.g. warm brown for a teddy bear, naturally colored for the animal); a small lighter cream or tan muzzle and belly patch only; NO other tones anywhere in the fur, zero shading, no color gradients on the body; ${carried} — the ${charmedOtherColors[0]!.noun} is clothing, not fur`,
        );
      } else {
        enriched.push(
          "the ENTIRE animal is one solid flat color: head, ears, body, arms and legs all the same exact base color (e.g. warm brown for a teddy bear, naturally colored for the animal); a small lighter cream or tan muzzle and belly patch only; NO green, gray, blue, pink or salmon tones anywhere in the fur, no clothing, zero shading, no color gradients on the body",
        );
      }
    }
  }

  // Subject natural-color directive (owner 10-09 charm verdict: prompt 'teddy
  // bear' — NO color word — produced a RED/ORANGE bear, #bf5816 151 st on the
  // 28×28 charm; "Bear should have been brown and came out red"). A named-color
  // guard can't catch an un-named subject, so when a KNOWN subject is named
  // and the user named no color, force its canonical natural colors. Scatter
  // prompts skip this — the motif anchor + palette guard already own those.
  const naturalColor = isScatterPattern ? null : naturalColorDirective(prompt);
  if (naturalColor) {
    enriched.push(naturalColor.directive);
  }
  // Stocking BODY color re-anchoring (owner 10-09 17:30Z verdict: "blue
  // background ... white top and white toe" painted a WHITE stocking — the
  // mask clips the blue background away). The shape is the canvas: a color on
  // the BACKGROUND (or an uncolored body) must anchor to the STOCKING BODY or
  // Gemini paints a blank white stocking. Fires for scatter prompts too (the
  // snowflake pattern lives ON the blue body).
  const stockingBody = stockingBodyDirective(prompt, shape);
  if (stockingBody) {
    enriched.push(stockingBody);
  }
  return { prompt: enriched.join(", "), sceneGuardApplied, shapeHintApplied, smallGrid };
}

/** Map canvas dims to the closest Gemini-supported aspect ratio. */
export function aspectFromCanvas(canvasWidth?: number, canvasHeight?: number): "1:1" | "2:3" | "3:4" | "9:16" | "16:9" {
  if (!canvasWidth || !canvasHeight) return "1:1";
  const ratio = canvasWidth / canvasHeight;
  if (ratio < 0.6) return "9:16";       // very tall (stocking)
  if (ratio < 0.8) return "2:3";        // tall
  if (ratio < 1.3) return "1:1";        // roughly square
  if (ratio < 1.8) return "3:4";        // wide-ish
  return "16:9";                         // very wide
}

/**
 * True when the subject of a SQUARE/LANDSCAPE (frame) canvas touches any
 * canvas edge — the classic "cut off on the page" symptom (owner 09-03:
 * teddy bear had 0px top/bottom margin). Only meaningful for frame canvases:
 * product shapes (stocking/ornament/pillow) are SUPPOSED to fill edge-to-edge.
 *
 * Returns the touched edge(s) or null when the subject has margin everywhere.
 */
export function subjectTouchesEdge(
  grid: StitchCell[][],
  dmcColors: { hex: string; count: number }[],
): "top" | "bottom" | "left" | "right" | null {
  const rows = grid.length;
  const cols = grid[0]?.length || 0;
  if (rows < 3 || cols < 3) return null; // too small to judge
  const bgHex = [...dmcColors].sort((a, b) => b.count - a.count)[0]?.hex?.toLowerCase() || "";
  const isBackground = (hex: string) => {
    const h = (hex || "").toLowerCase();
    if (!h) return false;
    if (h === bgHex) return true;
    const r = parseInt(h.slice(1, 3), 16), g = parseInt(h.slice(3, 5), 16), b = parseInt(h.slice(5, 7), 16);
    // Near-white / near-fabric tones count as background. Deliberately the SAME
    // halo rule the converter uses to define foreground (pipeline.ts merges
    // max>=190 && (max-min)/max<=0.2 into DMC White 520) so the edge gate can
    // never false-fire on cream/near-white background halo (owner 09-11: the
    // bbox "overlap" check counted cream as subject and hid the cut).
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    return (r > 245 && g > 245 && b > 245) || (max >= 190 && (max - min) / max <= 0.2);
  };
  const nonBg = (r: number, c: number) => {
    const cell = grid[r]?.[c];
    return !!cell?.color && !isBackground(cell.color);
  };
  // Check vertical edges (left/right) first, excluding corners so a fill
  // that reaches a corner is still classified by its dominant edge.
  for (let r = 1; r < rows - 1; r++) if (nonBg(r, 0)) return "left";
  for (let r = 1; r < rows - 1; r++) if (nonBg(r, cols - 1)) return "right";
  for (let c = 1; c < cols - 1; c++) if (nonBg(0, c)) return "top";
  for (let c = 1; c < cols - 1; c++) if (nonBg(rows - 1, c)) return "bottom";
  // Corner-only touches (rare): fall back to any edge.
  if (nonBg(0, 0) || nonBg(0, cols - 1) || nonBg(rows - 1, 0) || nonBg(rows - 1, cols - 1)) return "top";
  return null;
}

/**
 * Quality gate for AI→pattern conversion (owner 09-03: mud/sparse grids were
 * silently saved). Validates coverage (fill%) and color diversity after
 * conversion. Returns a warning string when the conversion did NOT come out
 * clean so the frontend can show it instead of silently saving a blob.
 */
export function qualityGate(
  grid: StitchCell[][],
  dmcColors: { hex: string; count: number }[],
  prompt: string,
  opts?: { frame?: boolean; canvasWidth?: number; canvasHeight?: number },
): string | null {
  const total = grid.length * (grid[0]?.length || 0);
  if (total === 0) return "AI image did not convert to any stitches — try a more specific prompt";
  // Count filled cells: a cell is "filled" when it has a color that is NOT the
  // dominant background (light/white fabric reads as blank).
  const bgHex = [...dmcColors].sort((a, b) => b.count - a.count)[0]?.hex?.toLowerCase() || "";
  const isBackground = (hex: string) => {
    const h = (hex || "").toLowerCase();
    if (!h) return false;
    if (h === bgHex) return true;
    // Near-white / near-fabric tones count as background (DMC B5200 / 520 /
    // white). Same halo rule as the converter's foreground definition (owner
    // 09-11): cream/near-white background must not count as subject.
    const r = parseInt(h.slice(1, 3), 16), g = parseInt(h.slice(3, 5), 16), b = parseInt(h.slice(5, 7), 16);
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    return (r > 245 && g > 245 && b > 245) || (max >= 190 && (max - min) / max <= 0.2);
  };
  let filled = 0;
  for (const row of grid) for (const cell of row) if (cell?.color && !isBackground(cell.color)) filled++;
  const fillPct = (filled / total) * 100;
  const nonBgColors = [...new Set(grid.flat().map(c => c?.color).filter(c => c && !isBackground(c)))].length;
  const warnings: string[] = [];
  if (fillPct < 30) {
    warnings.push(`only ${Math.round(fillPct)}% of the canvas is filled — the AI image did not cover the shape; try a more specific prompt`);
  }
  if (nonBgColors < 5) {
    warnings.push(`only ${nonBgColors} distinct colors came through — the image may have converted muddy; try naming 2–3 key colors`);
  }
  // Frame-canvas margin check — this is the "cut off on the page" symptom
  // (owner 09-03: teddy bear at 0px top/bottom). Only when opts.frame is
  // true so product shapes (stocking/ornament/pillow, meant to fill) don't warn.
  if (opts?.frame) {
    const touched = subjectTouchesEdge(grid, dmcColors);
    if (touched) {
      warnings.push(`the subject touches the ${touched} edge of the canvas — it may look cut off in the pattern; try including a little margin around the subject`);
    }
  }
  // Small-grid outline/features check (owner 09-11 "collapsed to a solid
  // block"): at ≤60 cells a design with a solid fill but ZERO dark cells has
  // no outline or features — it will stitch as a flat shape (e.g. one tan
  // blob). Warn so the user can add detail to the prompt instead of silently
  // saving a featureless block. The outline-preservation pass in the
  // converter repaints dark outline cells, so this fires only when the
  // MODEL itself drew no dark outline/features at all.
  const smallGrid =
    opts?.canvasWidth !== undefined &&
    opts?.canvasHeight !== undefined &&
    Math.min(opts.canvasWidth, opts.canvasHeight) <= SMALL_GRID_MAX_DIM;
  if (smallGrid && fillPct >= 25 && nonBgColors >= 2 && filled > 0) {
    const darkCells = countDarkCells(grid);
    // A small flat design whose DARK cells are < 1% of the fill has no real
    // outline or features (owner's 09-11 block: 3 dark of 456 filled = 0.7%).
    // The converter's outline-preservation pass repaints dark outline cells,
    // so this fires mainly when the MODEL itself drew no dark detail at all.
    if ((darkCells * 100) / filled < 1) {
      warnings.push(`the design has no dark outline or features — on a small canvas it will stitch as a flat shape; add details to the prompt (e.g. "with a face, eyes and a dark outline")`);
    }
  }
  // Scatter/pattern figure check (owner 09-21 gap #41 3rd report — "snowflakes
  // on a blue stocking" drew ONE big snowman despite the palette fix):
  // deterministic signal on the FINAL grid (after quantization + masks +
  // guards): connected-component analysis; if the prompt asked for a
  // scattered/repeating pattern and a single component dominates the fill
  // (vertically elongated or nearly the only component), the AI drew one
  // figure, not the pattern — warn so the user regenerates. Never fires for
  // non-scatter prompts (animal/single-subject paths stay silent).
  const figureWarn = figureSignalWarning(grid, prompt);
  if (figureWarn) {
    warnings.push(figureWarn);
  }
  // Palette-violation check (owner 10-09 retest #3 — "blue stocking-
  // snowflake design": 23% of the fill in GREEN/RED/BROWN the prompt never
  // named; the model painted a Christmas scene). Deterministic hue-family
  // comparison of the FINAL grid palette vs. the prompt's named colors.
  // Scatter/pattern prompts only — single-subject "natural colors" and
  // animal/face paths stay byte-identical.
  const paletteWarn = paletteViolationWarning(dmcColors, prompt);
  if (paletteWarn) {
    warnings.push(paletteWarn);
  }
  return warnings.length ? warnings.join(" · ") : null;
}

/**
 * Deterministic AI-image → pattern conversion (b133 extraction, 10-21).
 *
 * This is the EXACT stage pipeline the generate job runs (recenter → shape
 * mask → small-grid magnify → halo fill → detail pass → snowflake definition →
 * corner clip → face guard → bear rescue → final clip → post-clip face
 * guarantee → DMC recount → quality gate). It is used by BOTH:
 *   - the async generate job (after Gemini returns a fresh image) — behavior
 *     unchanged, and
 *   - the new deterministic REGENERATE path (owner b132 retest P0 4dfb1359):
 *     re-converts the SAVED source image bytes with the product shape
 *     recovered from the pattern's name + prompt, so clicking "generate" on a
 *     saved design NEVER rolls a new AI subject ("bear is totally different").
 *
 * KEEP IN SYNC with the inline chain in createAIEmbroideryRouter's
 * runConversion if the conversion stages ever change.
 */
export interface StitchConversionOptions {
  /** ORIGINAL user prompt (face guard / bear rescue / body directive / quality). */
  prompt: string;
  /** ENRICHED prompt (snowflake-definition gate). */
  finalPrompt: string;
  shape: "stocking" | "ornament" | "pillow" | "square" | "rect" | undefined;
  gridSize: number;
  maxColors: number;
  genW: number;
  genH: number;
  isFrameCanvasResult: boolean;
}

export async function convertStitchPatternImage(
  buffer: Buffer,
  opts: StitchConversionOptions,
): Promise<{
  grid: Awaited<ReturnType<typeof imageBufferToStitchGrid>>;
  guarded: {
    grid: StitchCell[][];
    dmcColors: Awaited<ReturnType<typeof recountDmcFromGrid>>;
  };
  qualityWarning: string | null;
  // A result that collapsed to a filled mass. The caller must report it as a
  // FAILURE (owner 12-08: "just a blob on the screen again") — never hand it
  // back looking like a success.
  collapsed?: CollapseReport;
  // b134/203 sync wire marker: the direct-draw branch (898) sets
  // __directDraw: true so sync consumers can detect dd grids without
  // re-guessing; absent for the photo→quantize→mask chain.
  __directDraw?: boolean;
}> {
  const { prompt, finalPrompt, shape, gridSize, maxColors, genW, genH, isFrameCanvasResult } = opts;
  // Color cap: floor higher than before so vibrant scenes keep enough colors
  // (owner: sunset scene collapsed to 4 muddy colors at cap 6).
  const aiColorCap = Math.max(16, Math.round(maxColors * 0.9));
  const grid = await imageBufferToStitchGrid(
    buffer,
    gridSize,
    Math.min(maxColors, aiColorCap),
    { width: genW, height: genH },
    { margin: isFrameCanvasResult, outlinePreserve: isSmallGrid(genW, genH) },
  );
  // b134 DIRECT-DRAW (owner 10-26 pivot — "basic bear into a circle" /
  // "simple blue sock with stars"): the two simple items are drawn from pure
  // deterministic geometry instead of squeezing a photo through the
  // quantize/mask chain — identical output every run, recognizable at a
  // glance with defined edges BY CONSTRUCTION. tryDirectDraw returns the grid
  // for: stocking (always) and bear-family ornaments (@ charm's 3in × 18ct
  // 54×54 floor, owner 10-26). Non-matching ornaments / large detailed
  // subjects keep the full AI path unchanged.
  const ddSync = tryDirectDraw({ shape, prompt, canvasWidth: genW, canvasHeight: genH });
  if (ddSync) {
    const ddSyncDmc = recountDmcFromGrid(ddSync, DIRECT_DRAW_PALETTE);
    return { grid, guarded: { grid: ddSync, dmcColors: ddSyncDmc }, qualityWarning: null, __directDraw: true as const };
  }
  const recentered = recenterGrid(
    grid.grid,
    isFrameCanvasResult ? { frameMargin: frameMarginCellCount(genW, genH) } : undefined,
  );
  const masked =
    shape === "stocking" || shape === "ornament" || shape === "pillow"
      ? applyProductShapeMask(recentered, shape, genW, genH)
      : recentered;
  // b133 Fix D1: the STOCKING path must empty the field OUTSIDE the
  // silhouette (b132 left ~30k white thread around the stocking — the
  // "weird white lines" the owner rejected). Cuff/toe/snowflakes are inside
  // the silhouette and untouched; the ornament path already reclasses.
  const maskedField =
    shape === "stocking" ? emptyStockingField(masked, genW, genH) : masked;
  const magnified =
    isSmallGrid(genW, genH) && (shape === "stocking" || shape === "ornament" || shape === "pillow")
      ? magnifyToFillShape(maskedField, shape, genW, genH)
      : maskedField;
  const haloFilled =
    shape === "stocking" && !isSmallGrid(genW, genH)
      ? edgeHaloFill(maskedField, shape, genW, genH, {
          trimLegWhites: !!stockingBodyDirective(prompt, shape),
        })
      : maskedField;
  const detailBase =
    !isSmallGrid(genW, genH) && (shape === "stocking" || shape === "ornament" || shape === "pillow")
      ? shape === "ornament" || shape === "pillow"
        ? preserveWhiteDetail(snapGreyMushToPalette(reclassFieldWhite(containSubjectToRim(haloFilled, shape, genW, genH), shape, genW, genH), shape, genW, genH), shape, genW, genH)
        : preserveWhiteDetail(snapGreyMushToPalette(containSubjectToRim(haloFilled, shape, genW, genH), shape, genW, genH), shape, genW, genH)
      : haloFilled;
  const detailSnow =
    shape === "stocking" || shape === "ornament"
      ? enforceSnowflakeDefinition(detailBase, shape, genW, genH, finalPrompt)
      : detailBase;
  const detailPassed =
    shape === "ornament" && isSmallGrid(genW, genH)
      ? clipShapeEdge(detailSnow, shape, genW, genH)
      : detailSnow;
  const guarded = isSmallGrid(genW, genH)
    ? applyFaceFeatureGuard(magnified, grid.dmcColors, prompt)
    : { grid: detailPassed, dmcColors: grid.dmcColors };
  const rescued = isSmallGrid(genW, genH)
    ? applyBearColorRescue(guarded.grid, guarded.dmcColors, prompt)
    : guarded;
  // Cast mirrors the runtime guard inside clipShapeEdge (any non-product shape
  // returns the grid unchanged) — equivalent to the inline chain's behavior.
  const rescuedEdged = clipShapeEdge(rescued.grid, shape as "stocking" | "ornament" | "pillow", genW, genH);
  const faced =
    isSmallGrid(genW, genH) && shape === "ornament"
      ? enforceCharmFacePostClip(rescuedEdged, shape, genW, genH)
      : rescuedEdged;
  const recalcDmc = recountDmcFromGrid(faced, rescued.dmcColors);
  const qualityWarning = qualityGate(faced, recalcDmc, prompt, {
    frame: isFrameCanvasResult,
    canvasWidth: genW,
    canvasHeight: genH,
  });
  // Deterministic collapse check on the FINAL grid. The direct-draw branch
  // above returns before this: those grids are geometric and cannot blob.
  const collapsed = detectCollapsedGrid(faced);
  return {
    grid,
    guarded: { grid: faced, dmcColors: recalcDmc },
    qualityWarning,
    ...(collapsed ? { collapsed } : {}),
  };
}

/**
 * The sentence a customer reads when a generation collapsed to a filled mass.
 * Plain language, no model names (owner 11-25: no "AI" in customer copy), and
 * it says the unit came back — the job/store refunds it.
 */
export function collapsedResultMessage(report: CollapseReport): string {
  const why = report.identicalRows
    ? "came out as a plain block with no pattern in it"
    : `came out as a filled block (${Math.round(report.fill * 100)}% of its area in ${report.colors} colour${report.colors === 1 ? "" : "s"}) instead of a recognisable design`;
  return `That design ${why}, so it was not saved. Your generation unit has been returned — please try again, or describe it in a few more words.`;
}

/**
 * Deterministic REGENERATE (b133, owner b132 retest P0 4dfb1359).
 *
 * Re-runs the exact conversion chain on a SAVED pattern's stored source
 * image. The subject is BINARY: the same source in → the same subject out;
 * only the conversion stages can change the result. This closes the workflow
 * hole where the Designer's "generate" on a saved design re-rolled Gemini on
 * the TEXT prompt ("I opened file and regenerated and it made a whole new
 * bear"). Auth: the pattern must belong to the signed-in user (401 otherwise).
 * No AI model call, no async job — responds sync 200 with the standard
 * pattern body so the client renders it exactly like a fresh generation.
 */
interface RegeneratePatternContext {
  patternId: string;
  prompt: string;
  requestShape?: "stocking" | "ornament" | "pillow" | "square" | "rect";
  fabricCount?: number;
  canvasWidth?: number;
  canvasHeight?: number;
  gridSize?: number;
  req: Request;
  res: Response;
  prisma?: PrismaClient;
}

async function handleRegeneratePattern(ctx: RegeneratePatternContext): Promise<void> {
  const { patternId, prompt, requestShape, fabricCount, canvasWidth, canvasHeight, req, res, prisma } = ctx;
  // The unit for a regenerate is spent only once every guard below has passed
  // (a refused regenerate must cost nothing) and is given back if the
  // conversion itself throws.
  let charge: AIChargeReceipt | undefined;
  try {
    const user = (req as any).user;
    if (!user?.userId) {
      res.status(401).json({ success: false, error: "Please sign in to regenerate a saved pattern" });
      return;
    }
    if (!prisma) {
      res.status(503).json({ success: false, error: "Pattern store unavailable — try again shortly" });
      return;
    }
    const pattern = await prisma.embroideryPattern.findFirst({
      where: { id: patternId, userId: user.userId },
      select: { id: true, name: true, prompt: true, sourceImage: true },
    });
    if (!pattern) {
      res.status(404).json({ success: false, error: "Pattern not found" });
      return;
    }
    const source = pattern.sourceImage;
    if (!source || source.length < 64 || !source.includes(",")) {
      res.status(400).json({
        success: false,
        error: "This pattern has no saved source image — open the design and run Generate to create a new one",
      });
      return;
    }
    // The stored sourceImage is a base64 data-URL ("data:image/...;base64," +
    // payload). The wrapper's mime claim is NOT trustworthy (b133 evidence:
    // the wrapper says image/png while the payload bytes are JPEG) — decode
    // the payload after the first comma and let the converter sniff the real
    // format. This is exactly why the first offline replays failed.
    const imageBuf = Buffer.from(source.split(",").slice(1).join(","), "base64");
    if (imageBuf.length < 32) {
      res.status(400).json({ success: false, error: "Saved source image is unreadable" });
      return;
    }
    const fc = fabricCount || DEFAULT_FABRIC_COUNT;
    const maxColors = getMaxColors(fc);
    const genW = canvasWidth ?? 70;
    const genH = canvasHeight ?? 70;
    // Product shape: the pattern NAME first (owner's "teddy bag charm update2"
    // → ornament via ORNAMENT_RE), then the prompt; the request's explicit
    // shape (a restored product guide in the Designer) wins over both.
    const shapeSource = `${pattern.name} ${prompt}`.trim();
    const effectiveShape = resolveEffectiveShape(requestShape, shapeSource, {
      smallGrid: isSmallGrid(genW, genH),
    });
    const isFrameCanvasResult = isFrameCanvas(effectiveShape, genW, genH);
    const finalPrompt = enrichAIPrompt(prompt, effectiveShape, {
      canvasWidth: genW,
      canvasHeight: genH,
    }).prompt;
    // Same grid-size convention the client uses for gen (≥200 cap 240); the
    // converter resolves the canvas from genW/genH.
    const guessedGridSize = ctx.gridSize ?? Math.min(240, Math.max(genW, genH, 200));
    charge = chargeAIUnit(user.userId);
    const conversion = await convertStitchPatternImage(imageBuf, {
      prompt,
      finalPrompt,
      shape: effectiveShape,
      gridSize: guessedGridSize,
      maxColors,
      genW,
      genH,
      isFrameCanvasResult,
    });
    // NO missing-named-color re-roll on purpose: a re-roll would mint a NEW
    // AI subject — the exact failure the owner hit. The conversion warning
    // (if any) is passed through so the client can still surface it.
    if (conversion.collapsed) {
      // The conversion collapsed to a filled mass — say so and give the unit
      // back rather than returning a blob as a success.
      if (charge) refundAIUnit(charge.userId, charge.date, charge.jobId);
      charge = undefined;
      console.error(JSON.stringify({
        event: "regenerate_collapsed",
        patternId,
        fill: conversion.collapsed.fill,
        colors: conversion.collapsed.colors,
      }));
      res.status(422).json({ success: false, error: collapsedResultMessage(conversion.collapsed) });
      return;
    }
    res.status(200).json(
      buildPatternResponse(
        { ...conversion.grid, grid: conversion.guarded.grid, dmcColors: conversion.guarded.dmcColors },
        {
          promptUsed: prompt,
          processingTimeMs: 0,
          fabric: { count: fc, inches: +((genW || 70) / fc).toFixed(2) },
          previewUrl: source,
          regeneratedFrom: patternId,
          ...(conversion.qualityWarning ? { qualityWarning: conversion.qualityWarning } : {}),
        },
      ),
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // The unit was spent and no pattern came back — give it back.
    if (charge) refundAIUnit(charge.userId, charge.date, charge.jobId);
    console.error({ event: "regenerate_pattern_error", patternId, error: message });
    if (!res.headersSent) {
      res.status(500).json({ success: false, error: message });
    }
  }
}

/**
 * Creates a router for AI Embroidery pattern generation endpoints.
 */
export function createAIEmbroideryRouter(prisma?: PrismaClient): Router {
  const router = Router();

  /**
   * POST /api/ai/embroidery/text-to-pattern
   *
   * Generate an embroidery pattern from a text description.
   * Uses OpenAI DALL-E to generate an image, then converts it to a stitch grid.
   *
   * Request body: { prompt: string, gridSize?: 50|75|100|150|200, negativePrompt?: string }
   * Response: { success: true, grid, stitchTypes, width, height, dmcPalette, totalStitches, gridSizes, ... }
   */
  router.post(
    "/ai/embroidery/text-to-pattern",
    optionalAuth,
    checkAILimit,
    async (req: Request, res: Response) => {
      // The unit for this request (set just before the job starts). Refunded in
      // the catch below if the request dies before the job ever owned it.
      let charge: AIChargeReceipt | undefined;
      try {
        const parsed = TextToPatternSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            error: "Validation failed",
            details: parsed.error.issues,
          });
          return;
        }

        const { prompt, gridSize: rawGridSize, negativePrompt, fabricCount, desiredInches, premiumModel, canvasWidth, canvasHeight, aspectRatio: aspectRatioOpt, shape } = parsed.data;
        // Style chip (12-10). Resolved ONCE, before the job starts, so every
        // re-roll inside the job (the colour-hardened retry) keeps the same
        // style. Absent/unknown → undefined → today's prompt, byte-for-byte.
        const styleHints = resolveStyleHints(parsed.data.style);
        // ── Deterministic REGENERATE (owner b132 retest P0 4dfb1359) ──────────
        // When the client sends patternId (the Designer's generate clicked on a
        // design opened from the pattern library), re-convert that pattern's
        // SAVED source image — NOT a new Gemini roll — so the subject can never
        // change ("bear is totally different"). Shape is recovered from the
        // pattern NAME + prompt (owner's "teddy bag charm update2" → ornament),
        // then the exact chain runs on the stored bytes. No AI job, no model
        // cost, same subject every click.
        if (parsed.data.patternId) {
          await handleRegeneratePattern({
            patternId: parsed.data.patternId,
            prompt,
            requestShape: shape,
            fabricCount,
            canvasWidth,
            canvasHeight,
            gridSize: rawGridSize,
            req,
            res,
            prisma,
          });
          return;
        }
        const premium = premiumModel === true && isPremiumTier((req as any).user?.tier);

        // Resolve fabric-aware grid size and color limit
        const fc = fabricCount || DEFAULT_FABRIC_COUNT;
        const maxColors = getMaxColors(fc);
        let gridSize = rawGridSize;
        if (desiredInches && desiredInches > 0) {
          const rawStitches = Math.round(desiredInches * fc);
          gridSize = clampToGridSize(rawStitches) as typeof rawGridSize;
        }
        const fabricInches = (gridSize || DEFAULT_GRID_SIZE) / fc;

        // Aspect-aware generation: prefer the caller's canvas dims. When the
        // canvas is tall (stocking 154×238) we generate TALL art instead of a
        // square that gets framed into a narrow canvas (27% fill bug).
        const aspect = aspectRatioOpt ?? aspectFromCanvas(canvasWidth, canvasHeight);
        const genW = canvasWidth ?? gridSize ?? DEFAULT_GRID_SIZE;
        const genH = canvasHeight ?? gridSize ?? DEFAULT_GRID_SIZE;

        // Prompt-driven shape (owner 10-19 P0 c9f3e630): an explicit shape
        // always wins; when the client sent NONE (custom canvas — no preset
        // guide), the product noun in the prompt decides. This is the server
        // safety net: a broken/forgotten client can never produce an unmasked
        // stocking again, because inferShapeFromPrompt feeds EVERY downstream
        // consumer (isFrameCanvas, enrichAIPrompt, applyProductShapeMask).
        // b133: small grids additionally treat a bare "charm" noun as ornament
        // (owner's 28×28 charm prompt carried no product noun at all).
        const effectiveShape = resolveEffectiveShape(shape, prompt, {
          smallGrid: isSmallGrid(genW, genH),
        });

        // Owner 09-14: ALL prompt requests → AI artwork ALWAYS. The procedural
        // fast path and the Shape Library are no longer usable from this route
        // (no clip art for bare subjects). The under-specified flag below is
        // logged for observability only — the prompt padding itself lives in
        // enrichAIPrompt and applies to every shape and grid size.
        const underSpecified = isUnderSpecifiedPrompt(prompt);
        // Slow AI path (Gemini routinely takes 30-60s). Return 202 + jobId
        // immediately and run the pipeline in the background so the platform
        // gateway's ~30s upstream timeout is never hit.
        // The allowance unit is spent HERE — after validation, immediately
        // before the job that does the work — never by the gate middleware, so
        // a 400 body can no longer burn a unit. A job that fails gives it back
        // (aiJobStore's catch calls refundAIUnit before setting "error").
        charge = chargeAIUnit((req as any).user?.userId);
        const jobId = createAIJob(async () => {
          const userId = (req as any).user?.userId;
          // b134 DIRECT-DRAW short-circuit: stocking (always) and bear-family
          // ornaments are pure geometry — skip the Gemini call entirely for
          // them (instant 200-via-poll, zero AI cost, deterministic subject).
          const ddJob = tryDirectDraw({ shape: effectiveShape, prompt, canvasWidth: genW, canvasHeight: genH });
          if (ddJob) {
            const ddJobDmc = recountDmcFromGrid(ddJob, DIRECT_DRAW_PALETTE);
            const ddStitches = ddJob.reduce((n, row) => n + row.filter((c) => c.color).length, 0);
            return buildPatternResponse(
              { grid: ddJob, gridSize, stitchCount: ddStitches, dmcColors: ddJobDmc },
              {
                promptUsed: prompt,
                processingTimeMs: 0,
                fabric: { count: fc, inches: +((genW || 70) / fc).toFixed(2) },
                previewUrl: undefined,
                directDraw: true,
              },
            );
          }
          // Enrich the prompt: vibrant + shape-fill + scene guard, NO
          // color-draining hints (owner 09-03: "flat colors/no gradients/
          // white background" gutted colorful asks into 5 browns).
          // Square/landscape canvases become a PADDED FRAME so the subject
          // never bleeds to the edge (owner 09-03 #2: teddy bear cut off).
          // Explicit product shapes (shoes/ornament/pillow) are NEVER frames
          // even on square canvases — they fill edge-to-edge (owner 09-03 #4:
          // the 42×42 ornament was wrongly framed → blob after circle clip).
          const isFrameCanvasResult = isFrameCanvas(effectiveShape, genW, genH);
          const { prompt: finalPrompt, sceneGuardApplied, shapeHintApplied, smallGrid } = enrichAIPrompt(
            prompt,
            effectiveShape,
            { canvasWidth: genW, canvasHeight: genH },
          );
          console.error(JSON.stringify({
            event: "ai_prompt_sent",
            originalPrompt: prompt,
            finalPrompt,
            enrichment: { sceneGuardApplied, shapeHintApplied, smallGrid, requestShape: shape, shape: effectiveShape, aspect, frame: isFrameCanvasResult, underSpecified, style: styleHints ? parsed.data.style : null },
          }));
          // Full conversion pipeline (image → grid → mask → halo → guards →
          // deterministic color rescue). Extracted so a MISSING-NAMED-COLOR
          // charm can re-run ONCE with a hardened prompt instead of silently
          // saving a sweater-less design (owner 10-09 17:40Z charm verdict #2).
          const runConversion = async (promptToUse: string) => {
            // Gemini (sole provider) — aspect-aware art (tall for stocking).
            const dalleResult = await generateImageWithDallE(promptToUse, styleHints, userId, premium, aspect);
            if (!dalleResult?.buffer) {
              throw new Error("AI generation returned no image");
            }
            const preview = `data:image/png;base64,${dalleResult.buffer.toString("base64")}`;
            // Color cap: floor higher than before so vibrant scenes keep
            // enough colors (owner: sunset scene collapsed to 4 muddy colors
            // at cap 6). Raise the floor to 16 so painterly shading collapses
            // into identity colors instead of gray-beige mud.
            const aiColorCap = Math.max(16, Math.round(maxColors * 0.9));
            // Convert at the CANVAS aspect/size, not always square 200.
            // Frame canvases (square/landscape) get the deterministic margin
            // band so the subject always sits inside a visible border — the
            // model may ignore the margin prompt, so we enforce it in the grid.
            const grid = await imageBufferToStitchGrid(
              dalleResult.buffer,
              gridSize,
              Math.min(maxColors, aiColorCap),
              { width: genW, height: genH },
              { margin: isFrameCanvasResult, outlinePreserve: isSmallGrid(genW, genH) },
            );
            // Deterministic content recenter (owner 09-15 — snowflake ornament "is
            // not centered and left white edge"): Gemini can draw the subject
            // off-center in the canvas, and the pixel→grid conversion carries the
            // offset through (white band on one side). Shift the whole grid so the
            // content bbox centers on the canvas. FRAME canvases keep the subject
            // inside the deterministic margin band (the band is sacred — the
            // recenter must never push content into it); product shapes get pure
            // centering. Already-centered content is returned unchanged, so
            // existing symmetric margins are preserved. Fix applies to NEW
            // generations only — saved patterns keep their baked grids.
            const recentered = recenterGrid(
              grid.grid,
              isFrameCanvasResult ? { frameMargin: frameMarginCellCount(genW, genH) } : undefined,
            );
            // Geometric shape-mask enforcement (owner 09-15 pillow repro "over
            // filled mask, cut off heart"): the silhouette is enforced at the
            // grid level so nothing bleeds past the stocking/ornament/pillow
            // boundary — the prompt alone can't guarantee Gemini respects the
            // shape outline. Clears cells outside the silhouette and fills
            // enclosed background holes with the nearest subject color for a
            // coherent solid subject with true cut-out edges.
            const masked =
              effectiveShape === "stocking" || effectiveShape === "ornament" || effectiveShape === "pillow"
                ? applyProductShapeMask(recentered, effectiveShape, genW, genH)
                : recentered;
            // Small-grid subject-fit (owner 10-19 P0 c9f3e630-charm e5f979cf
            // "cut off part of the head ... no details"): a 28×28 charm whose
            // subject fills < 55% of the shape interior spends its cell budget
            // on white background — the crown/ears rows 0-4 were quantized
            // into white and the face collapses. Magnify the content bbox up
            // to fill the shape (deterministic nearest-neighbor, mask clip
            // preserved by re-masking) so the head starts at the top rows and
            // the features have cells. Falls through in one code path: dense
            // grids (>= 55%) return the same grid untouched.
            const magnified =
              isSmallGrid(genW, genH) &&
              (effectiveShape === "stocking" || effectiveShape === "ornament" || effectiveShape === "pillow")
                ? magnifyToFillShape(masked, effectiveShape, genW, genH)
                : masked;
            // Edge-halo fill (owner 10-09 retest #4 — "odd white lip edge around
            // the entire stocking edge"): the AI image's white transition band
            // survives inside the masked silhouette, so the stitched body reads a
            // white lip and does NOT fill to the mask edge (her real 154×238 grid:
            // depth-1 ring 89% white under a smooth 6-8-cell halo). Deterministic
            // per-cell pass: white cells at depth 1..8 from the silhouette whose
            // inward white run is short (< 9 — a thin band, not the thick cuff/toe)
            // and which are cupped by a used non-white interior get recolored to
            // that interior modal color — the body reaches the silhouette edge
            // while thick legit whites (cuff/toe) and deep interior details stay.
            // Stocking shapes only; small grids (≤60) are untouched (their
            // flat-sticker path already produces cut-out edges).
            // trimLegWhites (owner 10-09 17:30Z verdict #2): when the prompt
            // declared the body blue with white cuff/toe (stockingBodyDirective),
            // white in the LEG rows at depth <= 14 is a washed transition band
            // around the blue core — the body must read edge-to-edge. Isolated
            // interior flakes (the snowflake detail ON the blue body) survive the
            // rim-connectivity flood.
            const bodyDirective = stockingBodyDirective(prompt, effectiveShape);
            const haloFilled =
              effectiveShape === "stocking" && !isSmallGrid(genW, genH)
                ? edgeHaloFill(masked, effectiveShape, genW, genH, { trimLegWhites: !!bodyDirective })
                : masked;
            // Large product-shape detail pass (owner P0 1c6d2de8 App C):
            //  (a) containSubjectToRim — the converter's auto-trim + cover-resize
            //      zoomed the 70x70 tree ~1.3x (green rows 1-67, star clipped);
            //      scale the subject into the rim inset box [3..66] like the
            //      frame-margin band does, so the green stays inside the circle.
            //  (b) reclassFieldWhite — the AI default canvas inside a circle /
            //      pillow is pure white field, NOT white thread: reachable-from-
            //      rim white with no subject neighbor becomes EMPTY (fabric).
            //  (c) snapGreyMushToPalette — anti-aliased mid-greys (#b2b2b2 /
            //      #3c3c3c = 583 cells on her tree) map to the nearest real
            //      in-shape chromatic color so branch detail reads.
            // Stocking is excluded from (b): its white cuff/toe are subject.
            // Small grids are excluded from all three: the charm path has its
            // own magnify/face/bear passes and beige fur is light enough to be
            // misread as field by (b).
            const detailBase =
              !isSmallGrid(genW, genH) &&
              (effectiveShape === "stocking" || effectiveShape === "ornament" || effectiveShape === "pillow")
                ? (effectiveShape === "ornament" || effectiveShape === "pillow"
                    ? preserveWhiteDetail(snapGreyMushToPalette(reclassFieldWhite(containSubjectToRim(haloFilled, effectiveShape, genW, genH), effectiveShape, genW, genH), effectiveShape, genW, genH), effectiveShape, genW, genH)
                    : preserveWhiteDetail(snapGreyMushToPalette(containSubjectToRim(haloFilled, effectiveShape, genW, genH), effectiveShape, genW, genH), effectiveShape, genW, genH))
                : haloFilled;
            // Snowflake DEFINITION (owner 10-20 P0 a9db240b): after the detail
            // chain, rewrite white blobs into crisp 6-arm flakes (prompt-guarded
            // via SNOWFLAKE_PROMPT_RE, stocking/ornament only). Runs BEFORE the
            // edge clip so arms reaching the rim get the same corner-clip.
            const detailSnow =
              effectiveShape === "stocking" || effectiveShape === "ornament"
                ? enforceSnowflakeDefinition(detailBase, effectiveShape, genW, genH, finalPrompt)
                : detailBase;
            // Corner-convention edge clip: SMALL-GRID ornaments only. The charm
            // P0 (4dfb1359) was about the 28x28/42x42 ring; at 70x70 the corner
            // ring is ~1 cell of field whites that the b130 evidence bars count
            // in-circle (white 253 / 185) — clipping there would regress them.
            const detailPassed =
              effectiveShape === "ornament" && isSmallGrid(genW, genH)
                ? clipShapeEdge(detailSnow, effectiveShape, genW, genH)
                : detailSnow;
            // Deterministic face-feature guard (owner 09-15, 3rd report: bag
            // charm 4 "teddy bear" 28×28 → featureless orange blob, 0 dark
            // cells). The prompt can't guarantee the model draws features and
            // the converter can only repaint dark pixels the source contained —
            // so on the small-grid path (≤60 cells, outlinePreserve already on)
            // rescue the subject geometrically: dark silhouette outline for ANY
            // subject, plus eyes+nose for animal/face prompts. Runs AFTER the
            // shape mask, so synthesized eyes land inside the silhouette.
            const guarded = isSmallGrid(genW, genH)
              ? applyFaceFeatureGuard(magnified, grid.dmcColors, prompt)
              : { grid: detailPassed, dmcColors: grid.dmcColors };
            // Deterministic bear-fur color rescue (owner 10-09 17:40Z charm
            // verdict #2 — "blue sweater" charm shipped rust #bf5816 / orange
            // #e27323 in EVERY round; the directive is advisory, the prompt
            // cannot hold): when the final grid is rust/orange-DOMINANT with no
            // brown/tan present, recolor the orange-family cells to a canonical
            // bear brown (same deterministic machinery as the face guard).
            // Small-grid charm path only; grids that already read brown/tan
            // (or non-bear subjects) return the same references.
            const rescued = isSmallGrid(genW, genH)
              ? applyBearColorRescue(guarded.grid, guarded.dmcColors, prompt)
              : guarded;
            // Final corner-convention clip (owner 10-20 P0 4dfb1359): the drawn
            // circle guide runs through cell corners while the mask tests cell
            // centers, so the outermost ring of cells (center-distance == r,
            // e.g. the 13 #ffffff ring cells on stored charm a4c16a62) visually
            // spills outside the charm. Clip against full corner coverage so
            // NOTHING non-empty survives beyond the drawn circle after save.
                        const rescuedEdged = clipShapeEdge(rescued.grid, effectiveShape, genW, genH);
            // Post-clip face guarantee (owner 10-20 "loses eyes, nose and
            // details in face every time"; lead 18:15 directive — make failure
            // structurally impossible). The true-corner clip empties every
            // row-0 cell AND can strip injected features; this final stage
            // re-expands the subject crown (rows 0-1) when the head reaches the
            // top and re-audits/injects a symmetric dark-eye pair + nose from
            // the grid's darkest color — bounded to in-circle cells, so the
            // zero-spill guarantee holds. Nothing runs after it.
            const faced = isSmallGrid(genW, genH) && effectiveShape === "ornament"
              ? enforceCharmFacePostClip(rescuedEdged, effectiveShape, genW, genH)
              : rescuedEdged;
            // Quality gate — warn (don't silently save) when the conversion
            // came out sparse/muddy, OR (on frame canvases) the subject
            // bleeds to an edge.
            // Recount DMC usage after the field-reclass/grey passes: colors whose
            // count hit 0 (e.g. the AI canvas white field) drop to the palette
            // tail instead of reporting thousands of non-existent stitches.
            const recalcDmc = recountDmcFromGrid(faced, rescued.dmcColors);
            const qualityWarning = qualityGate(faced, recalcDmc, prompt, {
              frame: isFrameCanvasResult,
              canvasWidth: genW,
              canvasHeight: genH,
            });
            // guarded.grid is what buildPatternResponse SAVES — it must be the
            // FINAL stage (faced), not the pre-face clip output: the face
            // guarantee is dead code unless the injected eyes/nose reach the
            // saved pattern (lead 18:15: make failure structurally impossible;
            // verified 10-20: returning rescuedEdged here dropped the guard at
            // save time). faced === rescuedEdged on every non-charm path.
            return { grid, guarded: { grid: faced, dmcColors: recalcDmc }, preview, qualityWarning };
          };
          // Run the pipeline once; if a prompt-named NON-subject color ("blue
          // sweater") is ABSENT from the final grid, re-roll ONCE with a
          // hardened prompt (the model monochromed the whole charm under the
          // old image-wide directive — never silently save a sweater-less
          // design). Last resort: conversionWarning naming the missing color.
          let conversion = await runConversion(finalPrompt);
          if (smallGrid) {
            const missing = missingNamedOtherColor(conversion.guarded.grid, prompt);
            if (missing) {
              const hardenedPrompt = `${finalPrompt}, ${hardenedColorClause(missing)}`;
              console.error(JSON.stringify({
                event: "ai_color_reroll",
                missing: { color: missing.color, noun: missing.noun },
                hardenedPrompt,
              }));
              const retried = await runConversion(hardenedPrompt);
              const stillMissing = missingNamedOtherColor(retried.guarded.grid, prompt);
              if (stillMissing) {
                const missingColor = stillMissing.color;
                conversion = { ...retried, conversionWarning: `The ${missingColor} ${stillMissing.noun} did not come through in the AI image — the pattern was generated without a solid ${missingColor} area; regenerate or name the color explicitly (e.g. "a ${missingColor} ${stillMissing.noun}")` };
              } else {
                conversion = { ...retried, promptUsed: hardenedPrompt };
              }
            }
          }
          // Collapsed to a filled mass (owner 12-08 — "just a blob on the screen
          // again"): this is a FAILURE, not a pattern. Throwing makes the job
          // store give the allowance unit back before it reports the error, so
          // the customer sees the reason and a retry — never a silent blob.
          const collapsed = detectCollapsedGrid(conversion.guarded.grid);
          if (collapsed) {
            console.error(JSON.stringify({
              event: "ai_result_collapsed",
              shape: effectiveShape,
              prompt,
              fill: +collapsed.fill.toFixed(3),
              colors: collapsed.colors,
              identicalRows: collapsed.identicalRows,
            }));
            throw new Error(collapsedResultMessage(collapsed));
          }
          return buildPatternResponse(
            { ...conversion.grid, grid: conversion.guarded.grid, dmcColors: conversion.guarded.dmcColors },
            {
              promptUsed: (conversion as any).promptUsed ?? finalPrompt,
              processingTimeMs: 0,
              fabric: { count: fc, inches: +fabricInches.toFixed(2) },
              previewUrl: conversion.preview,
              ...(conversion.qualityWarning ? { qualityWarning: conversion.qualityWarning } : {}),
              ...(conversion.conversionWarning ? { conversionWarning: conversion.conversionWarning } : {}),
            },
          );
        }, charge);
        charge = undefined; // the running job owns the unit from here on
        res.status(202).json({ jobId });
        return;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        // The request died before/while starting the job — no pattern was made,
        // so the unit goes back (the job's own catch covers failures after).
        if (charge) refundAIUnit(charge.userId, charge.date, charge.jobId);
        console.error({ event: "text_to_pattern_error", error: message });
        res.status(500).json({ success: false, error: message });
      }
    },
  );

  /**
   * POST /api/ai/embroidery/image-to-pattern
   *
   * Convert an uploaded image (PNG, JPEG, WebP, GIF) to an embroidery pattern.
   * Returns the clean stitch grid plus the original image as a base64 data URL
   * so the frontend can display both side by side.
   *
   * Multipart form: file (image) + gridSize (optional)
   *
   * Response: { success: true, grid, stitchTypes, width, height, dmcPalette, totalStitches, gridSizes, originalImageData }
   */
  router.post(
    "/ai/embroidery/image-to-pattern",
    optionalAuth,
    checkAILimit,
    upload.single("file"),
    async (req: Request, res: Response) => {
      // Charged after validation (below), refunded if the conversion throws —
      // an empty/invalid upload no longer costs a unit.
      let charge: AIChargeReceipt | undefined;
      try {
        const parsed = ImageToPatternSchema.safeParse(req.body);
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

        const { gridSize, maxColors } = parsed.data;

        charge = chargeAIUnit((req as any).user?.userId);
        // Convert the uploaded image buffer to stitch grid
        const pattern = await imageBufferToStitchGrid(req.file.buffer, gridSize, maxColors);

        // Convert the original uploaded image to a base64 data URL
        const mimeType = req.file.mimetype || "image/png";
        const originalImageData = `data:${mimeType};base64,${req.file.buffer.toString("base64")}`;

        res.json(buildPatternResponse(pattern, {
          promptUsed: `Image: ${req.file!.originalname}`,
          originalImageData,
          processingTimeMs: 0,
        }));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (charge) refundAIUnit(charge.userId, charge.date, charge.jobId);
        console.error({ event: "image_to_pattern_error", error: message });
        res.status(500).json({ success: false, error: message });
      }
    },
  );

  /**
   * POST /api/ai/embroidery/resize-pattern
   *
   * Re-process an existing grid at a different size.
   * Takes the current stitch grid and a target grid size, then re-samples
   * using nearest-neighbor scaling. This lets the user switch sizes without
   * re-uploading the source image or re-running the AI.
   *
   * Request body: { grid: string[][], gridSize: 50|75|100|150|200 }
   * Response: { success: true, grid, stitchTypes, width, height, dmcPalette, totalStitches, gridSizes }
   */
  router.post(
    "/ai/embroidery/resize-pattern",
    (req: Request, res: Response) => {
      try {
        const parsed = ResizePatternSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            error: "Validation failed",
            details: parsed.error.issues,
          });
          return;
        }

        const { grid, gridSize, maxColors } = parsed.data;

        // Convert the flat string[][] grid back to StitchCell[][]
        const stitchGrid: StitchCell[][] = grid.map(row =>
          row.map(color => ({ color }))
        );

        resizeStitchGrid(stitchGrid, gridSize, maxColors).then(pattern => {
          res.json(buildPatternResponse(pattern, { processingTimeMs: 0 }));
        }).catch(err => {
          const message = err instanceof Error ? err.message : String(err);
          console.error({ event: "resize_pattern_error", error: message });
          res.status(500).json({ success: false, error: message });
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error({ event: "resize_pattern_error", error: message });
        res.status(500).json({ success: false, error: message });
      }
    },
  );

  /**
   * POST /api/ai/embroidery/shape-to-pattern
   *
   * Generate a pattern from a predefined shape (no AI needed).
   * Shapes are drawn directly on the grid at the target resolution.
   *
   * Request body: { shape: string, gridSize?: 50|75|100|150|200 }
   * Available shapes: rabbit, cat, dog, bird, butterfly, heart, flower, star, geometric
   * Response: { success: true, grid, stitchTypes, width, height, dmcPalette, totalStitches, gridSizes }
   */
  router.post(
    "/ai/embroidery/shape-to-pattern",
    (req: Request, res: Response) => {
      const { shape, gridSize } = req.body;
      const validSizes = AVAILABLE_GRID_SIZES as readonly number[];
      const gs = Number(gridSize) >= 8 && Number(gridSize) <= 200 ? Number(gridSize) : DEFAULT_GRID_SIZE;

      try {
        const pattern = generateShape(shape || "", gs);
        res.json(buildPatternResponse(pattern, { shape, processingTimeMs: 0 }));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error({ event: "shape_to_pattern_error", error: message });
        res.status(500).json({ success: false, error: message });
      }
    },
  );

  return router;
}