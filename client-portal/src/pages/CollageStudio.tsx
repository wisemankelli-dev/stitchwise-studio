import React, { useState, useCallback, useRef, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { api, FabricLayer, AICollageResponse, CollageProject, CollagePiece, PlacedCollagePiece } from '../services/api';
import { describeAiGenerationError, allowanceWasRefunded, refundedUnitNotice } from '../utils/aiGenerationErrors';
import { isCollageBackgroundPiece } from '../utils/collageBackground';
import html2canvas from 'html2canvas';
import {
  RotateCcw, ZoomIn, ZoomOut, Layers, Grid3X3,
  Palette, Scissors, Download, Save, Trash2, Plus,
  Flower2, Sparkles, UploadCloud, Loader2,
  Image, Play, CheckCircle2, AlertTriangle, RefreshCw,
  Copy, Eraser, Paintbrush, Pipette, FlipHorizontal, MousePointer2,
  FolderOpen, ChevronDown, FileText, Move, GripVertical
} from 'lucide-react';

type CollageTool = 'select' | 'mirror' | 'erase' | 'clone' | 'eyedropper' | 'paint';

const FABRIC_TEXTURES = [
  { id: 'solid', name: 'Solid Cotton', class: 'bg-current' },
  { id: 'linen', name: 'Linen Weave', class: 'bg-[repeating-linear-gradient(0deg,transparent,transparent_2px,currentColor_2px,currentColor_3px)]' },
  { id: 'polka', name: 'Polka Dot', class: 'bg-[radial-gradient(circle,currentColor_1px,transparent_1px)] bg-[length:6px_6px]' },
  { id: 'stripe', name: 'Striped', class: 'bg-[repeating-linear-gradient(90deg,transparent,transparent_4px,currentColor_4px,currentColor_5px)]' },
  { id: 'plaid', name: 'Plaid', class: 'bg-[repeating-linear-gradient(0deg,transparent,transparent_3px,currentColor_3px,currentColor_4px),repeating-linear-gradient(90deg,transparent,transparent_3px,currentColor_3px,currentColor_4px)]' },
];

const FABRIC_COLORS = [
  '#ffffff', '#fce7f3', '#fbcfe8', '#f9a8d4', '#f472b6',
  '#ec4899', '#db2777', '#86efac', '#fef3c7', '#bfdbfe',
  '#c4b5fd', '#fca5a5', '#d9f99d', '#fed7aa', '#e2e8f0',
];

const DEFAULT_LAYERS: FabricLayer[] = [
  { id: 'bg', name: 'Base Fabric', color: '#ffffff', pattern: 'solid', x: 100, y: 100, width: 300, height: 300, rotation: 0, opacity: 1, zIndex: 0 },
];

const CANVAS_WIDTH = 500;
const CANVAS_HEIGHT = 500;

/**
 * Coerce a generation response into a shape the page can always render.
 *
 * A convert can legitimately come back with no cut pieces at all (a colouring
 * page the tracer could not split), and a wrapped or partial response leaves
 * `layers` undefined. Reading `.length` on that undefined array is what blanked
 * the whole Collage Studio on the live site (P0 12-01), so every array is
 * normalised once, at the door, and no render path can crash on it.
 */
export const coerceCollageResult = (
  result: AICollageResponse | null | undefined,
): AICollageResponse | null => {
  if (!result || typeof result !== 'object') return null;
  const layers = Array.isArray(result.layers) ? result.layers : [];
  const pieces = Array.isArray(result.pieces) ? result.pieces : undefined;
  return {
    ...result,
    layers,
    pieces,
    totalLayers: typeof result.totalLayers === 'number' ? result.totalLayers : layers.length,
  };
};

/**
 * Tone of the Collage Studio flash message, and the classes that carry it.
 * A failure must never look like a success: the old check only reddened a message
 * starting with "Save failed", so "PDF export failed" showed in the green success
 * colour. Anything that reads as a failure is red, a partial result (pieces that
 * could not be drawn) is amber, everything else is the green success tone.
 */
export const collageFlashTone = (message: string | null | undefined): 'error' | 'warn' | 'success' => {
  if (!message) return 'success';
  if (/fail|error|unable|cannot|can't|couldn't|could not/i.test(message)) return 'error';
  if (/missing|skipped|no outline|left out|not drawn/i.test(message)) return 'warn';
  return 'success';
};

export const collageFlashClass: Record<'error' | 'warn' | 'success', string> = {
  error: 'bg-red-50 text-red-600',
  warn: 'bg-amber-50 text-amber-700',
  success: 'bg-green-50 text-green-600',
};

/** Piece numbers (1-based, matching the printed overview) whose outline has fewer
 *  than 3 points — jsPDF cannot draw a polygon from those, so they would silently
 *  vanish from the overview and the cutting guide. The customer is told instead. */
export const piecesMissingOutline = (
  pieces: { piece: { outline?: [number, number][] } }[],
): number[] =>
  pieces.reduce<number[]>((missing, p, i) => {
    if ((p.piece.outline || []).length < 3) missing.push(i + 1);
    return missing;
  }, []);

const TOOLS: { id: CollageTool; icon: React.ReactNode; label: string }[] = [
  { id: 'select', icon: <MousePointer2 className="h-3.5 w-3.5" />, label: 'Select' },
  { id: 'mirror', icon: <FlipHorizontal className="h-3.5 w-3.5" />, label: 'Mirror' },
  { id: 'erase', icon: <Eraser className="h-3.5 w-3.5" />, label: 'Erase' },
  { id: 'clone', icon: <Copy className="h-3.5 w-3.5" />, label: 'Clone' },
  { id: 'eyedropper', icon: <Pipette className="h-3.5 w-3.5" />, label: 'Pick' },
  { id: 'paint', icon: <Paintbrush className="h-3.5 w-3.5" />, label: 'Paint' },
];

export const CollageStudio: React.FC = () => {
  const [layers, setLayers] = useState<FabricLayer[]>(DEFAULT_LAYERS);
  const [selectedLayerId, setSelectedLayerId] = useState<string>('bg');
  const [zoom, setZoom] = useState(1);
  // Real work-surface dimension (px). Default 500; "Large canvas" grows to ~950
  // so there is real room to arrange pieces. All piece geometry scales with this.
  const [canvasSize, setCanvasSize] = useState(CANVAS_WIDTH);
  // The work surface keeps its real 500 px geometry (all piece coordinates are in
  // that space) but is scaled DOWN to whatever width the card actually has, so the
  // studio fits a phone screen instead of forcing the page wider than the viewport.
  // Pointer maths reads the on-screen rect, so a scaled surface still maps 1:1.
  const canvasWrapRef = useRef<HTMLDivElement>(null);
  const [canvasScale, setCanvasScale] = useState(1);
  useEffect(() => {
    const el = canvasWrapRef.current;
    if (!el) return;
    const measure = () => {
      const avail = el.clientWidth;
      if (avail > 0) setCanvasScale(Math.min(1, avail / canvasSize));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [canvasSize]);
  // Piece view: 'spread' = non-overlapping grid; 'assembled' = each cutout back
  // at its original artwork position (the default — see below).
  // Default to Assembled: the studio should open on the actual design, not a
  // scattered shelf of cutouts (owner 2026-11-10: "the screen to default to
  // Assembled pattern so as to not confuse the user as the design").
  const [layoutView, setLayoutView] = useState<'spread' | 'assembled'>('assembled');
  // Pattern sheet style: 'value' = gray-tone value guide (CollageQuilter convention),
  // 'color' = true fabric colors, 'outline' = blank black-and-white coloring book.
  const [patternStyle, setPatternStyle] = useState<'value' | 'color' | 'outline'>('value');

  // AI Generation state
  const [activeTab, setActiveTab] = useState<'prompt' | 'image'>('prompt');
  const [promptInput, setPromptInput] = useState('');
  // Premium art model toggle (Design Studio only; server enforces the tier gate).
  const [premiumModel, setPremiumModel] = useState(false);
  const isStudioTier = (typeof window !== 'undefined' && localStorage.getItem('stitchwise_tier')) === 'Design Studio';
  const [uploadedFile, setUploadedFile] = useState<{ name: string; size: string; previewUrl: string } | null>(null);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generatorProgress, setGeneratorProgress] = useState(0);
  const [progressPhase, setProgressPhase] = useState('');
  const [aiResult, setAiResult] = useState<AICollageResponse | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [replaceMode, setReplaceMode] = useState<'replace' | 'append'>('replace');

  // Editing Tools state
  const [activeTool, setActiveTool] = useState<CollageTool>('select');
  const [mirrorEnabled, setMirrorEnabled] = useState(false);

  // Save/Load state
  const [collageName, setCollageName] = useState('');
  const [blockSize, setBlockSize] = useState(12); // quilt block size in inches (12–24, 2" steps) — full-scale PDF prints at this real size
  const [isSaving, setIsSaving] = useState(false);
  const [savedProjects, setSavedProjects] = useState<CollageProject[]>([]);
  const [showLoadDropdown, setShowLoadDropdown] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  // jsPDF builds the whole pattern in one synchronous pass — seconds of silence on a
  // phone. The button says "Building PDF…" and cannot be tapped a second time.
  const [pdfBusy, setPdfBusy] = useState(false);
  const pdfBusyRef = useRef(false);
  const canvasRef = useRef<HTMLDivElement>(null);
  const pieceSpaceRef = useRef<HTMLDivElement>(null);

  // Scrapbook piece workspace state (owner direction: cutout pieces of the actual art image)
  const [availablePieces, setAvailablePieces] = useState<CollagePiece[]>([]);
  const [placedPieces, setPlacedPieces] = useState<PlacedCollagePiece[]>([]);
  const [selectedPieceId, setSelectedPieceId] = useState<string | null>(null);
  const [referenceArt, setReferenceArt] = useState<string | null>(null);
  const [dragState, setDragState] = useState<{ id: string; offsetX: number; offsetY: number } | null>(null);
  const [trayDragId, setTrayDragId] = useState<string | null>(null);

  const selectedLayer = layers.find(l => l.id === selectedLayerId);

  const updateLayer = useCallback((id: string, updates: Partial<FabricLayer>) => {
    setLayers(prev => prev.map(l => l.id === id ? { ...l, ...updates } : l));
  }, []);

  const addLayer = () => {
    const newLayer: FabricLayer = {
      id: `fabric-${Date.now()}`,
      name: `Layer ${layers.length}`,
      color: '#fbcfe8',
      pattern: 'solid',
      x: 150 + Math.random() * 100,
      y: 150 + Math.random() * 100,
      width: 80,
      height: 60,
      rotation: 0,
      opacity: 1,
      zIndex: layers.length,
    };
    setLayers(prev => [...prev, newLayer]);
    setSelectedLayerId(newLayer.id);
  };

  const deleteLayer = (id: string) => {
    if (layers.length <= 1) return;
    setLayers(prev => prev.filter(l => l.id !== id));
    if (selectedLayerId === id) {
      setSelectedLayerId(layers[layers.length - 2]?.id || '');
    }
  };

  const handleReset = () => {
    if (!window.confirm('Reset canvas? This will clear all layers and unsaved work.')) return;
    setLayers(DEFAULT_LAYERS.map(l => ({ ...l })));
    setSelectedLayerId('bg');
    setAiResult(null);
    setAiError(null);
    setAvailablePieces([]);
    setPlacedPieces([]);
    setSelectedPieceId(null);
    setReferenceArt(null);
  };

  const applyAiResult = () => {
    const result = coerceCollageResult(aiResult);
    if (!result) return;

    // Scrapbook piece flow: if the backend emitted cutout pieces, adopt them instead of layers.
    if (result.pieces && result.pieces.length > 0) {
      adoptPiecesFromResult(result);
      return;
    }

    // Nothing came back (e.g. a page with no traceable shapes): leave the canvas alone
    // rather than replacing it with an empty result.
    if (result.layers.length === 0) return;

    if (replaceMode === 'replace') {
      setLayers(result.layers);
      setSelectedLayerId(result.layers[result.layers.length - 1]?.id || 'bg');
    } else {
      const maxZ = layers.reduce((max, l) => Math.max(max, l.zIndex), 0);
      const newLayers = result.layers.filter(l => l.id !== 'bg').map(l => ({
        ...l,
        id: `ai-${Date.now()}-${l.id}`,
        zIndex: maxZ + l.zIndex + 1,
        x: l.x + 20,
        y: l.y + 20,
      }));
      setLayers(prev => [...prev, ...newLayers]);
      setSelectedLayerId(newLayers[newLayers.length - 1]?.id || 'bg');
    }
  };

  // Save/Load/Export handlers
  const handleSaveCollage = async () => {
    const name = collageName.trim() || `Collage ${new Date().toLocaleDateString()}`;
    setIsSaving(true);
    setSaveMessage(null);
    try {
      const project = await api.saveCollage(
        name,
        layers,
        placedPieces.length > 0 ? placedPieces : undefined,
        referenceArt ?? undefined
      );
      setCollageName('');
      setSavedProjects(prev => [project, ...prev.filter(p => p.id !== project.id)]);
      setSaveMessage(`Saved "${project.name}"!`);
      setTimeout(() => setSaveMessage(null), 2500);
    } catch (err) {
      setSaveMessage('Save failed. Will retry with mock backend.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleLoadProjects = async () => {
    try {
      const projects = await api.listCollageProjects();
      setSavedProjects(projects);
    } catch { /* use stale state */ }
    setShowLoadDropdown(prev => !prev);
  };

  const handleLoadCollage = async (id: string) => {
    const project = await api.loadCollageProject(id);
    if (project) {
      setLayers(project.layers);
      setSelectedLayerId(project.layers[project.layers.length - 1]?.id || 'bg');
      // Restore scrapbook piece workspace state when the project has pieces.
      if (project.pieces && project.pieces.length > 0) {
        setPlacedPieces(project.pieces);
        setAvailablePieces(project.pieces.map(p => p.piece));
        setSelectedPieceId(null);
        // A loaded project opens on the design too, whatever view was active.
        setLayoutView('assembled');
      }
      if (project.referenceArt) setReferenceArt(project.referenceArt);
      setSaveMessage(`Loaded "${project.name}"`);
      setTimeout(() => setSaveMessage(null), 2000);
    }
    setShowLoadDropdown(false);
  };

  const handleDeleteCollage = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    await api.deleteCollageProject(id);
    setSavedProjects(prev => prev.filter(p => p.id !== id));
  };

  const handleExportPng = async () => {
    const node = canvasRef.current;
    const pieceSpace = pieceSpaceRef.current;
    if (!node || !pieceSpace) return;
    const MARGIN = 24;
    // Export the ASSEMBLED pattern (the actual design), not the spread workspace grid:
    // every piece lands at its assembled coords (bounds.x*canvasSize / bounds.y*canvasSize —
    // same math the PDF overview uses) regardless of the current layout view, and the canvas
    // container temporarily grows to the FULL piece extent so nothing is clipped (owner 08-26).
    const wrappers = Array.from(pieceSpace.querySelectorAll<HTMLElement>('[data-export-piece]'));
    const rects = wrappers.map((el) => ({
      x: parseFloat(el.dataset.px || '0'),
      y: parseFloat(el.dataset.py || '0'),
      w: parseFloat(el.dataset.pw || '0'),
      h: parseFloat(el.dataset.ph || '0'),
    }));
    let minX = 0, minY = 0, maxX = canvasSize, maxY = canvasSize;
    for (const r of rects) {
      minX = Math.min(minX, r.x);
      minY = Math.min(minY, r.y);
      maxX = Math.max(maxX, r.x + r.w);
      maxY = Math.max(maxY, r.y + r.h);
    }
    const extW = Math.max(canvasSize, maxX - minX) + MARGIN * 2;
    const extH = Math.max(canvasSize, maxY - minY) + MARGIN * 2;
    const saved = {
      width: node.style.width, height: node.style.height, maxWidth: node.style.maxWidth,
      overflow: node.style.overflow, border: node.style.border, borderRadius: node.style.borderRadius,
      transform: node.style.transform, transformOrigin: node.style.transformOrigin,
      pieceTransform: pieceSpace.style.transform, pieceTransformOrigin: pieceSpace.style.transformOrigin,
      backgroundImage: pieceSpace.style.backgroundImage,
    };
    const savedPieces = wrappers.map((el) => ({
      el, left: el.style.left, top: el.style.top, right: el.style.right, bottom: el.style.bottom,
    }));
    try {
      node.classList.add('sw-exporting');
      node.style.width = `${extW}px`;
      node.style.height = `${extH}px`;
      node.style.maxWidth = 'none';
      node.style.transform = 'none';                    // export 1:1 (ignore the phone fit scale)
      node.style.overflow = 'visible';
      node.style.border = 'none';
      node.style.borderRadius = '0';
      pieceSpace.style.transform = 'none';              // export 1:1 (ignore on-screen zoom)
      pieceSpace.style.backgroundImage = 'none';        // drop the editing grid
      // Lay the pieces at their ASSEMBLED positions, shifted so the whole pattern's
      // top-left lands inside the export margin.
      wrappers.forEach((el, i) => {
        const r = rects[i];
        el.style.left = `${MARGIN - minX + r.x}px`;
        el.style.top = `${MARGIN - minY + r.y}px`;
        el.style.right = 'auto';
        el.style.bottom = 'auto';
      });
      const canvas = await html2canvas(node, {
        backgroundColor: '#ffffff',
        scale: 2,
        width: extW,
        height: extH,
      });
      const link = document.createElement('a');
      link.download = `${collageName.trim() || 'collage'}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
    } finally {
      node.classList.remove('sw-exporting');
      node.style.width = saved.width; node.style.height = saved.height; node.style.maxWidth = saved.maxWidth;
      node.style.overflow = saved.overflow; node.style.border = saved.border; node.style.borderRadius = saved.borderRadius;
      node.style.transform = saved.transform; node.style.transformOrigin = saved.transformOrigin;
      pieceSpace.style.transform = saved.pieceTransform; pieceSpace.style.transformOrigin = saved.pieceTransformOrigin;
      pieceSpace.style.backgroundImage = saved.backgroundImage;
      for (const s of savedPieces) {
        s.el.style.left = s.left; s.el.style.top = s.top;
        s.el.style.right = s.right; s.el.style.bottom = s.bottom;
      }
    }
  };
  const hexToRgb = (hex: string): [number, number, number] => {
    const h = hex.replace('#', '');
    return [parseInt(h.slice(0, 2), 16) || 0, parseInt(h.slice(2, 4), 16) || 0, parseInt(h.slice(4, 6), 16) || 0];
  };

  /** Gray-tone VALUE of a piece color (luminance, clamped so the lightest gray is still
   *  visible on white paper and the darkest is not pure black) — CollageQuilter value-guide. */
  const valueGray = (hex?: string): number => {
    const [r, g, b] = hexToRgb(hex || '#f472b6');
    return Math.max(25, Math.min(232, Math.round(0.299 * r + 0.587 * g + 0.114 * b)));
  };
  const valueGrayHex = (hex?: string): string => {
    const v = valueGray(hex);
    const s = v.toString(16).padStart(2, '0');
    return `#${s}${s}${s}`;
  };
  /** Fill color (CSS hex) for a piece under the selected pattern style. */
  const patternFillHex = (hex?: string): string => {
    if (patternStyle === 'color') return hex || '#f472b6';
    if (patternStyle === 'value') return valueGrayHex(hex);
    return '#ffffff'; // outline (blank coloring book)
  };
  /** Fill color (PDF [r,g,b]) for a piece under the selected pattern style. */
  const patternFillRgb = (hex?: string): [number, number, number] => {
    if (patternStyle === 'color') return hexToRgb(hex || '#f472b6');
    if (patternStyle === 'value') {
      const v = valueGray(hex);
      return [v, v, v];
    }
    return [255, 255, 255];
  };

  /** PDF export: outline pattern with numbered cutout pieces + color guide + reference art. */
  const handleExportPdf = async () => {
    if (pdfBusyRef.current) return;                      // one build at a time
    pdfBusyRef.current = true;
    setPdfBusy(true);
    setSaveMessage(null);
    try {
      const { jsPDF } = await import('jspdf');
      // Yield once so the button can paint its busy state before the synchronous
      // PDF build takes the main thread.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'letter' });
      const title = (collageName.trim() || 'collage').replace(/\s+/g, '-');
      // Export the ASSEMBLED pattern (the actual design), NOT the current workspace view:
      // every piece is pinned to its ORIGINAL artwork coords (bounds.x*canvasSize /
      // bounds.y*canvasSize, scale 1, rotation 0) regardless of the spread/assembled toggle
      // or any manual drag — mirroring handleExportPng (data-px/data-py). The spread grid is
      // a cutting WORKSPACE; manual drag positions are not part of the printed pattern.
      const placedSourceRaw = placedPieces.length > 0 ? placedPieces : availablePieces.map((piece, i) => ({
        instanceId: `tray-${i}`, pieceId: piece.id, piece,
        x: piece.bounds.x * canvasSize, y: piece.bounds.y * canvasSize, scale: 1, rotation: 0, zIndex: i,
      }));
      // The assembled pattern is one cutout per source piece — dedupe by pieceId so a
      // workspace or saved project containing doubled pieces (import double-load, 08-26)
      // exports the real pattern, not two identical stacked cutouts.
      const seenIds = new Set<string>();
      const placedSource = placedSourceRaw.filter(p => {
        if (seenIds.has(p.pieceId)) return false;
        seenIds.add(p.pieceId);
        return true;
      });
      const pieces: PlacedCollagePiece[] = placedSource.map((p) => ({
        instanceId: p.instanceId,
        pieceId: p.pieceId,
        piece: p.piece,
        x: p.piece.bounds.x * canvasSize,
        y: p.piece.bounds.y * canvasSize,
        scale: 1,
        rotation: 0,
        zIndex: p.zIndex,
      }));
      const hasPieces = pieces.length > 0;
      // A piece with fewer than 3 outline points cannot be drawn by jsPDF, so it used
      // to vanish from the overview and the cutting guide without a word. Collect
      // those piece numbers now and warn the customer — on screen and on page 1.
      const missingOutline = piecesMissingOutline(pieces);

      // ── Full-scale pattern pages: complete assembled pattern at REAL size ──
      // Canvas is 500px square → blockSize inches. 1 canvas px = blockSize*25.4/500 mm.
      const blockMm = blockSize * 25.4;                       // e.g. 12" → 304.8 mm, 24" → 609.6 mm
      const mmPerPx = blockMm / canvasSize;
      const pageW = 215.9;                                    // US Letter width (mm)
      /** Rotate a normalized outline point (0..1) into pattern-mm coords (rotation around the piece center, matching the canvas). */
      const piecePointMm = (p: PlacedCollagePiece, ox: number, oy: number): [number, number] => {
        const w = p.piece.bounds.width * canvasSize * p.scale;
        const h = p.piece.bounds.height * canvasSize * p.scale;
        const rad = (p.rotation * Math.PI) / 180;
        const px = ox * w, py = oy * h;
        const cxr = w / 2, cyr = h / 2;
        const rx = cxr + (px - cxr) * Math.cos(rad) - (py - cyr) * Math.sin(rad);
        const ry = cyr + (px - cxr) * Math.sin(rad) + (py - cyr) * Math.cos(rad);
        return [(p.x + rx) * mmPerPx, (p.y + ry) * mmPerPx];
      };
      const drawPiecePage = (
        p: PlacedCollagePiece,
        idx: number,
        proj: (mmX: number, mmY: number) => [number, number],
        lineW: number,
      ) => {
        const outline = (p.piece.outline || []).map(([ox, oy]) => {
          const [mx, my] = piecePointMm(p, ox, oy);
          return proj(mx, my);
        });
        if (outline.length < 3) return;
        const [fr, fg, fb] = patternFillRgb(p.piece.color);
        doc.setFillColor(fr, fg, fb);
        doc.setDrawColor(17, 17, 17);
        doc.setLineWidth(lineW);
        doc.triangle(outline[0][0], outline[0][1], outline[1][0], outline[1][1], outline[2][0], outline[2][1], 'FD');
        for (let k = 2; k < outline.length - 1; k++) doc.line(outline[k][0], outline[k][1], outline[k + 1][0], outline[k + 1][1]);
        doc.line(outline[outline.length - 1][0], outline[outline.length - 1][1], outline[0][0], outline[0][1]);
        // Number label at the piece centroid, projected into page coords
        const cs = outline.reduce((acc, pt) => [acc[0] + pt[0], acc[1] + pt[1]] as [number, number], [0, 0] as [number, number]);
        const cxr = outline.length ? cs[0] / outline.length : 0;
        const cyr = outline.length ? cs[1] / outline.length : 0;
        doc.setFontSize(9);
        doc.setTextColor(255, 255, 255);
        doc.text(String(idx + 1), cxr, cyr, { align: 'center', baseline: 'middle' });
        doc.setFontSize(7);
        doc.setTextColor(17, 17, 17);
        doc.text(String(idx + 1), cxr, cyr, { align: 'center', baseline: 'middle' });
      };
      // ── TRUE assembled extent of the WHOLE pattern (mm) ──
      // Evaluate every outline point of every piece so nothing can fall outside the
      // printed pages — regardless of a many-piece layout or piece rotation/scale.
      let exX0 = Infinity, exY0 = Infinity, exX1 = -Infinity, exY1 = -Infinity;
      for (const p of pieces) {
        const o = p.piece.outline || [];
        for (const [ox, oy] of o) {
          const [mx, my] = piecePointMm(p, ox, oy);
          if (mx < exX0) exX0 = mx;
          if (my < exY0) exY0 = my;
          if (mx > exX1) exX1 = mx;
          if (my > exY1) exY1 = my;
        }
      }
      const hasExtent = hasPieces && isFinite(exX0) && exX1 > exX0 && exY1 > exY0;
      const extW = hasExtent ? exX1 - exX0 : 0;
      const extH = hasExtent ? exY1 - exY0 : 0;
      // Page 1 overview + (reference art) + numbered Piece Cutting Guide (paginated)
      const cutRowsPerPage = 3;                              // 3 rows x 62mm fit within the ~239mm printable height of US Letter
      const piecesPerCutPage = cutRowsPerPage * 2;           // 2 columns -> 6 pieces per cutting-guide page
      const cutGuidePages = hasPieces ? Math.max(1, Math.ceil(pieces.length / piecesPerCutPage)) : 0;
      const totalPdfPages = (hasExtent ? 1 : 0) + (referenceArt ? 1 : 0) + cutGuidePages;
      if (hasExtent) {

        // ── Page 1: FULL-PATTERN OVERVIEW (scale-to-fit the TRUE extent) ────
        doc.setFontSize(14);
        doc.setTextColor(139, 92, 118);
        doc.text('Collage Quilt Pattern — Overview', pageW / 2, 14, { align: 'center' });
        doc.setFontSize(8);
        doc.setTextColor(100, 100, 100);
        doc.text(`Page 1 of ${totalPdfPages} · ${blockSize}" × ${blockSize}" block template · ${pieces.length} pieces · full pattern (not to scale) · build 20260827`, pageW / 2, 20, { align: 'center' });
        doc.setFontSize(7);
        doc.setTextColor(160, 60, 80);
        doc.text(`Piece numbers below match this overview. Individual pieces print on the following pages — assemble them on the ${blockSize}" block.`, pageW / 2, 26, { align: 'center' });
        // letterbox the TRUE extent into the page body (ovW × ovH), centered
        const ovW = pageW - 40;
        const ovH = 230;
        const ovScale = Math.min(ovW / extW, ovH / extH);
        const boxW = extW * ovScale, boxH = extH * ovScale;
        const ovLeft = (pageW - boxW) / 2;
        const ovTop = 36 + (ovH - boxH) / 2;
        doc.setDrawColor(190, 190, 200);
        doc.setLineWidth(0.2);
        doc.rect(ovLeft, ovTop, boxW, boxH);
        const overviewProj = (mx: number, my: number): [number, number] =>
          [ovLeft + (mx - exX0) * ovScale, ovTop + (my - exY0) * ovScale] as [number, number];
        pieces.forEach((p, idx) => drawPiecePage(p, idx, overviewProj, 0.4));
        if (missingOutline.length > 0) {
          doc.setFontSize(7);
          doc.setTextColor(190, 40, 60);
          const note = `Note: ${missingOutline.length === 1 ? 'piece' : 'pieces'} #${missingOutline.join(', #')} `
            + `${missingOutline.length === 1 ? 'has' : 'have'} no outline to draw, so ${missingOutline.length === 1 ? 'it is' : 'they are'} `
            + 'missing from this pattern — check the studio before cutting.';
          const noteY = Math.min(ovTop + boxH + 8, 272);
          doc.text(doc.splitTextToSize(note, pageW - 40) as string[], pageW / 2, noteY, { align: 'center' });
        }
      }

      // Reference art (if any) — comes after the overview + tile pages
      if (referenceArt) {
        doc.addPage();
        const refPage = (hasExtent ? 1 : 0) + 1;
        doc.setFontSize(16);
        doc.setTextColor(139, 92, 118);
        doc.text('Reference Art', 20, 20);
        doc.setFontSize(8);
        doc.setTextColor(130, 130, 130);
        doc.text(`Page ${refPage} of ${totalPdfPages} — reference artwork (not to scale)`, 20, 27);
        try {
          const img = new window.Image();
          img.src = referenceArt;
          await new Promise<void>((resolve) => { img.onload = () => resolve(); img.onerror = () => resolve(); });
          const aspect = img.width && img.height ? img.height / img.width : 1;
          const wMm = 150;
          const hMm = wMm * aspect;
          doc.addImage(referenceArt, 'PNG', 30, 30, wMm, Math.min(hMm, 200));
        } catch { /* image may not embed */ }
      }

      // Piece Cutting Guide (numbered outlines + colors) — paginated so many pieces
      // don't flood off the bottom of the page (owner 08-27, after #143)
      if (hasPieces) {
        const beforeCut = (hasExtent ? 1 : 0) + (referenceArt ? 1 : 0);
        for (let cutPg = 0; cutPg < cutGuidePages; cutPg++) {
          const cutPage = beforeCut + 1 + cutPg;
          doc.addPage();
          doc.setFontSize(16);
          doc.setTextColor(139, 92, 118);
          doc.text('Piece Cutting Guide', 20, 20);
          doc.setFontSize(8);
          doc.setTextColor(130, 130, 130);
          doc.text(`Page ${cutPage} of ${totalPdfPages} · cutting guide ${cutPg + 1} of ${cutGuidePages} — numbered piece outlines and colors`, 20, 27);
          doc.setFontSize(7);
          doc.setTextColor(120, 120, 120);
          doc.text(`Cut along solid lines. Piece numbers match the overview layout. Assemble on the ${blockSize}" block following the overview.`, 20, 24);
          const keyY = 32;
          const start = cutPg * piecesPerCutPage;
          const end = Math.min(start + piecesPerCutPage, pieces.length);
          for (let i = start; i < end; i++) {
            const p = pieces[i];
            const localIdx = i - start;
            const row = Math.floor(localIdx / 2);
            const col = localIdx % 2;
            const px = 20 + col * 95;
            const py = keyY + row * 62;
              // outline preview (scaled to ~34mm box)
              const box = 34;
              const w = Math.max(40, p.piece.bounds.width * canvasSize) * p.scale;
              const h = Math.max(40, p.piece.bounds.height * canvasSize) * p.scale;
              const s = Math.min(box / w, box / h);
              const ox = px + (box - w * s) / 2;
              const oy = py + (box - h * s) / 2;
              const outline = (p.piece.outline || []).map(([ox2, oy2]) => [ox + ox2 * w * s, oy + oy2 * h * s] as [number, number]);
              if (outline.length >= 3) {
                const [r, g, b] = hexToRgb(p.piece.color || '#f472b6');
                doc.setFillColor(r, g, b);
                doc.setDrawColor(120, 90, 110);
                doc.triangle(outline[0][0], outline[0][1], outline[1][0], outline[1][1], outline[2][0], outline[2][1], 'FD');
                for (let k = 2; k < outline.length; k++) doc.line(outline[k - 1][0], outline[k - 1][1], outline[k][0], outline[k][1]);
                doc.line(outline[outline.length - 1][0], outline[outline.length - 1][1], outline[0][0], outline[0][1]);
              }
              doc.setFontSize(10);
              doc.setTextColor(60, 60, 60);
              doc.text(`#${i + 1} ${p.piece.label || 'Piece'}`, px + box + 6, py + 8);
              doc.setFontSize(8);
              doc.setTextColor(130, 130, 130);
              doc.text(`${p.piece.color || ''} · ${Math.round(w)}×${Math.round(h)}px`, px + box + 6, py + 16);
          }
        }
      }

      doc.save(`${title}.pdf`);
      if (missingOutline.length > 0) {
        setSaveMessage(
          `PDF exported — but ${missingOutline.length === 1 ? 'piece' : 'pieces'} #${missingOutline.join(', #')} `
          + `had no outline to draw, so ${missingOutline.length === 1 ? 'it is' : 'they are'} missing from the overview and the cutting guide.`,
        );
        setTimeout(() => setSaveMessage(null), 7000);
      } else {
        setSaveMessage('PDF exported!');
        setTimeout(() => setSaveMessage(null), 2500);
      }
    } catch (err) {
      console.error('PDF export failed:', err);
      setSaveMessage('PDF export failed — nothing was downloaded. Please try again.');
      setTimeout(() => setSaveMessage(null), 4000);
    } finally {
      pdfBusyRef.current = false;
      setPdfBusy(false);
    }
  };

  const handleCanvasClick = (layerId: string) => {
    switch (activeTool) {
      case 'erase': {
        if (layerId === 'bg') return;
        deleteLayer(layerId);
        break;
      }
      case 'clone': {
        const source = layers.find(l => l.id === layerId);
        if (!source || layerId === 'bg') return;
        const newLayer: FabricLayer = {
          ...source,
          id: `fabric-${Date.now()}`,
          name: `${source.name} (copy)`,
          x: source.x + 20,
          y: source.y + 20,
          zIndex: layers.length,
        };
        setLayers(prev => [...prev, newLayer]);
        setSelectedLayerId(newLayer.id);
        break;
      }
      case 'eyedropper': {
        const source = layers.find(l => l.id === layerId);
        if (source) {
          updateLayer(selectedLayerId, { color: source.color });
        }
        break;
      }
      case 'paint': {
        const activeColor = selectedLayer?.color || '#fbcfe8';
        const nextColor = FABRIC_COLORS[(FABRIC_COLORS.indexOf(activeColor) + 1) % FABRIC_COLORS.length];
        updateLayer(layerId, { color: nextColor });
        break;
      }
      case 'mirror': {
        if (!mirrorEnabled || layerId === 'bg') {
          setSelectedLayerId(layerId);
          return;
        }
        const source = layers.find(l => l.id === layerId);
        if (!source) return;
        // Mirror position across center
        const mirroredX = CANVAS_WIDTH - source.x - source.width;
        const mirroredY = CANVAS_HEIGHT - source.y - source.height;
        updateLayer(layerId, {
          x: Math.max(0, Math.min(CANVAS_WIDTH - source.width, mirroredX)),
          y: Math.max(0, Math.min(CANVAS_HEIGHT - source.height, mirroredY)),
          rotation: -source.rotation,
        });
        break;
      }
      default: {
        setSelectedLayerId(layerId);
        break;
      }
    }
  };

  // === Scrapbook piece workspace (cutout pieces of the actual art image) ===
  /** Largest-first, row-major shelf layout of pieces into a non-overlapping grid. */
  const spreadPlacements = (items: PlacedCollagePiece[], size: number): PlacedCollagePiece[] => {
    const gap = 16;
    const dim = (p: PlacedCollagePiece) => {
      const w = Math.max(40, p.piece.bounds.width * size) * p.scale;
      const h = Math.max(40, p.piece.bounds.height * size) * p.scale;
      return [w, h] as const;
    };
    // largest-first so big pieces go left/up and nothing hides behind a small friend
    const sorted = [...items].sort((a, b) => {
      const [aw, ah] = dim(a), [bw, bh] = dim(b);
      return (bw * bh) - (aw * ah);
    });
    const out: PlacedCollagePiece[] = [];
    let cursorX = gap, cursorY = gap, rowH = 0;
    const maxX = size - gap;
    for (const p of sorted) {
      const [w, h] = dim(p);
      if (cursorX + w > maxX && cursorX > gap) { cursorX = gap; cursorY += rowH + gap; rowH = 0; }
      out.push({ ...p, x: cursorX, y: cursorY });
      cursorX += w + gap;
      rowH = Math.max(rowH, h);
    }
    return out;
  };
  /** Next free slot to the right of / below the existing grid, so tray clicks never clump. */
  const nextFreeSlot = (existing: PlacedCollagePiece[], w: number, size: number): { x: number; y: number } => {
    const gap = 16;
    let maxRight = gap, maxBottom = gap;
    for (const p of existing) {
      const pw = Math.max(40, p.piece.bounds.width * size) * p.scale;
      const ph = Math.max(40, p.piece.bounds.height * size) * p.scale;
      maxRight = Math.max(maxRight, p.x + pw);
      maxBottom = Math.max(maxBottom, p.y + ph);
    }
    let x = maxRight + gap, y = gap;
    if (x + w > size) { x = gap; y = maxBottom + gap; }
    return { x, y };
  };
  /** Re-lay current pieces for the chosen view (spread grid vs assembled positions). */
  const applyViewLayout = (mode: 'spread' | 'assembled') => {
    setLayoutView(mode);
    setPlacedPieces(prev => {
      if (mode === 'spread') return spreadPlacements(prev, canvasSize);
      return prev.map(p => ({
        ...p,
        x: Math.max(0, Math.min(canvasSize - Math.max(40, p.piece.bounds.width * canvasSize), p.piece.bounds.x * canvasSize)),
        y: Math.max(0, Math.min(canvasSize - Math.max(40, p.piece.bounds.height * canvasSize), p.piece.bounds.y * canvasSize)),
      }));
    });
  };
  /** Build a CSS clip-path polygon from a piece's normalized outline (0..1 coords). */
  const outlineClipPath = (outline: [number, number][]): string => {
    if (!outline || outline.length < 3) return 'none';
    return `polygon(${outline.map(([x, y]) => `${(x * 100).toFixed(2)}% ${(y * 100).toFixed(2)}%`).join(',')})`;
  };

  /** Adopt pieces + reference art from an AI response (text or image generation). */
  const adoptPiecesFromResult = (result: AICollageResponse | null) => {
    if (result?.pieces && result.pieces.length > 0) {
      setAvailablePieces(result.pieces);
      if (result.referenceArt) setReferenceArt(result.referenceArt);
      // Never auto-assemble a fallback/placeholder layout as if it were the real
      // artwork: the backend flags mock pieces (isFallback) when the AI image
      // service hiccuped, and those scattered blobs are NOT the user's design.
      // The honest UX is a warning banner + a manual Apply if they want it.
      if (result.isFallback) {
        setPlacedPieces([]);
        setSelectedPieceId(null);
        return;
      }
      // A "backdrop" is the artwork's background (e.g. the white area of a
      // "red octopus on a white background" prompt, or a colored/photo backdrop).
      // Segmentation can emit it as one or more huge regions touching the canvas
      // edges — near-white OR any large full-canvas slab (a non-white backdrop
      // previously slipped the near-white-only check and rendered as a giant
      // piece covering the whole pattern — owner bug "piece 33 overlays the
      // entire pattern" 08-19). In a collage quilt the backdrop is the BASE
      // FABRIC, not a cutout piece: exclude it and let the canvas show through.
      // Dedupe by piece id: a single import/upload must never yield duplicate entries
      // (owner 08-26 — the rooster coloring page appeared twice, doubling every piece and
      // overflowing the export). The backend may emit a piece more than once; keep only the
      // first occurrence and drop any doubled backdrop.
      const seen = new Set<string>();
      const subjectPieces = result.pieces.filter(p => {
        if (isCollageBackgroundPiece(p)) return false;
        if (seen.has(p.id)) return false;
        seen.add(p.id);
        return true;
      });
      // Assemble ONLY the subject pieces at their ORIGINAL artwork positions so
      // the cutouts reconstruct the artwork shape (bounds are normalized 0..1).
      const placed: PlacedCollagePiece[] = subjectPieces.map((piece, i) => {
        return {
          instanceId: `placed-${Date.now()}-${i}`,
          pieceId: piece.id,
          piece,
          x: piece.bounds.x * canvasSize,
          y: piece.bounds.y * canvasSize,
          scale: 1,
          rotation: 0,
          zIndex: i + 1,
        };
      });
      setAvailablePieces(subjectPieces);
      // Land assembled: a freshly traced/generated image must open on the real
      // picture, not a scattered pile (owner 2026-11-10). Spread is still one
      // click away via the Spread pieces / Assembled toggle.
      setPlacedPieces(placed);
      setLayoutView('assembled');
      setSelectedPieceId(null);
    }
  };

  const addPieceToCanvas = (piece: CollagePiece) => {
    const w = Math.max(40, piece.bounds.width * canvasSize);
    const h = Math.max(40, piece.bounds.height * canvasSize);
    const slot = layoutView === 'assembled'
      ? { x: Math.max(0, Math.min(canvasSize - w, piece.bounds.x * canvasSize)), y: Math.max(0, Math.min(canvasSize - h, piece.bounds.y * canvasSize)) }
      : nextFreeSlot(placedPieces, w, canvasSize);
    const instance: PlacedCollagePiece = {
      instanceId: `placed-${Date.now()}`,
      pieceId: piece.id,
      piece,
      x: slot.x,
      y: slot.y,
      scale: 1,
      rotation: 0,
      zIndex: placedPieces.length + 1,
    };
    setPlacedPieces(prev => [...prev, instance]);
    setSelectedPieceId(instance.instanceId);
  };

  const updatePlacedPiece = (instanceId: string, updates: Partial<PlacedCollagePiece>) => {
    setPlacedPieces(prev => prev.map(p => p.instanceId === instanceId ? { ...p, ...updates } : p));
  };

  const removePlacedPiece = (instanceId: string) => {
    setPlacedPieces(prev => prev.filter(p => p.instanceId !== instanceId));
    if (selectedPieceId === instanceId) setSelectedPieceId(null);
  };

  const duplicatePlacedPiece = (instanceId: string) => {
    const src = placedPieces.find(p => p.instanceId === instanceId);
    if (!src) return;
    const copy: PlacedCollagePiece = {
      ...src,
      instanceId: `placed-${Date.now()}`,
      x: src.x + 24,
      y: src.y + 24,
      zIndex: placedPieces.length + 1,
    };
    setPlacedPieces(prev => [...prev, copy]);
    setSelectedPieceId(copy.instanceId);
  };

  const bringPieceToFront = (instanceId: string) => {
    const maxZ = placedPieces.reduce((m, p) => Math.max(m, p.zIndex), 0);
    updatePlacedPiece(instanceId, { zIndex: maxZ + 1 });
  };

  /** Canvas mouse handlers for dragging placed pieces. */
  const pieceSpaceRect = (): DOMRect | null => pieceSpaceRef.current?.getBoundingClientRect() ?? canvasRef.current?.getBoundingClientRect() ?? null;

  const handlePiecePointerDown = (e: React.PointerEvent, instanceId: string) => {
    if (activeTool !== 'select') return;
    e.preventDefault();
    e.stopPropagation();
    setSelectedPieceId(instanceId);
    const rect = pieceSpaceRect();
    if (!rect) return;
    const px = (e.clientX - rect.left) / (rect.width / canvasSize);
    const py = (e.clientY - rect.top) / (rect.height / canvasSize);
    const placed = placedPieces.find(p => p.instanceId === instanceId);
    if (!placed) return;
    setDragState({ id: instanceId, offsetX: px - placed.x, offsetY: py - placed.y });
  };

  const handleCanvasPointerMove = (e: React.PointerEvent) => {
    if (!dragState) return;
    const rect = pieceSpaceRect();
    if (!rect) return;
    const px = (e.clientX - rect.left) / (rect.width / canvasSize);
    const py = (e.clientY - rect.top) / (rect.height / canvasSize);
    updatePlacedPiece(dragState.id, { x: px - dragState.offsetX, y: py - dragState.offsetY });
  };

  const handleCanvasPointerUp = () => {
    setDragState(null);
  };

  /** Drop a piece from the tray onto the canvas. */
  const handleCanvasDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const pieceId = e.dataTransfer.getData('text/piece-id');
    const piece = availablePieces.find(p => p.id === pieceId);
    if (!piece) return;
    const rect = pieceSpaceRect();
    if (!rect) return;
    const w = Math.max(40, piece.bounds.width * canvasSize);
    const h = Math.max(40, piece.bounds.height * canvasSize);
    const px = (e.clientX - rect.left) / (rect.width / canvasSize) - w / 2;
    const py = (e.clientY - rect.top) / (rect.height / canvasSize) - h / 2;
    const instance: PlacedCollagePiece = {
      instanceId: `placed-${Date.now()}`,
      pieceId: piece.id,
      piece,
      x: Math.max(0, Math.min(canvasSize - w, px)),
      y: Math.max(0, Math.min(canvasSize - h, py)),
      scale: 1,
      rotation: 0,
      zIndex: placedPieces.length + 1,
    };
    setPlacedPieces(prev => [...prev, instance]);
    setSelectedPieceId(instance.instanceId);
    setTrayDragId(null);
  };

  // === Text-to-Collage ===
  const triggerTextGeneration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!promptInput.trim()) return;
    setIsGenerating(true);
    setGeneratorProgress(5);
    setProgressPhase('Interpreting your design vision...');
    setAiResult(null);
    setAiError(null);
    const startTime = Date.now();
    const interval = setInterval(() => {
      const p = Math.min(95, Math.round(((Date.now() - startTime) / 3000) * 95));
      setGeneratorProgress(p);
      setProgressPhase(
        p < 20 ? 'Interpreting your design vision...'
          : p < 40 ? 'Tracing lines into cut pieces...'
          : p < 60 ? 'Splitting into cuttable pieces...'
          : p < 80 ? 'Applying textures...'
          : 'Finalizing collage design...'
      );
    }, 100);
    try {
      const result = await api.generateCollageFromText(promptInput, {
        premiumModel: premiumModel && isStudioTier ? true : undefined,
      });
      clearInterval(interval);
      setGeneratorProgress(100);
      setProgressPhase('Collage complete!');
      const safeResult = coerceCollageResult(result);
      setAiResult(safeResult);
      adoptPiecesFromResult(safeResult);
    } catch (err: any) {
      clearInterval(interval);
      const base = describeAiGenerationError(err, 'Collage generation failed. Please try again.');
      if (allowanceWasRefunded(err)) {
        // This studio never read the allowance, so a refunded unit used to be
        // invisible until a reload: re-read it and say the unit came back.
        setAiError(`${base}${refundedUnitNotice(await api.getAIUsage())}`);
      } else {
        setAiError(base);
      }
    } finally {
      setTimeout(() => setIsGenerating(false), 500);
    }
  };

  // === Image-to-Collage ===
  const triggerImageGeneration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadedFile) return;
    setIsGenerating(true);
    setGeneratorProgress(5);
    setProgressPhase('Analyzing image composition...');
    setAiResult(null);
    setAiError(null);
    const resp = await fetch(uploadedFile.previewUrl);
    const blob = await resp.blob();
    const file = new File([blob], uploadedFile.name, { type: blob.type });
    const startTime = Date.now();
    const interval = setInterval(() => {
      const p = Math.min(95, Math.round(((Date.now() - startTime) / 3500) * 95));
      setGeneratorProgress(p);
      setProgressPhase(
        p < 20 ? 'Analyzing image composition...'
          : p < 40 ? 'Tracing outlines into cut pieces...'
          : p < 60 ? 'Arranging cut pieces edge-to-edge...'
          : p < 80 ? 'Arranging radial layout...'
          : 'Finalizing collage design...'
      );
    }, 100);
    try {
      const result = await api.generateCollageFromImage(file);
      clearInterval(interval);
      setGeneratorProgress(100);
      setProgressPhase('Collage complete!');
      const safeResult = coerceCollageResult(result);
      setAiResult(safeResult);
      adoptPiecesFromResult(safeResult);
    } catch (err: any) {
      clearInterval(interval);
      const base = describeAiGenerationError(err, 'Image collage generation failed. Please try again.');
      if (allowanceWasRefunded(err)) {
        setAiError(`${base}${refundedUnitNotice(await api.getAIUsage())}`);
      } else {
        setAiError(base);
      }
    } finally {
      setTimeout(() => setIsGenerating(false), 500);
    }
  };

  const handleDragOver = (e: React.DragEvent) => { e.preventDefault(); setIsDraggingOver(true); };
  const handleDragLeave = () => setIsDraggingOver(false);
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault(); setIsDraggingOver(false);
    if (e.dataTransfer.files?.[0]) {
      const f = e.dataTransfer.files[0];
      setUploadedFile({ name: f.name, size: `${(f.size / (1024 * 1024)).toFixed(2)} MB`, previewUrl: URL.createObjectURL(f) });
    }
  };
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.[0]) {
      const f = e.target.files[0];
      setUploadedFile({ name: f.name, size: `${(f.size / (1024 * 1024)).toFixed(2)} MB`, previewUrl: URL.createObjectURL(f) });
    }
  };
  const handleRemoveFile = () => { setUploadedFile(null); setAiResult(null); };

  // Read the result's arrays through these, never straight off `aiResult`: a
  // response with no pieces has no layers panel to draw, and it must not throw.
  const resultLayers = aiResult?.layers ?? [];
  const resultPieceCount = aiResult?.pieces?.length ?? 0;
  const hasResultContent = resultPieceCount > 0 || resultLayers.some(l => l.id !== 'bg');

  return (
    <div className="min-h-screen bg-floral-soft">
      <style>{`
        .sw-exporting [data-export-hidden] { display: none !important; }
        .sw-exporting .sw-png-layer { box-shadow: none !important; }
      `}</style>
      {/* Header */}
      <div className="bg-white border-b border-blush-100 shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 py-2 sm:h-16 sm:py-0">
            <div className="flex min-w-0 items-center gap-3 sm:gap-4">
              <Link to="/dashboard" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-blush-500 hover:text-blush-600 transition-colors sm:h-auto sm:w-auto">
                <Flower2 className="h-5 w-5" />
              </Link>
              <div>
                <h1 className="text-base font-bold text-slate-800 flex items-center gap-2">
                  <Scissors className="h-5 w-5 text-blush-500 -rotate-45" />
                  Collage Studio
                </h1>
                <p className="text-[10px] text-blush-400">Coloring-Page Collage Designer</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {aiResult && !isGenerating && hasResultContent && (
                <>
                  {!(aiResult.pieces && aiResult.pieces.length > 0) && (
                    <div className="flex bg-blush-50 p-0.5 rounded-lg border border-blush-100 mr-1">
                      <button
                        onClick={() => setReplaceMode('replace')}
                        className={`px-2 py-1 max-sm:min-h-[44px] rounded-md text-[10px] font-semibold transition-all ${replaceMode === 'replace' ? 'bg-white text-slate-800 shadow-sm' : 'text-slate-500'}`}
                      >
                        <RefreshCw className="h-3 w-3 inline mr-0.5" /> Replace
                      </button>
                      <button
                        onClick={() => setReplaceMode('append')}
                        className={`px-2 py-1 max-sm:min-h-[44px] rounded-md text-[10px] font-semibold transition-all ${replaceMode === 'append' ? 'bg-white text-slate-800 shadow-sm' : 'text-slate-500'}`}
                      >
                        <Plus className="h-3 w-3 inline mr-0.5" /> Append
                      </button>
                    </div>
                  )}
                  <button onClick={applyAiResult} className="btn-floral-primary text-xs py-1.5 px-3 max-sm:min-h-[44px]">
                    <CheckCircle2 className="h-3.5 w-3.5 mr-1" />
                    {aiResult.pieces && aiResult.pieces.length > 0 ? 'Apply Pieces' : 'Apply to Canvas'}
                  </button>
                </>
              )}
              {/* Save/Load/Export controls */}
              <div className="flex flex-wrap items-center gap-2 relative">
                {/* Name input */}
                <input
                  type="text"
                  value={collageName}
                  onChange={(e) => setCollageName(e.target.value)}
                  placeholder="Project name..."
                  className="w-28 max-sm:min-h-[44px] rounded-lg border-blush-200 text-xs text-slate-700 px-2 py-1.5 border bg-white focus:border-blush-400 focus:ring-1 focus:ring-blush-400"
                  onKeyDown={(e) => { if (e.key === 'Enter') handleSaveCollage(); }}
                />
                {/* Save */}
                <button
                  onClick={handleSaveCollage}
                  disabled={isSaving}
                  className="btn-floral-ghost text-xs py-1.5 px-3 max-sm:min-h-[44px] disabled:opacity-50"
                >
                  {isSaving ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <Save className="h-3.5 w-3.5 mr-1" />}
                  {isSaving ? 'Saving...' : 'Save'}
                </button>
                {/* Load dropdown */}
                <div className="relative">
                  <button
                    onClick={handleLoadProjects}
                    className="btn-floral-ghost text-xs py-1.5 px-3 max-sm:min-h-[44px] flex items-center"
                  >
                    <FolderOpen className="h-3.5 w-3.5 mr-1" />
                    Load
                    <ChevronDown className="h-3 w-3 ml-1" />
                  </button>
                  {showLoadDropdown && (
                    <div className="absolute right-0 top-full mt-1 w-56 bg-white rounded-lg shadow-lg border border-blush-100 z-50 max-h-60 overflow-y-auto">
                      {savedProjects.length === 0 ? (
                        <p className="p-3 text-[11px] text-slate-400 text-center">No saved projects yet</p>
                      ) : (
                        savedProjects.map(p => (
                          <div
                            key={p.id}
                            onClick={() => handleLoadCollage(p.id)}
                            className="flex items-center justify-between p-2 hover:bg-blush-50 cursor-pointer border-b border-blush-50 last:border-0"
                          >
                            <span className="text-xs text-slate-700 truncate flex-1">
                              {p.name}
                              <span className="text-[10px] text-slate-400 ml-2">{new Date(p.updatedAt).toLocaleDateString()}</span>
                            </span>
                            <button
                              onClick={(e) => handleDeleteCollage(p.id, e)}
                              className="text-slate-300 hover:text-red-500 p-1"
                              title="Delete project"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
                {/* Export */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <select
                    value={blockSize}
                    onChange={(e) => setBlockSize(Number(e.target.value))}
                    className="rounded-lg border border-blush-200 text-xs text-slate-700 px-2 py-1.5 max-sm:min-h-[44px] bg-white focus:border-blush-400 focus:ring-1 focus:ring-blush-400"
                    title="Quilt block size (inches) — the full-scale PDF pattern prints at this real size"
                  >
                    {[12, 14, 16, 18, 20, 22, 24].map((n) => (
                      <option key={n} value={n}>{n}&quot; block</option>
                    ))}
                  </select>
                  <button onClick={handleExportPng} className="btn-floral-primary text-xs py-1.5 px-3 max-sm:min-h-[44px]">
                    <Download className="h-3.5 w-3.5 mr-1" />
                    PNG
                  </button>
                  <button
                    onClick={handleExportPdf}
                    disabled={pdfBusy}
                    aria-busy={pdfBusy}
                    title={pdfBusy ? 'Building your PDF…' : 'Download the PDF pattern'}
                    className="btn-floral-ghost text-xs py-1.5 px-3 max-sm:min-h-[44px] disabled:opacity-60 disabled:cursor-wait"
                  >
                    <FileText className="h-3.5 w-3.5 mr-1" />
                    {pdfBusy ? 'Building PDF…' : 'PDF'}
                  </button>
                </div>
              </div>
              {/* Save message flash */}
              {saveMessage && (
                <p
                  role={collageFlashTone(saveMessage) === 'error' ? 'alert' : 'status'}
                  className={`text-[10px] px-2 py-0.5 rounded ${collageFlashClass[collageFlashTone(saveMessage)]}`}
                >
                  {saveMessage}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-8">
          {/* Left: Persistent Artwork panel (top on mobile, beside the pattern on lg) */}
          <div className="order-2 min-w-0 lg:order-1 lg:col-span-4">
            <div className="floral-card p-4 sm:p-5 flex flex-col h-full">
              <div className="flex items-center justify-between mb-4">
                <h2 className="font-bold text-slate-700 text-sm flex items-center gap-2">
                  <Image className="h-4 w-4 text-blush-500" />
                  Artwork
                </h2>
                <span className="text-[9px] font-bold text-blush-500 uppercase tracking-wider bg-blush-50 border border-blush-100 px-2 py-0.5 rounded-full">Reference</span>
              </div>
              {referenceArt ? (
                <div className="flex-1 rounded-2xl bg-white border border-blush-100 overflow-hidden relative flex items-center justify-center p-3"
                  style={{ minHeight: 'clamp(200px, 38vh, 340px)' }}>
                  <img
                    src={referenceArt}
                    alt="Generated reference artwork"
                    draggable={false}
                    className="max-w-full max-h-full object-contain rounded-xl shadow-sm select-none pointer-events-none"
                  />
                  <p className="absolute bottom-1.5 inset-x-0 text-center text-[9px] text-slate-400">
                    Reference artwork — your pattern pieces are cut from this image
                  </p>
                </div>
              ) : (
                <div className="flex-1 rounded-2xl bg-blush-50/60 border-2 border-dashed border-blush-200 flex flex-col items-center justify-center text-center p-8"
                  style={{ minHeight: 'clamp(200px, 38vh, 340px)' }}>
                  <Sparkles className="h-8 w-8 text-blush-300 mb-3" />
                  <p className="text-xs font-semibold text-blush-600">Your artwork will appear here</p>
                  <p className="text-[10px] text-slate-400 mt-1 max-w-[220px]">
                    Generate a collage below and the reference art will show up in this panel, beside your pattern.
                  </p>
                </div>
              )}
            </div>
          </div>
          {/* Right: Pattern canvas (8 cols) */}
          <div className="order-1 min-w-0 lg:order-2 lg:col-span-8">
            <div className="floral-card p-3 sm:p-4">
              {/* Canvas Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4 pb-3 border-b border-blush-100">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-bold text-slate-700 mr-1 flex items-center gap-1.5">
                    <Grid3X3 className="h-4 w-4 text-blush-500" />
                    Pattern
                  </span>
                  <span className="mx-0.5 text-blush-200">|</span>
                  <button onClick={() => setZoom(z => Math.min(z + 0.1, 3))} className="btn-floral-ghost p-1.5 max-sm:min-h-[44px] max-sm:min-w-[44px] max-sm:flex max-sm:items-center max-sm:justify-center"><ZoomIn className="h-4 w-4" /></button>
                  <span className="text-xs font-bold text-slate-600 w-10 text-center">{Math.round(zoom * 100)}%</span>
                  <button onClick={() => setZoom(z => Math.max(z - 0.1, 0.3))} className="btn-floral-ghost p-1.5 max-sm:min-h-[44px] max-sm:min-w-[44px] max-sm:flex max-sm:items-center max-sm:justify-center"><ZoomOut className="h-4 w-4" /></button>
                  <button onClick={() => setZoom(1)} className="btn-floral-ghost p-1.5 max-sm:min-h-[44px] max-sm:min-w-[44px] max-sm:flex max-sm:items-center max-sm:justify-center"><RotateCcw className="h-4 w-4" /></button>
                  <span className="mx-1 text-blush-200">|</span>
                  <button
                    onClick={handleReset}
                    className="px-3 py-1.5 max-sm:min-h-[44px] rounded-lg text-[10px] font-bold bg-red-50 text-red-600 border border-red-200 hover:bg-red-100 hover:text-red-700 transition-all flex items-center gap-1"
                    title="Clear all layers and start fresh"
                  >
                    <Trash2 className="h-3 w-3" /> Reset
                  </button>
                  <span className="mx-1 text-blush-200">|</span>
                  {/* Pattern style: gray-tone value guide (CollageQuilter), colored, or blank outlines */}
                  <div className="flex items-center gap-0.5 bg-blush-50 p-0.5 rounded-lg border border-blush-100">
                    {([['value', 'Value guide'], ['color', 'Colored'], ['outline', 'Outlines']] as const).map(([id, label]) => (
                      <button
                        key={id}
                        onClick={() => setPatternStyle(id)}
                        className={`px-2 py-1 max-sm:min-h-[44px] rounded-md text-[10px] font-semibold transition-all whitespace-nowrap ${
                          patternStyle === id
                            ? 'bg-white text-slate-800 shadow-sm ring-1 ring-blush-500'
                            : 'text-slate-500 hover:text-slate-700'
                        }`}
                        title={
                          id === 'value'
                            ? 'Gray-tone value guide — each piece shaded light/medium/dark so you can cut fabric of matching value (CollageQuilter style)'
                            : id === 'color'
                              ? 'Fill each piece with its true fabric color for on-screen fabric matching'
                              : 'Blank black-and-white outlines (coloring book)'
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <span className="mx-0.5 text-blush-200">|</span>
                  {/* Piece view: spread grid (no overlap) vs assembled artwork positions */}
                  <div className="flex items-center gap-0.5 bg-blush-50 p-0.5 rounded-lg border border-blush-100">
                    {([['spread', 'Spread pieces'], ['assembled', 'Assembled']] as const).map(([id, label]) => (
                      <button
                        key={id}
                        onClick={() => applyViewLayout(id)}
                        className={`px-2 py-1 max-sm:min-h-[44px] rounded-md text-[10px] font-semibold transition-all whitespace-nowrap ${
                          layoutView === id
                            ? 'bg-white text-slate-800 shadow-sm ring-1 ring-blush-500'
                            : 'text-slate-500 hover:text-slate-700'
                        }`}
                        title={
                          id === 'spread'
                            ? 'Spread pieces into a non-overlapping grid so nothing is hidden behind another cutout'
                            : 'Assemble pieces back at their original artwork positions (edge-to-edge reconstruction)'
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <span className="mx-0.5 text-blush-200">|</span>
                  {/* Larger work surface */}
                  <button
                    onClick={() => {
                      const next = canvasSize === CANVAS_WIDTH ? 950 : CANVAS_WIDTH;
                      setCanvasSize(next);
                      // re-lay current view against the new surface so pieces re-fit
                      setPlacedPieces(prev => layoutView === 'spread'
                        ? spreadPlacements(prev, next)
                        : prev.map(p => ({
                            ...p,
                            x: Math.max(0, Math.min(next - Math.max(40, p.piece.bounds.width * next), p.piece.bounds.x * next)),
                            y: Math.max(0, Math.min(next - Math.max(40, p.piece.bounds.height * next), p.piece.bounds.y * next)),
                          }))
                      );
                      setZoom(1);
                    }}
                    className={`px-2.5 py-1 max-sm:min-h-[44px] rounded-lg text-[10px] font-bold transition-all flex items-center gap-1 ${
                      canvasSize > CANVAS_WIDTH
                        ? 'bg-blush-500 text-white shadow-sm ring-1 ring-blush-600'
                        : 'bg-blush-50 text-slate-500 border border-blush-100 hover:text-slate-700'
                    }`}
                    title="Widen the work surface (Large) so there is real room to arrange; zoom/PDF scale with it"
                  >
                    <Grid3X3 className="h-3 w-3" />
                    {canvasSize > CANVAS_WIDTH ? 'Large' : 'Standard'}
                  </button>
                </div>
                <div className="flex items-center gap-1.5 text-xs text-blush-500 shrink-0">
                  <Grid3X3 className="h-3.5 w-3.5" />
                  <span>{placedPieces.length > 0 ? `${placedPieces.length} pieces · ` : ''}{layers.length} layers</span>
                </div>
              </div>

              {/* Editing Tools Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4 pb-3 border-b border-blush-100">
                <div className="flex flex-wrap items-center gap-1 bg-blush-50 p-1 rounded-xl border border-blush-100">
                  {TOOLS.map((tool) => (
                    <button
                      key={tool.id}
                      onClick={() => {
                        setActiveTool(tool.id);
                        if (tool.id !== 'mirror') setMirrorEnabled(false);
                      }}
                      className={`flex items-center gap-1 px-2.5 py-1.5 max-sm:min-h-[44px] max-sm:min-w-[44px] max-sm:justify-center rounded-lg text-[10px] font-semibold transition-all ${
                        activeTool === tool.id
                          ? 'bg-white text-slate-800 shadow-sm ring-1 ring-blush-500'
                          : 'text-slate-500 hover:text-slate-700'
                      }`}
                      title={tool.label}
                    >
                      {tool.icon}
                      <span className="hidden sm:inline">{tool.label}</span>
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {activeTool === 'mirror' && (
                    <button
                      onClick={() => setMirrorEnabled(!mirrorEnabled)}
                      className={`px-3 py-1.5 rounded-lg text-[10px] font-bold transition-all ${
                        mirrorEnabled ? 'bg-blush-500 text-white shadow-sm' : 'bg-blush-50 text-slate-500 border border-blush-100'
                      }`}
                    >
                      <FlipHorizontal className="h-3 w-3 inline mr-1" />
                      {mirrorEnabled ? 'Mirror ON' : 'Mirror OFF'}
                    </button>
                  )}
                  {activeTool === 'erase' && (
                    <span className="text-[10px] text-slate-500 italic">Click a layer to erase</span>
                  )}
                  {activeTool === 'clone' && (
                    <span className="text-[10px] text-slate-500 italic">Click a layer to duplicate</span>
                  )}
                  {activeTool === 'eyedropper' && (
                    <span className="text-[10px] text-slate-500 italic">Pick color from a layer</span>
                  )}
                  {activeTool === 'paint' && (
                    <span className="text-[10px] text-slate-500 italic">Cycle colors on click</span>
                  )}
                </div>
              </div>

              {/* Canvas Area — the 500 px work surface is scaled down to the card
                  width on a phone so the studio never widens the page. */}
              <div
                ref={canvasWrapRef}
                data-testid="collage-canvas-wrap"
                className="mx-auto w-full"
                style={{ maxWidth: `${canvasSize}px`, height: `${Math.round(canvasSize * canvasScale)}px` }}
              >
              <div
                ref={canvasRef}
                className="relative bg-white rounded-2xl border-2 border-dashed border-blush-200 overflow-hidden"
                style={{
                  height: `${canvasSize}px`,
                  width: `${canvasSize}px`,
                  transform: `scale(${canvasScale})`,
                  transformOrigin: 'top left',
                }}
                onPointerMove={handleCanvasPointerMove}
                onPointerUp={handleCanvasPointerUp}
                onPointerLeave={handleCanvasPointerUp}
                onDragOver={(e) => { if (trayDragId) e.preventDefault(); }}
                onDrop={handleCanvasDrop}
              >
                <div
                  ref={pieceSpaceRef}
                  className="absolute inset-0"
                  style={{
                    backgroundImage: 'linear-gradient(#fce7f3 1px, transparent 1px), linear-gradient(90deg, #fce7f3 1px, transparent 1px)',
                    backgroundSize: `${20 * zoom}px ${20 * zoom}px`,
                    transform: `scale(${zoom})`,
                    transformOrigin: 'center center',
                  }}
                >
                  {/* Reference art lives in its own persistent Artwork panel — no underlay here */}
                  {layers.sort((a, b) => a.zIndex - b.zIndex).map((layer) => {
                    const isEraseTool = activeTool === 'erase' && layer.id !== 'bg';
                    const isCloneTool = activeTool === 'clone' && layer.id !== 'bg';
                    const isPickTool = activeTool === 'eyedropper' && layer.id !== 'bg';
                    const isPaintTool = activeTool === 'paint';
                    const isMirrorTool = activeTool === 'mirror' && mirrorEnabled && layer.id !== 'bg';
                    const isInteractable = isEraseTool || isCloneTool || isPickTool || isPaintTool || isMirrorTool;

                    return (
                      <div
                        key={layer.id}
                        onClick={() => handleCanvasClick(layer.id)}
                        className={`absolute transition-shadow duration-200 sw-png-layer ${
                          selectedLayerId === layer.id && activeTool === 'select'
                            ? 'ring-2 ring-blush-500 ring-offset-2'
                            : isInteractable
                            ? 'cursor-pointer hover:ring-2 hover:ring-blush-400 hover:ring-offset-1'
                            : activeTool === 'select' || activeTool === 'mirror'
                            ? 'cursor-move'
                            : 'cursor-default'
                        }`}
                        style={{
                          left: layer.x,
                          top: layer.y,
                          width: layer.width,
                          height: layer.height,
                          transform: `rotate(${layer.rotation}deg)`,
                          opacity: layer.opacity,
                          zIndex: layer.zIndex,
                          backgroundColor: layer.color,
                          backgroundSize: layer.pattern === 'polka' ? '6px 6px' : layer.pattern === 'stripe' || layer.pattern === 'plaid' ? '' : '',
                          borderRadius: layer.id === 'bg' ? '0' : '12px',
                        }}
                      >
                        {layer.id !== 'bg' && (
                          <div data-export-hidden className="absolute -top-6 left-0 text-[9px] text-blush-500 font-medium whitespace-nowrap bg-white/80 px-1.5 py-0.5 rounded">
                            {layer.name}
                          </div>
                        )}
                        {/* Tool indicator badge */}
                        {isEraseTool && (
                          <div data-export-hidden className="absolute inset-0 flex items-center justify-center bg-rose-500/20 rounded-xl">
                            <Eraser className="h-6 w-6 text-rose-500 opacity-70" />
                          </div>
                        )}
                        {isCloneTool && (
                          <div data-export-hidden className="absolute inset-0 flex items-center justify-center bg-emerald-500/20 rounded-xl">
                            <Copy className="h-6 w-6 text-emerald-500 opacity-70" />
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {/* Scrapbook cutout pieces — assembled edge-to-edge at their original artwork
                      positions. Fill follows the selected pattern style: gray-tone value guide
                      (default, CollageQuilter convention), true fabric colors, or blank outlines. */}
                  {placedPieces.sort((a, b) => a.zIndex - b.zIndex).map((placed, placedIdx) => {
                    const w = placed.piece.bounds.width * canvasSize * placed.scale;
                    const h = placed.piece.bounds.height * canvasSize * placed.scale;
                    const isSelected = selectedPieceId === placed.instanceId && activeTool === 'select';
                    const placedOutline = placed.piece.outline || [];
                    const cxPct = placedOutline.length ? (placedOutline.reduce((s, [ox]) => s + ox, 0) / placedOutline.length) * 100 : 50;
                    const cyPct = placedOutline.length ? (placedOutline.reduce((s, [, oy]) => s + oy, 0) / placedOutline.length) * 100 : 50;
                    return (
                      <div
                        key={placed.instanceId}
                        data-export-piece
                        data-px={placed.piece.bounds.x * canvasSize}
                        data-py={placed.piece.bounds.y * canvasSize}
                        data-pw={w}
                        data-ph={h}
                        onPointerDown={(e) => handlePiecePointerDown(e, placed.instanceId)}
                        onDoubleClick={() => duplicatePlacedPiece(placed.instanceId)}
                        className={`absolute ${activeTool === 'select' ? 'cursor-move' : 'cursor-default'}`}
                        style={{
                          left: placed.x,
                          top: placed.y,
                          width: w,
                          height: h,
                          transform: `rotate(${placed.rotation}deg)`,
                          zIndex: 500 + placed.zIndex,
                          filter: dragState?.id === placed.instanceId ? 'drop-shadow(0 4px 8px rgba(190,24,93,0.35))' : undefined,
                        }}
                      >
                        {placed.piece.image ? (
                          <svg
                            className="absolute inset-0 w-full h-full pointer-events-none select-none"
                            viewBox="0 0 100 100"
                            preserveAspectRatio="none"
                          >
                            <polygon
                              points={(placed.piece.outline || []).map(([ox, oy]) => `${(ox * 100).toFixed(2)},${(oy * 100).toFixed(2)}`).join(' ')}
                              fill={patternFillHex(placed.piece.color)}
                              stroke="#111111"
                              strokeWidth={2}
                              strokeLinejoin="round"
                              style={{ vectorEffect: 'non-scaling-stroke' }}
                            />
                          </svg>
                        ) : (
                          <div
                            className="w-full h-full"
                            style={{ backgroundColor: patternFillHex(placed.piece.color), clipPath: outlineClipPath(placed.piece.outline) }}
                          />
                        )}
                        {/* Piece number — white halo keeps it readable on dark/colored fills */}
                        <span
                          data-export-hidden
                          className="absolute text-[10px] font-bold text-black pointer-events-none select-none"
                          style={{
                            left: `${cxPct}%`,
                            top: `${cyPct}%`,
                            transform: 'translate(-50%, -50%)',
                            textShadow: '0 0 2px #fff, 0 0 3px #fff, 0 0 4px #fff, 1px 1px 0 #fff, -1px 1px 0 #fff, 1px -1px 0 #fff, -1px -1px 0 #fff',
                          }}
                        >
                          {placedIdx + 1}
                        </span>
                        {/* Selection ring + label */}
                        {isSelected && (
                          <div data-export-hidden className="absolute inset-0 pointer-events-none">
                            <div className="absolute inset-0 ring-2 ring-blush-500 rounded-sm" />
                            <span className="absolute -top-5 left-0 text-[9px] font-bold text-white bg-blush-500 px-1.5 py-0.5 rounded whitespace-nowrap">
                              {placed.piece.label || 'Piece'}
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
              </div>
            </div>
          </div>
        </div>

        {/* Tools row: AI generator · piece tray · layers */}
        <div className="mt-6 sm:mt-8 grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-8">
          <div className="min-w-0 lg:col-span-4 space-y-6">
            {/* AI Generation Panel */}
            <div className="floral-card p-5">
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-bold text-slate-700 text-sm flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-blush-500" />
                  Collage Generator
                </h3>
              </div>

              <div className="flex border-b border-blush-100 mb-4">
                <button onClick={() => setActiveTab('prompt')} disabled={isGenerating}
                  className={`flex-1 pb-2 max-sm:min-h-[44px] text-[10px] font-bold text-center border-b-2 transition-all ${
                    activeTab === 'prompt' ? 'border-blush-600 text-blush-700' : 'border-transparent text-slate-400'
                  }`}>
                  <Sparkles className="h-3.5 w-3.5 inline mr-1" /> Text-to-Collage
                </button>
                <button onClick={() => setActiveTab('image')} disabled={isGenerating}
                  className={`flex-1 pb-2 max-sm:min-h-[44px] text-[10px] font-bold text-center border-b-2 transition-all ${
                    activeTab === 'image' ? 'border-blush-600 text-blush-700' : 'border-transparent text-slate-400'
                  }`}>
                  <Image className="h-3.5 w-3.5 inline mr-1" /> Image-to-Collage
                </button>
              </div>

              {activeTab === 'prompt' ? (
                <div>
                  <p className="text-[11px] text-slate-500 mb-3">Describe your coloring page and the studio will trace it into cut pieces for your quilt.</p>
                  <form onSubmit={triggerTextGeneration} className="space-y-3">
                    <textarea rows={3} disabled={isGenerating} value={promptInput}
                      onChange={(e) => setPromptInput(e.target.value)}
                      placeholder="e.g., A floral garden with pink roses and green leaves on a white background"
                      className="w-full rounded-xl border-blush-100 text-sm text-slate-800 shadow-sm focus:border-blush-500 focus:ring-blush-500 disabled:opacity-50 placeholder:text-blush-300" />
                    {isStudioTier && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={premiumModel}
                          onClick={() => setPremiumModel(v => !v)}
                          disabled={isGenerating}
                          title="Higher-quality pro model (~2x image cost)."
                          className={`relative inline-flex h-4 w-8 shrink-0 items-center rounded-full border border-transparent transition-colors duration-200 focus:outline-none disabled:opacity-50 ${premiumModel ? 'bg-purple-500' : 'bg-slate-200'}`}
                        >
                          <span className={`pointer-events-none inline-block h-3 w-3 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${premiumModel ? 'translate-x-4' : 'translate-x-0.5'}`} />
                        </button>
                        <span className="text-[10px] text-slate-500">
                          Premium art model
                          <span className="text-slate-400"> — Higher-quality pro model (~2x image cost)</span>
                        </span>
                      </div>
                    )}
                    {isGenerating ? (
                      <div className="space-y-2 p-3 bg-blush-50 rounded-xl border border-blush-100">
                        <div className="flex items-center gap-2 text-[11px] text-blush-700 font-semibold">
                          <div className="h-2 w-2 rounded-full bg-blush-500 animate-pulse" />
                          <span className="flex-1">{progressPhase}</span>
                          <span>{Math.min(generatorProgress, 100)}%</span>
                        </div>
                        <div className="w-full bg-blush-100 h-2 rounded-full overflow-hidden">
                          <div className="bg-gradient-to-r from-blush-400 to-blush-500 h-full transition-all duration-300 ease-out rounded-full" style={{ width: `${generatorProgress}%` }} />
                        </div>
                        <p className="text-[10px] text-blush-500">{premiumModel && isStudioTier ? 'Generating your collage art with the premium art model — this can take 1–3 minutes…' : 'Generating your collage art — this usually takes about a minute…'}</p>
                      </div>
                    ) : (
                      <button type="submit" disabled={!promptInput.trim()}
                        className="w-full rounded-xl bg-gradient-to-r from-blush-500 to-blush-400 px-4 py-2.5 max-sm:min-h-[44px] text-xs font-semibold text-white shadow-sm hover:from-blush-600 hover:to-blush-500 disabled:bg-slate-100 disabled:text-slate-400 flex items-center justify-center gap-2 transition-all">
                        <Play className="h-3.5 w-3.5" /> Generate Collage
                      </button>
                    )}
                  </form>
                  {aiResult && !isGenerating && activeTab === 'prompt' && (
                    <button onClick={triggerTextGeneration as any}
                      className="w-full mt-2 rounded-xl border border-blush-200 px-4 py-2 max-sm:min-h-[44px] text-[10px] font-semibold text-blush-600 hover:bg-blush-50 flex items-center justify-center gap-2 transition-all">
                      <RefreshCw className="h-3 w-3" /> Regenerate
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  <p className="text-[11px] text-slate-500">Upload an image and the studio will trace it into cuttable pieces for your collage.</p>
                  {!uploadedFile ? (
                    <div onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop}
                      className={`border-2 border-dashed rounded-xl p-5 text-center transition-all ${
                        isDraggingOver ? 'border-blush-500 bg-blush-50/50' : 'border-blush-200 hover:bg-blush-50/50'
                      }`}>
                      <input type="file" id="collage-file-upload" className="hidden" accept="image/*" onChange={handleFileChange} />
                      <label htmlFor="collage-file-upload" className="cursor-pointer block space-y-2">
                        <UploadCloud className="h-7 w-7 mx-auto text-blush-400" />
                        <span className="block text-xs font-bold text-slate-700">Drag & drop here</span>
                        <span className="block text-[10px] text-slate-400">or click to browse (PNG, JPG)</span>
                      </label>
                    </div>
                  ) : (
                    <div className="p-3 bg-blush-50/50 rounded-xl border border-blush-100 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className="h-9 w-9 rounded bg-blush-100 flex items-center justify-center text-blush-600 shrink-0 font-bold text-xs uppercase">IMG</div>
                        <div className="overflow-hidden">
                          <p className="text-xs font-bold text-slate-800 truncate">{uploadedFile.name}</p>
                          <p className="text-[10px] text-slate-500">{uploadedFile.size}</p>
                        </div>
                      </div>
                      <button onClick={handleRemoveFile} disabled={isGenerating}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-all shrink-0">
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                  <form onSubmit={triggerImageGeneration} className="space-y-3">
                    {isGenerating ? (
                      <div className="space-y-2 p-3 bg-blush-50 rounded-xl border border-blush-100">
                        <div className="flex items-center gap-2 text-[11px] text-blush-700 font-semibold">
                          <div className="h-2 w-2 rounded-full bg-blush-500 animate-pulse" />
                          <span className="flex-1">{progressPhase}</span>
                          <span>{Math.min(generatorProgress, 100)}%</span>
                        </div>
                        <div className="w-full bg-blush-100 h-2 rounded-full overflow-hidden">
                          <div className="bg-gradient-to-r from-blush-400 to-blush-500 h-full transition-all duration-300 ease-out rounded-full" style={{ width: `${generatorProgress}%` }} />
                        </div>
                        <p className="text-[10px] text-blush-500">Generating your collage art — this usually takes about a minute…</p>
                      </div>
                    ) : (
                      <button type="submit" disabled={!uploadedFile}
                        className="w-full rounded-xl bg-gradient-to-r from-blush-500 to-blush-400 px-4 py-2.5 max-sm:min-h-[44px] text-xs font-semibold text-white shadow-sm hover:from-blush-600 hover:to-blush-500 disabled:bg-slate-100 disabled:text-slate-400 flex items-center justify-center gap-2 transition-all">
                        <Play className="h-3.5 w-3.5" /> Convert to Collage
                      </button>
                    )}
                  </form>
                </div>
              )}

              {aiResult && !isGenerating && (
                aiResult.isFallback ? (
                  <div className="mt-3 p-3 bg-amber-50 rounded-xl border border-amber-200 flex items-start gap-3">
                    <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0" />
                    <p className="text-[11px] text-amber-800">
                      <strong>Generation hiccup — placeholder shown.</strong>{' '}
                      The image service didn't return artwork this time, so the pieces below are a
                      temporary placeholder, not your real design. Please try generating again.
                    </p>
                  </div>
                ) : (
                <div className={`mt-3 p-3 rounded-xl border flex items-start gap-3 ${hasResultContent ? 'bg-emerald-50 border-emerald-100' : 'bg-amber-50 border-amber-200'}`}>
                  {hasResultContent
                    ? <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
                    : <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0" />}
                  <p className={`text-[11px] ${hasResultContent ? 'text-emerald-800' : 'text-amber-800'}`}>
                    <strong>{hasResultContent ? 'Success!' : 'No cut pieces found.'}</strong>{' '}
                    {hasResultContent
                      ? (resultPieceCount > 0
                        ? `${resultPieceCount} cut pieces assembled into your collage. Drag any piece to fine-tune, or use the tray below.`
                        : `${resultLayers.length} layers generated. Click "Apply to Canvas" above to use them.`)
                      : 'Nothing on this page could be traced into cuttable shapes, so your canvas is unchanged. A page with clear dark outlines on a plain background works best — or draw the pieces yourself in the Designer.'}
                  </p>
                </div>
                )
              )}

              {aiError && (
                <div className="mt-3 p-3 bg-rose-50 rounded-xl border border-rose-100 flex items-start gap-3">
                  <AlertTriangle className="h-5 w-5 text-rose-600 shrink-0" />
                  <p className="text-[11px] text-rose-800">{aiError}</p>
                </div>
              )}

              {aiResult && !isGenerating && aiResult.pieces && aiResult.pieces.length > 0 && (
                <div className="mt-3 pt-3 border-t border-blush-100">
                  <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-2">Generated Pieces ({aiResult.pieces.length})</p>
                  <div className="space-y-1 max-h-28 overflow-y-auto">
                    {aiResult.pieces.map((piece) => (
                      <div key={piece.id} className="flex items-center gap-2 text-[10px] text-slate-600">
                        <div className="w-3 h-3 rounded border border-blush-100 shrink-0" style={{ backgroundColor: piece.color }} />
                        <span className="font-medium truncate">{piece.label}</span>
                        <span className="text-slate-400 ml-auto">{Math.round(piece.bounds.width * canvasSize)}×{Math.round(piece.bounds.height * canvasSize)}px</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {aiResult && !isGenerating && resultLayers.length > 1 && resultPieceCount === 0 && (
                <div className="mt-3 pt-3 border-t border-blush-100">
                  <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-2">Generated Layers</p>
                  <div className="space-y-1 max-h-28 overflow-y-auto">
                    {resultLayers.filter(l => l.id !== 'bg').map((layer) => (
                      <div key={layer.id} className="flex items-center gap-2 text-[10px] text-slate-600">
                        <div className="w-3 h-3 rounded border border-blush-100 shrink-0" style={{ backgroundColor: layer.color }} />
                        <span className="font-medium truncate">{layer.name}</span>
                        <span className="text-slate-400 ml-auto">{layer.pattern}, {Math.round(layer.width)}×{Math.round(layer.height)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
          <div className="min-w-0 lg:col-span-4 space-y-6">

            {/* Scrapbook Piece Tray */}
            {availablePieces.length > 0 && (
              <div className="floral-card p-5">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="font-bold text-slate-700 text-sm flex items-center gap-2">
                    <Scissors className="h-4 w-4 text-blush-500 -rotate-45" />
                    Scrapbook Pieces
                  </h3>
                  <span className="text-[10px] text-slate-400">{availablePieces.length} cutouts</span>
                </div>
                <p className="text-[10px] text-slate-500 mb-3">
                  Drag a piece onto the canvas (or click to add). Double-click a placed piece to duplicate it.
                </p>
                <div className="grid grid-cols-3 gap-2">
                  {availablePieces.map((piece) => (
                    <div
                      key={piece.id}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData('text/piece-id', piece.id);
                        e.dataTransfer.effectAllowed = 'copy';
                        setTrayDragId(piece.id);
                      }}
                      onDragEnd={() => setTrayDragId(null)}
                      onClick={() => addPieceToCanvas(piece)}
                      className={`group relative aspect-square rounded-xl border overflow-hidden cursor-grab hover:ring-2 hover:ring-blush-400 transition-all bg-blush-50 ${
                        trayDragId === piece.id ? 'opacity-60 ring-2 ring-blush-500' : ''
                      }`}
                      title={`${piece.label} — drag to canvas or click to add`}
                    >
                      {piece.image ? (
                        <img
                          src={piece.image}
                          alt={piece.label || 'piece'}
                          draggable={false}
                          className="w-full h-full object-cover select-none pointer-events-none"
                          style={{ clipPath: outlineClipPath(piece.outline) }}
                        />
                      ) : (
                        <div className="w-full h-full" style={{ backgroundColor: piece.color, clipPath: outlineClipPath(piece.outline) }} />
                      )}
                      <span className="absolute bottom-0 inset-x-0 text-[8px] font-semibold text-white bg-slate-900/50 backdrop-blur-sm px-1 py-0.5 text-center truncate">
                        {piece.label || 'Piece'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Selected Piece Inspector */}
            {(() => {
              const sel = placedPieces.find(p => p.instanceId === selectedPieceId);
              if (!sel) return null;
              return (
                <div className="floral-card p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="font-bold text-slate-700 text-sm flex items-center gap-2">
                      <Move className="h-4 w-4 text-blush-500" />
                      {sel.piece.label || 'Piece'}
                    </h3>
                    <div className="flex items-center gap-1">
                      <button onClick={() => duplicatePlacedPiece(sel.instanceId)} className="p-1.5 max-sm:min-h-[44px] max-sm:min-w-[44px] max-sm:flex max-sm:items-center max-sm:justify-center rounded-lg text-slate-400 hover:text-blush-600 hover:bg-blush-50" title="Duplicate">
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                      <button onClick={() => bringPieceToFront(sel.instanceId)} className="p-1.5 max-sm:min-h-[44px] max-sm:min-w-[44px] max-sm:flex max-sm:items-center max-sm:justify-center rounded-lg text-slate-400 hover:text-blush-600 hover:bg-blush-50" title="Bring to front">
                        <GripVertical className="h-3.5 w-3.5" />
                      </button>
                      <button onClick={() => removePlacedPiece(sel.instanceId)} className="p-1.5 max-sm:min-h-[44px] max-sm:min-w-[44px] max-sm:flex max-sm:items-center max-sm:justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50" title="Delete piece">
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1 block">Scale</label>
                      <input type="range" min="20" max="300" value={Math.round(sel.scale * 100)}
                        onChange={(e) => updatePlacedPiece(sel.instanceId, { scale: Number(e.target.value) / 100 })}
                        className="w-full accent-blush-500 max-sm:h-11" />
                      <span className="text-[9px] text-slate-400">{Math.round(sel.scale * 100)}%</span>
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1 block">Rotate</label>
                      <input type="range" min="-180" max="180" value={Math.round(sel.rotation)}
                        onChange={(e) => updatePlacedPiece(sel.instanceId, { rotation: Number(e.target.value) })}
                        className="w-full accent-blush-500 max-sm:h-11" />
                      <span className="text-[9px] text-slate-400">{Math.round(sel.rotation)}°</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 text-[10px] text-slate-500">
                    <div className="w-4 h-4 rounded border border-blush-100" style={{ backgroundColor: sel.piece.color }} />
                    <span>{sel.piece.color} · {Math.round(Math.max(40, sel.piece.bounds.width * canvasSize) * sel.scale)}×{Math.round(Math.max(40, sel.piece.bounds.height * canvasSize) * sel.scale)}px</span>
                  </div>
                </div>
              );
            })()}
          </div>
          <div className="min-w-0 lg:col-span-4 space-y-6">

            {/* Layers Panel */}
            <div className="floral-card p-5">
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-bold text-slate-700 text-sm flex items-center gap-2">
                  <Layers className="h-4 w-4 text-blush-500" />
                  Layers
                </h3>
                <button onClick={addLayer} className="btn-floral-ghost p-1 max-sm:min-h-[44px] max-sm:min-w-[44px] max-sm:flex max-sm:items-center max-sm:justify-center">
                  <Plus className="h-4 w-4" />
                </button>
              </div>
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {layers.sort((a, b) => b.zIndex - a.zIndex).map((layer) => (
                  <div
                    key={layer.id}
                    onClick={() => {
                      if (activeTool === 'select' || activeTool === 'mirror') {
                        setSelectedLayerId(layer.id);
                      }
                    }}
                    className={`flex items-center gap-2.5 p-2 rounded-xl cursor-pointer transition-all text-xs ${
                      selectedLayerId === layer.id
                        ? 'bg-blush-50 border border-blush-200'
                        : 'hover:bg-slate-50 border border-transparent'
                    }`}
                  >
                    <div className="w-6 h-6 rounded border border-blush-100" style={{ backgroundColor: layer.color }} />
                    <span className="font-medium text-slate-700 flex-1">{layer.name}</span>
                    <span className="text-[10px] text-slate-400">z:{layer.zIndex}</span>
                    {layer.id !== 'bg' && (
                      <button onClick={(e) => { e.stopPropagation(); deleteLayer(layer.id); }} className="text-slate-300 hover:text-rose-500 max-sm:min-h-[44px] max-sm:min-w-[44px] max-sm:flex max-sm:items-center max-sm:justify-center">
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Inspector Panel */}
            {selectedLayer && (
              <div className="floral-card p-5 space-y-4">
                <h3 className="font-bold text-slate-700 text-sm flex items-center gap-2">
                  <Palette className="h-4 w-4 text-blush-500" />
                  {selectedLayer.name}
                </h3>

                {/* Color */}
                <div>
                  <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1.5 block">Color</label>
                  <div className="flex flex-wrap gap-1.5">
                    {FABRIC_COLORS.map((c) => (
                      <button
                        key={c}
                        onClick={() => updateLayer(selectedLayer.id, { color: c })}
                        className={`h-6 w-6 max-sm:h-11 max-sm:w-11 rounded-full border-2 transition-all ${
                          selectedLayer.color === c ? 'border-blush-500 scale-110' : 'border-transparent hover:scale-110'
                        }`}
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </div>
                </div>

                {/* Texture */}
                <div>
                  <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1.5 block">Texture</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {FABRIC_TEXTURES.map((t) => (
                      <button
                        key={t.id}
                        onClick={() => updateLayer(selectedLayer.id, { pattern: t.id })}
                        className={`p-2 rounded-lg border text-[10px] font-medium transition-all ${
                          selectedLayer.pattern === t.id
                            ? 'border-blush-500 bg-blush-50 text-blush-700'
                            : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        <div className={`h-4 w-full rounded mb-1 ${t.class}`} style={{ color: selectedLayer.color }} />
                        {t.name}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Transform */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1 block">Width</label>
                    <input type="range" min="30" max="300" value={selectedLayer.width}
                      onChange={(e) => updateLayer(selectedLayer.id, { width: Number(e.target.value) })}
                      className="w-full accent-blush-500 max-sm:h-11" />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1 block">Height</label>
                    <input type="range" min="30" max="300" value={selectedLayer.height}
                      onChange={(e) => updateLayer(selectedLayer.id, { height: Number(e.target.value) })}
                      className="w-full accent-blush-500 max-sm:h-11" />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1 block">Rotate</label>
                    <input type="range" min="-180" max="180" value={selectedLayer.rotation}
                      onChange={(e) => updateLayer(selectedLayer.id, { rotation: Number(e.target.value) })}
                      className="w-full accent-blush-500 max-sm:h-11" />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1 block">Opacity</label>
                    <input type="range" min="0" max="100" value={selectedLayer.opacity * 100}
                      onChange={(e) => updateLayer(selectedLayer.id, { opacity: Number(e.target.value) / 100 })}
                      className="w-full accent-blush-500 max-sm:h-11" />
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
