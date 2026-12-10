/**
 * Designer style chips (owner 2026-12-10: "Style picker would be great").
 *
 * The phone Create sheet carries four optional chips — Botanical, Folk art,
 * Geometric, Outline — between the describe box and the Create button. This
 * test pins the wiring the spec cares about on the client side: the chips are
 * there with none selected by default, a tap toggles (and a second tap clears),
 * and the chosen key travels on the generation request. No chip must send NO
 * style at all, so the backend keeps producing exactly today's prompt.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import { Designer } from '../pages/Designer';
import { api, type AIPatternResponse } from '../services/api';

const CHIPS = [
  ['botanical', 'Botanical'],
  ['folk', 'Folk art'],
  ['geometric', 'Geometric'],
  ['outline', 'Outline'],
] as const;

function stubPhone() {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: 390,
  });
}

const renderDesigner = () =>
  render(
    <BrowserRouter>
      <Designer />
    </BrowserRouter>,
  );

function aiResponse(size: number): AIPatternResponse {
  const grid: string[][] = Array.from({ length: size }, () => Array<string>(size).fill(''));
  grid[1][1] = '#e11d48';
  return {
    success: true,
    grid,
    stitchTypes: grid.map(row => row.map(() => 'cross')),
    width: size,
    height: size,
    dmcPalette: [{ code: 'MAN-1', name: '#e11d48', hex: '#e11d48', count: 1 }],
    totalStitches: 1,
    promptUsed: 'apple',
    processingTimeMs: 1,
    previewUrl: 'data:image/png;base64,QUlTQU1QTEU=',
  };
}

describe('Designer — style chips on the Create sheet', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    stubPhone();
  });

  it('shows the four chips between the describe box and the Create button, none selected', () => {
    renderDesigner();

    for (const [key, label] of CHIPS) {
      const chip = screen.getByTestId(`style-chip-${key}`);
      expect(chip.textContent).toBe(label);
      expect(chip.getAttribute('aria-pressed')).toBe('false');
      // Phone-sized tap target.
      expect(chip.className).toContain('min-h-[44px]');
    }

    const box = screen.getByLabelText('Design prompt');
    const firstChip = screen.getByTestId('style-chip-botanical');
    const create = screen.getByTestId('phone-generate');
    expect(box.compareDocumentPosition(firstChip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(firstChip.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // No "AI" in the customer-facing copy around the chips.
    expect(screen.getByTestId('phone-style-row').textContent).not.toMatch(/\bAI\b/);
  });

  it('a tap selects a chip, a second tap on the same chip clears it', () => {
    renderDesigner();
    const folk = screen.getByTestId('style-chip-folk');

    fireEvent.click(folk);
    expect(folk.getAttribute('aria-pressed')).toBe('true');
    // Selecting one chip does not select the others.
    expect(screen.getByTestId('style-chip-botanical').getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(screen.getByTestId('style-chip-geometric'));
    expect(folk.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('style-chip-geometric').getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByTestId('style-chip-geometric'));
    expect(screen.getByTestId('style-chip-geometric').getAttribute('aria-pressed')).toBe('false');
  });

  it('sends the chosen style with the generation request', async () => {
    const gen = vi.spyOn(api, 'generatePatternFromText').mockResolvedValue(aiResponse(28));
    renderDesigner();

    fireEvent.click(screen.getByTestId('style-chip-botanical'));
    fireEvent.change(screen.getByLabelText('Design prompt'), { target: { value: 'apple' } });
    fireEvent.click(screen.getByTestId('phone-generate'));

    await waitFor(() => expect(gen).toHaveBeenCalledTimes(1));
    expect(gen.mock.calls[0][0]).toBe('apple');
    expect(gen.mock.calls[0][1]?.style).toBe('botanical');
  });

  it('sends NO style when no chip is selected', async () => {
    const gen = vi.spyOn(api, 'generatePatternFromText').mockResolvedValue(aiResponse(28));
    renderDesigner();

    fireEvent.change(screen.getByLabelText('Design prompt'), { target: { value: 'apple' } });
    fireEvent.click(screen.getByTestId('phone-generate'));

    await waitFor(() => expect(gen).toHaveBeenCalledTimes(1));
    expect(gen.mock.calls[0][1]?.style).toBeUndefined();
  });
});
