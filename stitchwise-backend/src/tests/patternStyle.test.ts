/**
 * Designer style chips (owner 2026-12-10: "Style picker would be great").
 *
 * Four optional chips on the Create sheet — Botanical, Folk art, Geometric,
 * Outline — add ONE style sentence to the art prompt. The proof this file
 * carries:
 *   1. each of the four keys maps to its hint sentence;
 *   2. an unknown / absent / junk style is IGNORED (never an error);
 *   3. the assembled prompt for "apple" + botanical still carries
 *      EMBROIDERY_CHART_BRIEF's no-face clause — a chip can only ADD to the
 *      brief, never replace or weaken it;
 *   4. with no chip the prompt text is byte-identical to what the Designer sent
 *      before the chips existed.
 *
 * The two functions below are the whole style path: the route resolves the chip
 * once (resolveStyleHints) and the image service appends it (buildImagePrompt).
 * Neither sees the grid size or the shape — a 28×28 charm, a 154×238 stocking
 * and a 200×200 frame all assemble their style the same way, so the same
 * assertions hold for the 28×28 "apple" job that produced the cartoon face.
 */
import { describe, it, expect } from "@jest/globals";
import {
  PATTERN_STYLE_KEYS,
  PATTERN_STYLE_HINTS,
  resolveStyleHints,
  isPatternStyleKey,
} from "../infrastructure/services/patternStyle";
import {
  EMBROIDERY_CHART_BRIEF,
  buildImagePrompt,
} from "../infrastructure/services/openaiImageService";

/** What the model receives for `prompt` with the given chip selected. */
function assembledPrompt(prompt: string, style: unknown): string {
  return buildImagePrompt(prompt, resolveStyleHints(style));
}

describe("style chips → styleHints", () => {
  it("maps the four chips to their hint sentences", () => {
    expect(PATTERN_STYLE_KEYS).toEqual(["botanical", "folk", "geometric", "outline"]);

    const botanical = resolveStyleHints("botanical");
    expect(botanical).toContain(PATTERN_STYLE_HINTS.botanical);
    expect(botanical).toContain("leaves, vines, seed pods");

    expect(resolveStyleHints("folk")).toContain(
      "folk art style: hand-drawn folk motifs, repeating pattern, warm limited palette",
    );
    expect(resolveStyleHints("geometric")).toContain(
      "geometric style: angular, tessellating, modern shapes",
    );
    expect(resolveStyleHints("outline")).toContain(
      "outline style: line work with minimal fills, two or three colours",
    );

    // Every hint string carries the whole brief, because the image service
    // REPLACES its default style block with whatever it is handed.
    for (const key of PATTERN_STYLE_KEYS) {
      expect(resolveStyleHints(key)!.startsWith(EMBROIDERY_CHART_BRIEF)).toBe(true);
    }
    // Case/whitespace from a client is tolerated.
    expect(resolveStyleHints("  Botanical ")).toBe(botanical);
  });

  it("ignores an unknown or absent style instead of failing", () => {
    expect(resolveStyleHints("vaporwave")).toBeUndefined();
    expect(resolveStyleHints("")).toBeUndefined();
    expect(resolveStyleHints("   ")).toBeUndefined();
    expect(resolveStyleHints(undefined)).toBeUndefined();
    expect(resolveStyleHints(null)).toBeUndefined();
    expect(resolveStyleHints(42)).toBeUndefined();
    expect(resolveStyleHints({ style: "folk" })).toBeUndefined();
    // Prototype keys are not styles.
    expect(isPatternStyleKey("constructor")).toBe(false);
    expect(resolveStyleHints("constructor")).toBeUndefined();
    expect(resolveStyleHints("toString")).toBeUndefined();
  });

  it("keeps the no-face clause in the apple + botanical prompt (the 28×28 charm job)", () => {
    const prompt = assembledPrompt("apple", "botanical");

    // The brief survives the hint, verbatim...
    expect(prompt).toContain(EMBROIDERY_CHART_BRIEF);
    // ...including the clause that stops a face on an object (owner 12-10).
    expect(prompt).toContain("no face, no eyes, no mouth");
    expect(prompt).toContain("no cartoon character, no mascot, no anthropomorphic features");
    expect(prompt).toContain("flat solid colour blocks");
    // The chip's own sentence is there too.
    expect(prompt).toContain(PATTERN_STYLE_HINTS.botanical);
    // The brief comes FIRST and the style sentence after it, so a chip can
    // never override the brief.
    expect(prompt.indexOf(EMBROIDERY_CHART_BRIEF)).toBeLessThan(
      prompt.indexOf(PATTERN_STYLE_HINTS.botanical),
    );
    // And the customer's own words are still at the front.
    expect(prompt.startsWith("apple, ")).toBe(true);
  });

  it("no chip produces byte-identical prompt text to today's", () => {
    // Today's text: the prompt + the embroidery-chart brief, nothing else.
    const todays = `apple, ${EMBROIDERY_CHART_BRIEF}`;

    expect(assembledPrompt("apple", undefined)).toBe(todays);
    expect(assembledPrompt("apple", null)).toBe(todays);
    expect(assembledPrompt("apple", "")).toBe(todays);
    expect(assembledPrompt("apple", "vaporwave")).toBe(todays);
    // A request that never mentions a style is the same string again.
    expect(buildImagePrompt("apple")).toBe(todays);
  });
});
