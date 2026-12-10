/**
 * Designer style chips → `styleHints` (owner 2026-12-10: "Style picker would
 * be great").
 *
 * The four chips on the Create sheet are OPTIONAL. A chip adds one style
 * sentence to the art prompt; no chip must leave the prompt exactly as it is
 * today, so `resolveStyleHints` answers `undefined` for an absent or unknown
 * style and the image service falls back to its own default block.
 *
 * THE BRIEF ALWAYS WINS. `generateImageWithGemini` REPLACES its default style
 * block with whatever `styleHints` it is handed, so a bare style sentence would
 * silently drop EMBROIDERY_CHART_BRIEF — the flat colour blocks, the crisp
 * edges and the "no face, no eyes, no mouth, no cartoon character" clause. Every
 * hint string below is therefore the full brief followed by the style sentence:
 * a chip can only ever add to the brief, never weaken it, and no chip can
 * reintroduce a cartoon.
 */
import { EMBROIDERY_CHART_BRIEF } from "./openaiImageService";

/** The style sentence each chip adds. Keys are what the client sends. */
export const PATTERN_STYLE_HINTS = {
  botanical:
    "botanical style: leaves, vines, seed pods and field-guide natural forms worked into the design",
  folk: "folk art style: hand-drawn folk motifs, repeating pattern, warm limited palette",
  geometric: "geometric style: angular, tessellating, modern shapes",
  outline: "outline style: line work with minimal fills, two or three colours",
} as const;

export type PatternStyleKey = keyof typeof PATTERN_STYLE_HINTS;

/** The four keys, in the order the chips appear on the sheet. */
export const PATTERN_STYLE_KEYS = Object.keys(PATTERN_STYLE_HINTS) as PatternStyleKey[];

export function isPatternStyleKey(value: unknown): value is PatternStyleKey {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(PATTERN_STYLE_HINTS, value);
}

/**
 * `styleHints` for `generateImageWithDallE`, or `undefined` when the request
 * carried no usable style — in which case the prompt is byte-identical to a
 * request from before the chips existed.
 */
export function resolveStyleHints(style: unknown): string | undefined {
  const key = typeof style === "string" ? style.trim().toLowerCase() : "";
  if (!isPatternStyleKey(key)) return undefined;
  return `${EMBROIDERY_CHART_BRIEF}, ${PATTERN_STYLE_HINTS[key]}`;
}
