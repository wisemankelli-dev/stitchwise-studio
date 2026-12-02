import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { collageFlashTone, collageFlashClass, piecesMissingOutline } from '../pages/CollageStudio';

/**
 * Three defects in the Collage Studio PDF export (handleExportPdf):
 *  1. a piece with fewer than 3 outline points silently vanished from the overview
 *     and the cutting guide — the customer must be warned instead;
 *  2. "PDF export failed" rendered in the GREEN success colour, because the flash
 *     only went red for a message starting with "Save failed";
 *  3. no progress/disabled state while jsPDF builds, so the tap felt dead on a phone.
 */
describe('collage PDF export', () => {
  const src = readFileSync(resolve(__dirname, '../pages/CollageStudio.tsx'), 'utf8');

  it('turns a failed export red, not green', () => {
    expect(collageFlashTone('PDF export failed — nothing was downloaded. Please try again.')).toBe('error');
    expect(collageFlashTone('Save failed. Will retry with mock backend.')).toBe('error');
    expect(collageFlashClass[collageFlashTone('PDF export failed')]).toMatch(/red/);
  });

  it('keeps a real success green', () => {
    expect(collageFlashTone('PDF exported!')).toBe('success');
    expect(collageFlashTone('Saved "rooster"!')).toBe('success');
    expect(collageFlashClass[collageFlashTone('PDF exported!')]).toMatch(/green/);
  });

  it('flags a partial export (pieces with no outline) as a warning', () => {
    const msg = 'PDF exported — but pieces #3, #7 had no outline to draw, so they are missing from the overview and the cutting guide.';
    expect(collageFlashTone(msg)).toBe('warn');
    expect(collageFlashClass[collageFlashTone(msg)]).toMatch(/amber/);
  });

  it('names the piece numbers that cannot be drawn', () => {
    const piece = (outline: [number, number][]) => ({ piece: { outline } });
    const good: [number, number][] = [[0, 0], [1, 0], [1, 1]];
    expect(piecesMissingOutline([piece(good), piece(good)])).toEqual([]);
    expect(piecesMissingOutline([piece(good), piece([]), piece([[0, 0], [1, 1]])])).toEqual([2, 3]);
  });

  it('the export collects the missing pieces and warns instead of failing silently', () => {
    expect(src).toMatch(/const missingOutline = piecesMissingOutline\(pieces\);/);
    // page 1 carries the same warning on paper
    expect(src).toMatch(/no outline to draw, so/);
    // and the flash is a warning, not "PDF exported!"
    expect(src).toMatch(/if \(missingOutline\.length > 0\) \{/);
  });

  it('the flash tone decides the colour — the old "Save failed" prefix test is gone', () => {
    expect(src).not.toMatch(/startsWith\('Save failed'\)/);
    expect(src).toMatch(/collageFlashClass\[collageFlashTone\(saveMessage\)\]/);
  });

  it('the PDF button shows progress and cannot be tapped twice', () => {
    expect(src).toMatch(/disabled=\{pdfBusy\}/);
    expect(src).toMatch(/\{pdfBusy \? 'Building PDF…' : 'PDF'\}/);
    expect(src).toMatch(/if \(pdfBusyRef\.current\) return;/);
    expect(src).toMatch(/finally \{\s*pdfBusyRef\.current = false;\s*setPdfBusy\(false\);/);
  });
});
