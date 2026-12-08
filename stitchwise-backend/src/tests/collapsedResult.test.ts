/**
 * A result that collapsed to a filled mass must be reported as a FAILURE
 * (owner 12-08: "i tried to generate a simple bag charge of a snowflake on my
 * phone. Disaster. Just a blob on the screen again."). Until now the blob was
 * handed back looking like a success — the owner saw it and could not tell the
 * difference between that and a real pattern.
 *
 * The detector measures the SUBJECT (white/near-white is the fabric field) over
 * its own bounding box, and requires BOTH signals: near-total coverage AND
 * almost no colour variety. It must never fire on the designs this business
 * draws itself.
 */
import { describe, it, expect } from "@jest/globals";
import { detectCollapsedGrid, COLLAPSE_FILL } from "../domain/stitch/directDraw";
import { tryDirectDraw } from "../domain/stitch/directDraw";
import type { StitchCell } from "../domain/stitch/types";
import { collapsedResultMessage } from "../infrastructure/routes/aiEmbroidery";

const grid = (rows: string[][]): StitchCell[][] => rows.map((r) => r.map((color) => ({ color })));

/** The repro's shape: the charm circle flooded with two blues + a dark blob. */
function floodedCharm(n = 54): StitchCell[][] {
  const c0 = (n - 1) / 2;
  const out: StitchCell[][] = [];
  for (let r = 0; r < n; r++) {
    const row: StitchCell[] = [];
    for (let c = 0; c < n; c++) {
      const dx = c - c0;
      const dy = r - c0;
      const d = Math.sqrt(dx * dx + dy * dy);
      let color = "";
      if (d <= 21.2) color = dy < 0 ? "#2e609d" : "#6c95c4";
      if (d <= 3) color = "#3c3c3c"; // the two small dark blobs near the centre
      row.push({ color });
    }
    out.push(row);
  }
  return out;
}

describe("detectCollapsedGrid — a filled mass is a FAILURE", () => {
  it("fires on the owner's repro: a charm circle flooded with a blue mass", () => {
    const report = detectCollapsedGrid(floodedCharm());
    expect(report).not.toBeNull();
    expect(report!.fill).toBeGreaterThanOrEqual(COLLAPSE_FILL);
    expect(report!.colors).toBeLessThanOrEqual(3);
  });

  it("fires on a plain block whose rows are all identical", () => {
    const block = grid(Array.from({ length: 20 }, () => Array.from({ length: 20 }, () => "#2e609d")));
    const report = detectCollapsedGrid(block);
    expect(report).not.toBeNull();
    expect(report!.identicalRows).toBe(true);
  });

  it("does NOT fire on the snowflake charm it now draws", () => {
    const g = tryDirectDraw({ shape: "ornament", prompt: "snowflake", canvasWidth: 54, canvasHeight: 54 })!;
    expect(detectCollapsedGrid(g)).toBeNull();
  });

  it("does NOT fire on the bear charm or the stocking", () => {
    expect(detectCollapsedGrid(tryDirectDraw({ shape: "ornament", prompt: "teddy bear", canvasWidth: 54, canvasHeight: 54 })!)).toBeNull();
    expect(detectCollapsedGrid(tryDirectDraw({ shape: "stocking", canvasWidth: 154, canvasHeight: 238 })!)).toBeNull();
  });

  it("does NOT fire on a simple two-colour design with white gaps", () => {
    // a navy heart outline on white — low colour count, but not a mass
    const n = 30;
    const out: StitchCell[][] = [];
    for (let r = 0; r < n; r++) {
      const row: StitchCell[] = [];
      for (let c = 0; c < n; c++) {
        const dx = (c - 14.5) / 12;
        const dy = (r - 12) / 12;
        const inside = Math.pow(dx * dx + dy * dy - 1, 3) - dx * dx * dy * dy * dy <= 0;
        row.push({ color: inside ? "#113b69" : "#ffffff" });
      }
      out.push(row);
    }
    expect(detectCollapsedGrid(out)).toBeNull();
  });

  it("stays quiet on an empty or tiny grid", () => {
    expect(detectCollapsedGrid([])).toBeNull();
    expect(detectCollapsedGrid(grid([["#2e609d", "#2e609d"], ["#2e609d", "#2e609d"]]))).toBeNull();
  });
});

describe("collapsedResultMessage — what the customer reads", () => {
  const msg = collapsedResultMessage({ reason: "", fill: 0.82, colors: 2, identicalRows: false });

  it("says it was not saved, that the unit came back, and offers a retry", () => {
    expect(msg).toMatch(/not saved/i);
    expect(msg).toMatch(/returned/i);
    expect(msg).toMatch(/try again/i);
  });

  it("never says AI or names a model (owner 11-25)", () => {
    expect(msg).not.toMatch(/\bAI\b/);
    expect(msg).not.toMatch(/gemini|openai|dall/i);
  });
});
