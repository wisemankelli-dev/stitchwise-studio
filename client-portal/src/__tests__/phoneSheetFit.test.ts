/**
 * Owner bug 12-10: "new bag charm save. Cut off half the pattern."
 *
 * On a 390×844 phone the canvas stage runs from the toolbar (y=96) down to the
 * bottom bar (y=784) — 688 px tall. The Create sheet is `fixed` to the viewport
 * bottom with `max-h-[62dvh]`, so it lies OVER the lower part of the stage and
 * its top edge sits at y=321. Only the 225 px strip between them is visible.
 *
 * The load handler used to fit a loaded pattern to `canvasRef.clientHeight`
 * (688), so a 54×54 charm was drawn ~608 px tall with its bottom two-thirds
 * hidden under the sheet. These tests pin the helper that clips the stage to
 * the sheet, and pin the wiring that makes Designer.tsx use it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fitZoomFor, visibleStageFor } from '../pages/Designer';

// A real iPhone-ish phone viewport, measured in the bug report.
const PHONE = {
  stage: { top: 96, bottom: 784, width: 390 }, // clientHeight 688
  sheetTop: 321, // 844 − 62dvh(523)
};

const CHARM = 54; // the saved 54×54 bag charm

describe('visibleStageFor — the strip of the stage the sheet does not cover', () => {
  it('clips the stage at the sheet top when the sheet is open', () => {
    const box = visibleStageFor(PHONE.stage, PHONE.sheetTop);
    expect(box.height).toBe(225); // 321 − 96, not the 688 clientHeight
    expect(box.width).toBe(390);
  });

  it('uses the whole stage when no sheet is open', () => {
    expect(visibleStageFor(PHONE.stage, null).height).toBe(688);
  });

  it('never goes negative when the sheet covers the whole stage', () => {
    expect(visibleStageFor(PHONE.stage, 40).height).toBe(0);
    expect(visibleStageFor(PHONE.stage, 900).height).toBe(688);
  });
});

describe('fitting the loaded 54×54 charm to the visible strip', () => {
  it('the whole charm fits above the sheet (and the old clientHeight fit did not)', () => {
    const { width, height } = visibleStageFor(PHONE.stage, PHONE.sheetTop);
    const z = fitZoomFor(CHARM, CHARM, Math.max(120, width - 16), Math.max(120, height - 16));

    // the pattern's drawn height fits inside the visible 225 px strip
    expect(CHARM * 12 * z).toBeLessThanOrEqual(225 - 16);
    expect(CHARM * 12 * z).toBeLessThanOrEqual(209);
    // ~0.31, not the ~0.94 the full 688 px stage produced
    expect(z).toBeGreaterThan(0.25);
    expect(z).toBeLessThan(0.4);

    // the bug: fitting to the stage's own height drew it far taller than the strip
    const oldZ = fitZoomFor(CHARM, CHARM, Math.max(120, 390 - 48), Math.max(120, 688 - 48));
    expect(CHARM * 12 * oldZ).toBeGreaterThan(225);
  });

  it('a taller sheet (top edge higher up) leaves a smaller but usable fit', () => {
    const roomy = visibleStageFor(PHONE.stage, PHONE.sheetTop); // 225 px strip
    const tall = visibleStageFor(PHONE.stage, 200); // 104 px strip
    expect(tall.height).toBe(104);
    const zRoomy = fitZoomFor(CHARM, CHARM, roomy.width - 16, roomy.height - 16);
    const zTall = fitZoomFor(CHARM, CHARM, tall.width - 16, tall.height - 16);
    expect(zTall).toBeLessThan(zRoomy);
    expect(zTall).toBeGreaterThanOrEqual(0.15); // never below the floor
  });
});

// ── Wiring: the component must actually use the helper ──────────────────────
const src = readFileSync(resolve(process.cwd(), 'src/pages/Designer.tsx'), 'utf8');

/** The component-body slice for one `const <name> = ...` declaration. */
function bodyOf(name: string): string {
  const start = src.indexOf(`const ${name} =`);
  expect(start).toBeGreaterThan(-1);
  const rest = src.slice(start);
  const end = rest.indexOf('\n  const ', 1);
  return end === -1 ? rest : rest.slice(0, end);
}

describe('Designer wiring — fit to the visible strip, not the stage height', () => {
  it('measures the stage against the sheet top', () => {
    const body = bodyOf('fitZoomToVisibleStage');
    expect(body).toContain('getBoundingClientRect');
    expect(body).toContain('[data-testid="phone-bottom-sheet"]');
    expect(body).toContain('visibleStageFor(');
    expect(body).toContain('fitZoomFor(');
  });

  it('the load handler fits the loaded pattern to the visible strip', () => {
    const body = bodyOf('handleLoadPattern');
    expect(body).toContain('fitZoomToVisibleStage(width, height)');
    // the old fit measured the stage's own (sheet-covered) height
    expect(body).not.toContain('clientHeight');
  });

  it('the phone fit effect uses the visible strip and re-fits when the sheet opens or closes', () => {
    const start = src.indexOf('// Phone: open framed.');
    expect(start).toBeGreaterThan(-1);
    const effect = src.slice(start, start + 900);
    expect(effect).toContain('fitZoomToVisibleStage(gridWidth, gridHeight)');
    expect(effect).not.toContain('el.clientHeight');
    // the sheet's open/closed state is a dependency, so its size change re-fits
    expect(effect).toContain('phoneSheet');
  });
});
