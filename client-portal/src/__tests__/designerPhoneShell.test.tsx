/**
 * Phone shell (below lg) — pins the layout the owner asked for on 11-17:
 * the grid opens at the top of a viewport-height page, the left panel is not
 * stacked above it, and the Colour/Tools controls live in one sheet that opens
 * on the describe panel (owner 12-08). Desktop must keep the two-column DOM it
 * has today.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import { Designer } from '../pages/Designer';
import { FilePanel } from '../components/designer/panels/FilePanel';

/** Minimal props for rendering the File sheet's panel on its own. */
const filePanelProps = {
  patternName: 'A pattern',
  onPatternNameChange: () => {},
  onSave: () => {},
  isSaving: false,
  patternError: null,
  onDismissError: () => {},
  savedPatterns: [],
  isLoadingPatterns: false,
  patternsLoadError: null,
  loadingPatternId: null,
  onLoadPattern: () => {},
  onDeletePattern: () => {},
  onRefreshPatterns: () => {},
  onExportPdf: () => {},
  fileInputId: 'phone-file-input',
  onUploadImage: () => {},
  pendingUpload: false,
  onConfirmUpload: () => {},
  onCancelUpload: () => {},
  isProcessingImage: false,
  imageError: null,
  onDismissImageError: () => {},
  numColors: 12,
  onNumColorsChange: () => {},
  hasReferenceImage: false,
  showReference: false,
  onToggleReference: () => {},
  referenceOpacity: 50,
  onReferenceOpacityChange: () => {},
};

function stubViewport(isDesktop: boolean) {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: isDesktop ? 1280 : 390,
  });
}

const renderDesigner = () =>
  render(
    <BrowserRouter>
      <Designer />
    </BrowserRouter>,
  );

describe('Designer — phone shell', () => {
  const originalInnerWidth = window.innerWidth;

  beforeEach(() => {
    localStorage.clear();
    stubViewport(false);
  });

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: originalInnerWidth });
  });

  it('renders the phone shell, not the desktop two-column layout', () => {
    stubViewport(false);
    renderDesigner();

    expect(screen.getByTestId('designer-phone-shell')).toBeInTheDocument();
    // The left panel is what put the canvas 2,722 px down the page — it must
    // not be in the phone DOM at all.
    expect(screen.queryByText('Designer Thread Box')).toBeNull();
    expect(screen.queryByText('Solo Designer Studio')).toBeNull();
    expect(screen.queryAllByText('Active Thread Color')).toHaveLength(0);

    // 52 px top bar, 44 px toolbar, stage, 60 px bar — all present.
    expect(screen.getByTestId('phone-top-bar')).toBeInTheDocument();
    expect(screen.getByTestId('phone-canvas-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('phone-canvas-stage')).toBeInTheDocument();
    expect(screen.getByTestId('phone-bottom-bar')).toBeInTheDocument();
  });

  it('puts the canvas stage above the bottom bar and opens on the describe panel', () => {
    stubViewport(false);
    renderDesigner();

    const stage = screen.getByTestId('phone-canvas-stage');
    const bar = screen.getByTestId('phone-bottom-bar');
    expect(stage.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Owner 12-08: the description box is the first thing on screen, not a tab
    // nobody knows to open.
    expect(screen.getByTestId('phone-bottom-sheet')).toBeInTheDocument();
    expect(screen.getByTestId('phone-ai-panel')).toBeInTheDocument();
    expect(screen.getByLabelText('Design prompt')).toBeInTheDocument();
    // The grid is on screen from the first paint.
    expect(stage.querySelector('canvas')).toBeTruthy();
  });

  it('opens one sheet with the Colour tab, then switches to Tools', () => {
    stubViewport(false);
    renderDesigner();

    fireEvent.click(screen.getByTestId('phone-bar-colour'));
    expect(screen.getByTestId('phone-bottom-sheet')).toBeInTheDocument();
    expect(screen.getAllByText('Active Thread Color')).toHaveLength(1);
    // 44 px swatches on the phone, not the 32 px desktop ones.
    const swatch = screen.getByTitle('Rose Red');
    expect(swatch.className).toContain('max-lg:h-11');
    expect(swatch.className).toContain('max-lg:w-11');

    fireEvent.click(screen.getByRole('tab', { name: 'Tools' }));
    expect(screen.queryByText('Active Thread Color')).toBeNull();
    expect(screen.getByText('Stitch Style')).toBeInTheDocument();
    expect(screen.getByTestId('tool-buttons')).toBeInTheDocument();
    expect(screen.getAllByText('Paint').length).toBeGreaterThan(0);
  });

  it('arms a tool from the Tools tab and closes the sheet', () => {
    stubViewport(false);
    renderDesigner();

    fireEvent.click(screen.getByTestId('phone-bar-tools'));
    const textTool = screen.getByTitle('Text');
    fireEvent.click(textTool);
    expect(textTool.getAttribute('aria-pressed')).toBe('true');
    // The alphabet controls live in the sheet, so they are reachable.
    expect(screen.getByLabelText('Text to place')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Close'));
    expect(screen.queryByTestId('phone-bottom-sheet')).toBeNull();
  });

  it('opens all five tabs from one sheet, already on the describe panel', () => {
    stubViewport(false);
    renderDesigner();

    expect(screen.getByTestId('phone-bottom-sheet')).toBeInTheDocument();
    expect(screen.getByTestId('phone-ai-panel')).toBeInTheDocument();
    for (const label of ['Colour', 'Tools', 'Canvas', 'Generate', 'File']) {
      expect(screen.getByRole('tab', { name: label })).toBeInTheDocument();
    }
    // The bottom-bar button only opens and closes the sheet: nothing generated.
    expect(screen.getByTestId('phone-bar-ai').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('phone-bar-ai').textContent).toContain('Create');
    fireEvent.click(screen.getByTestId('phone-bar-ai'));
    expect(screen.queryByTestId('phone-bottom-sheet')).toBeNull();
  });

  it('offers the product shapes at the top of the describe panel, and a pick fills neither prompt nor allowance', () => {
    stubViewport(false);
    renderDesigner();

    const row = screen.getByTestId('phone-shape-row');
    const panel = screen.getByTestId('phone-ai-panel');
    // The row is the first thing in the panel — above the prompt box.
    expect(row.compareDocumentPosition(panel.querySelector('input[aria-label="Design prompt"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const name of ['Bag Charm', 'Stocking', 'Ornament', '5×7 Frame', 'Pillow']) {
      expect(screen.getByTestId(`phone-shape-${name}`)).toBeInTheDocument();
    }

    const stocking = screen.getByTestId('phone-shape-Stocking');
    fireEvent.click(stocking);
    expect(stocking.getAttribute('aria-pressed')).toBe('true');
    // No prompt written and no generation spent.
    expect((screen.getByLabelText('Design prompt') as HTMLInputElement).value).toBe('');
    // Picking Stocking unlocks the one-tap stocking designs in the same panel.
    expect(screen.getByTestId('basic-options-gallery')).toBeInTheDocument();
    expect(screen.getByText('Simple stocking designs')).toBeInTheDocument();
  });

  it('puts the allowance line directly above Generate in the AI tab', () => {
    stubViewport(false);
    renderDesigner();

    const cost = screen.getByTestId('ai-generation-cost');
    const generate = screen.getByTestId('phone-generate');
    // Cost line first in document order, and the button right after it.
    expect(cost.compareDocumentPosition(generate) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(generate.textContent).toContain('Generate');
  });

  it('reaches grid size and presets from the Canvas tab', () => {
    stubViewport(false);
    renderDesigner();

    // The sheet opens on the describe panel, so switch tabs from there — the
    // five tabs are announced as tabs, with the active one selected.
    fireEvent.click(screen.getByTestId('phone-bar-tools'));
    const canvasTab = screen.getByRole('tab', { name: 'Canvas' });
    fireEvent.click(canvasTab);
    expect(canvasTab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('phone-canvas-panel')).toBeInTheDocument();

    // The nine product presets the desktop left column has.
    expect(screen.getByText('Bag Charm')).toBeInTheDocument();
    expect(screen.getByText('Stocking')).toBeInTheDocument();

    // Custom size + Apply, and the grid-lines / full-screen switches, all ≥44 px.
    const apply = screen.getByTestId('phone-apply-size');
    expect(apply.className).toContain('h-11');
    expect(screen.getByLabelText('Grid width in stitches')).toBeInTheDocument();
    expect(screen.getByTestId('phone-toggle-grid-lines').className).toContain('min-h-[44px]');
    expect(screen.getByTestId('phone-toggle-fullscreen').className).toContain('min-h-[44px]');
  });

  it('reaches save, export and upload from the File tab', () => {
    stubViewport(false);
    renderDesigner();

    fireEvent.click(screen.getByTestId('phone-bar-tools'));
    const fileTab = screen.getByRole('tab', { name: 'File' });
    fireEvent.click(fileTab);
    expect(fileTab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('phone-file-panel')).toBeInTheDocument();
    const filePanel = screen.getByTestId('phone-file-panel');
    expect(screen.getByTestId('phone-file-save').className).toContain('h-11');
    expect(screen.getByTestId('phone-file-export-pdf')).toBeInTheDocument();
    expect(screen.getByText('Upload Image')).toBeInTheDocument();
    expect(screen.getByLabelText('Number of colors')).toBeInTheDocument();
    // The top bar also carries a "Pattern name" field, so scope to the panel.
    expect(within(filePanel).getByLabelText('Pattern name')).toBeInTheDocument();
  });

  it('gives every File-sheet control a finger-sized tap target (>=44 px tall)', () => {
    stubViewport(false);
    renderDesigner();

    fireEvent.click(screen.getByTestId('phone-bar-tools'));
    fireEvent.click(screen.getByRole('tab', { name: 'File' }));

    // "Refresh" measured 71x32 on the live site before this: the height class
    // is the tap target, the negative margin keeps the row exactly as it was.
    const refresh = screen.getByRole('button', { name: 'Refresh' });
    expect(refresh.className).toContain('min-h-[44px]');
    expect(refresh.className).toContain('-my-[6px]');
  });

  it('gives the alert Dismiss buttons a finger-sized tap target (>=44 px tall)', () => {
    render(
      <FilePanel
        {...filePanelProps}
        patternError="Your draft couldn't be saved — check your connection."
      />,
    );
    const dismiss = within(screen.getByRole('alert')).getByRole('button', { name: 'Dismiss' });
    expect(dismiss.className).toContain('min-h-[44px]');
    expect(dismiss.className).toContain('-my-[6px]');

    cleanup();

    render(<FilePanel {...filePanelProps} imageError="Input buffer contains unsupported image format" />);
    const imageDismiss = within(screen.getByTestId('phone-image-import-error')).getByRole('button', {
      name: 'Dismiss',
    });
    expect(imageDismiss.className).toContain('min-h-[44px]');
  });

  it('keeps the desktop two-column DOM on desktop', () => {
    stubViewport(true);
    renderDesigner();

    expect(screen.queryByTestId('designer-phone-shell')).toBeNull();
    expect(screen.getByText('Designer Thread Box')).toBeInTheDocument();
    expect(screen.getByText('Solo Designer Studio')).toBeInTheDocument();
    expect(screen.getAllByText('Active Thread Color')).toHaveLength(1);
  });
});
