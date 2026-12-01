import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { coerceCollageResult } from '../pages/CollageStudio';

/**
 * P0 12-01: on the live site, Convert to Collage on a colouring page returned
 * `{ success, data: { layers: [bg], regions: [], … } }` with no pieces. The page
 * stored the raw body as its result, `aiResult.layers` was undefined, and the
 * first `.length` read in the render blanked the whole app with
 * "TypeError: Cannot read properties of undefined (reading 'length')".
 *
 * These tests pin the two halves of the fix: the result reaching the page always
 * has real arrays, and the render never reads `aiResult.layers` directly.
 */
describe('collage result shape guard', () => {
  it('gives a wrapped/partial response empty arrays instead of undefined', () => {
    const raw = { success: true, data: { regions: [], gridSize: 32 } } as unknown as Parameters<typeof coerceCollageResult>[0];
    const safe = coerceCollageResult(raw);
    expect(safe).not.toBeNull();
    expect(safe!.layers).toEqual([]);
    expect(safe!.pieces).toBeUndefined();
    expect(safe!.totalLayers).toBe(0);
    expect(() => safe!.layers.length).not.toThrow();
  });

  it('keeps the background-only response a real array', () => {
    const bg = { id: 'bg', name: 'Base Fabric', color: '#ffffff', pattern: 'solid', x: 100, y: 100, width: 300, height: 300, rotation: 0, opacity: 1, zIndex: 0 };
    const safe = coerceCollageResult({ success: true, layers: [bg], canvasWidth: 500, canvasHeight: 500, processingTimeMs: 0, totalLayers: 1 });
    expect(safe!.layers).toHaveLength(1);
    expect(safe!.pieces).toBeUndefined();
  });

  it('returns null for a missing result so callers can bail out', () => {
    expect(coerceCollageResult(null)).toBeNull();
    expect(coerceCollageResult(undefined)).toBeNull();
  });

  it('the render reads the guarded array, never aiResult.layers directly', () => {
    const src = readFileSync(resolve(__dirname, '../pages/CollageStudio.tsx'), 'utf8');
    expect(src).toMatch(/const resultLayers = aiResult\?\.layers \?\? \[\];/);
    expect(src).not.toMatch(/aiResult\.layers\.length/);
    expect(src).not.toMatch(/aiResult\.layers\.filter/);
  });

  it('a result with nothing to apply leaves the canvas alone', () => {
    const src = readFileSync(resolve(__dirname, '../pages/CollageStudio.tsx'), 'utf8');
    expect(src).toMatch(/if \(result\.layers\.length === 0\) return;/);
  });

  it('the image convert path unwraps the backend envelope', () => {
    const src = readFileSync(resolve(__dirname, '../services/api.ts'), 'utf8');
    const imageFn = src.slice(src.indexOf('async generateCollageFromImage'));
    expect(imageFn).toMatch(/return this\.normalizeCollageResult\(await response\.json\(\), 'Uploaded image'\);/);
  });
});
