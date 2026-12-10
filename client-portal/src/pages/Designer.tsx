import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  Download, Layers, Palette, RotateCcw,
  ArrowLeft,
  Scissors, Square, ZoomIn, ZoomOut, AlertTriangle,
  Copy, Eraser, Paintbrush, Pipette, FlipHorizontal, MousePointer2, Type, Ruler,
  RectangleHorizontal, Circle, Minus, PaintBucket, Hand, Triangle, Trash2,
  Upload, Eye, Sparkles, Loader2, Save, FolderOpen, ChevronDown, Undo2, Redo2, Maximize
} from 'lucide-react';
import StitchGrid, { DmcLegend } from '../components/StitchGrid';
import { useIsDesktop } from '../hooks/useIsDesktop';
import PhoneTopBar from '../components/designer/PhoneTopBar';
import CanvasToolbar from '../components/designer/CanvasToolbar';
import BottomBar from '../components/designer/BottomBar';
import BottomSheet from '../components/designer/BottomSheet';
import { ThreadBoxPanel, StitchStylePicker } from '../components/designer/panels/ColourPanel';
import { ToolButtons } from '../components/designer/panels/ToolsPanel';
import CanvasPanel from '../components/designer/panels/CanvasPanel';
import AiPanel, { AiStatusFooter } from '../components/designer/panels/AiPanel';
import FilePanel from '../components/designer/panels/FilePanel';
import ConfirmPanel from '../components/designer/ConfirmPanel';
import { pushSnapshot, popSnapshot, type HistorySnapshot } from '../utils/history';
import type { StitchGridData, StitchCell } from '../components/StitchGrid';
import { describeAiGenerationError, allowanceWasRefunded, refundedUnitNotice } from '../utils/aiGenerationErrors';
import { generationCostNotice, type AIUsageSnapshot } from '../utils/aiGenerationAllowance';
import { FONTS, renderTextToGrid } from '../components/FontGlyphs';
import { exportPatternToPdf } from '../utils/pdfExport';
import { stampShape, type ClipartShape } from '../data/shapes';
import ShapePicker from '../components/ShapePicker';
import { api, type SavedPatternSummary, type SavedPatternCell } from '../services/api';
import type { ProductGuide, ProductGuideType } from '../data/guides';
import { stockingPointsInBox } from '../data/guides';
import {
  maskGridVerdict,
  MASK_FOR_INFERRED_SHAPE,
  MASK_MIN_GRID,
  type MaskKind,
} from '../data/maskMinGrid';
import {
  applyBasicOption,
  basicOptionsFor,
  basicOptionsHeading,
  BASIC_OPTIONS_COST_NOTE,
} from '../data/basicOptions';

interface StitchStyle { id: string; name: string; description: string; }

type EditTool = 'select' | 'mirror' | 'erase' | 'clone' | 'eyedropper' | 'paint' | 'alphabet' | 'rectangle' | 'circle' | 'line' | 'fill' | 'pan' | 'half';

/** The phone sheet's five tabs — every desktop control lives in one of them. */
type PhoneSheetTab = 'colour' | 'tools' | 'canvas' | 'ai' | 'file';
type PhoneSheet = 'closed' | PhoneSheetTab;

const COLORS = [
  // Default (first) swatch stays Rose Red so a fresh canvas paints visibly.
  { name: 'Rose Red', hex: '#e11d48' },
  // Whites & creams
  { name: 'White', hex: '#ffffff' }, { name: 'Winter White', hex: '#f8f6f0' },
  { name: 'Vanilla', hex: '#f5efe6' }, { name: 'Warm Cream', hex: '#fef3c7' },
  // Grays & neutrals
  { name: 'Light Gray', hex: '#e5e7eb' }, { name: 'Silver', hex: '#cbd5e1' },
  { name: 'Medium Gray', hex: '#94a3b8' }, { name: 'Charcoal', hex: '#475569' },
  { name: 'Pitch Black', hex: '#1e293b' },
  // Pinks & reds
  { name: 'Baby Pink', hex: '#fbcfe8' }, { name: 'Blush Pink', hex: '#f9a8d4' },
  { name: 'Scarlet', hex: '#ef4444' },
  { name: 'Crimson', hex: '#b91c1c' }, { name: 'Deep Maroon', hex: '#7f1d1d' },
  // Peaches & oranges
  { name: 'Peach', hex: '#fed7aa' }, { name: 'Coral', hex: '#fb923c' },
  { name: 'Orange', hex: '#f97316' }, { name: 'Sunset Gold', hex: '#d97706' },
  // Yellows
  { name: 'Butter Yellow', hex: '#fde68a' }, { name: 'Lemon', hex: '#facc15' },
  { name: 'Goldenrod', hex: '#ca8a04' },
  // Greens
  { name: 'Mint', hex: '#a7f3d0' }, { name: 'Sage', hex: '#d9f99d' },
  { name: 'Leaf Green', hex: '#4ade80' }, { name: 'Forest Green', hex: '#16a34a' },
  { name: 'Emerald', hex: '#059669' }, { name: 'Deep Forest', hex: '#14532d' },
  // Blues
  { name: 'Powder Blue', hex: '#bfdbfe' }, { name: 'Sky Blue', hex: '#7dd3fc' },
  { name: 'Ocean Blue', hex: '#0284c7' }, { name: 'Royal Blue', hex: '#2563eb' },
  { name: 'Navy', hex: '#1e40af' }, { name: 'Deep Navy', hex: '#172554' },
  // Purples & lavenders
  { name: 'Lavender', hex: '#e9d5ff' }, { name: 'Periwinkle', hex: '#c7d2fe' },
  { name: 'Royal Violet', hex: '#7c3aed' }, { name: 'Deep Purple', hex: '#6b21a8' },
  // Browns & tans
  { name: 'Tan', hex: '#d2b48c' }, { name: 'Camel', hex: '#c19a6b' },
  { name: 'Brown', hex: '#92400e' }, { name: 'Dark Brown', hex: '#5b3a1e' },
];

// DMC thread color palette for image-to-grid conversion (~80 colors)
const DMC_PALETTE: { code: string; name: string; r: number; g: number; b: number }[] = [
  // Reds
  { code: 'DMC 321', name: 'Christmas Red', r: 201, g: 38, b: 45 },
  { code: 'DMC 304', name: 'Red - Medium', r: 183, g: 44, b: 49 },
  { code: 'DMC 309', name: 'Rose - Dark', r: 215, g: 82, b: 95 },
  { code: 'DMC 3326', name: 'Rose - Light', r: 236, g: 141, b: 148 },
  { code: 'DMC 3713', name: 'Salmon - Very Light', r: 249, g: 206, b: 196 },
  { code: 'DMC 347', name: 'Salmon - Dark', r: 191, g: 45, b: 45 },
  { code: 'DMC 351', name: 'Coral', r: 233, g: 99, b: 94 },
  { code: 'DMC 353', name: 'Peach', r: 249, g: 175, b: 161 },
  { code: 'DMC 666', name: 'Red - Bright', r: 213, g: 36, b: 43 },
  { code: 'DMC 817', name: 'Red - Very Dark', r: 187, g: 5, b: 31 },
  // Pinks
  { code: 'DMC 3687', name: 'Mauve - Light', r: 206, g: 127, b: 146 },
  { code: 'DMC 3688', name: 'Mauve - Medium', r: 188, g: 110, b: 127 },
  { code: 'DMC 3689', name: 'Mauve - Dark', r: 167, g: 97, b: 113 },
  { code: 'DMC 3705', name: 'Watermelon - Dark', r: 255, g: 83, b: 87 },
  { code: 'DMC 3706', name: 'Watermelon - Medium', r: 255, g: 103, b: 106 },
  { code: 'DMC 3801', name: 'Watermelon - Light', r: 255, g: 118, b: 121 },
  { code: 'DMC 3833', name: 'Raspberry', r: 211, g: 94, b: 116 },
  { code: 'DMC 3823', name: 'Yellow - Ultra Pale', r: 254, g: 243, b: 205 },
  // Oranges
  { code: 'DMC 334', name: 'Blue - Medium Baby', r: 112, g: 162, b: 190 },
  { code: 'DMC 606', name: 'Orange - Bright', r: 243, g: 58, b: 11 },
  { code: 'DMC 608', name: 'Orange - Bright', r: 255, g: 91, b: 0 },
  { code: 'DMC 740', name: 'Tangerine', r: 222, g: 106, b: 27 },
  { code: 'DMC 741', name: 'Tangerine - Medium', r: 255, g: 126, b: 0 },
  { code: 'DMC 742', name: 'Tangerine - Light', r: 255, g: 161, b: 51 },
  { code: 'DMC 946', name: 'Burnt Orange - Medium', r: 244, g: 98, b: 0 },
  { code: 'DMC 947', name: 'Burnt Orange', r: 255, g: 118, b: 51 },
  // Yellows
  { code: 'DMC 307', name: 'Lemon', r: 253, g: 236, b: 15 },
  { code: 'DMC 444', name: 'Yellow - Dark', r: 255, g: 211, b: 0 },
  { code: 'DMC 445', name: 'Yellow - Light', r: 255, g: 251, b: 139 },
  { code: 'DMC 725', name: 'Topaz - Medium Light', r: 255, g: 200, b: 90 },
  { code: 'DMC 726', name: 'Topaz - Light', r: 253, g: 215, b: 100 },
  { code: 'DMC 727', name: 'Topaz - Very Light', r: 255, g: 240, b: 152 },
  { code: 'DMC 728', name: 'Topaz', r: 233, g: 175, b: 50 },
  { code: 'DMC 743', name: 'Yellow - Medium', r: 254, g: 220, b: 148 },
  { code: 'DMC 744', name: 'Yellow - Pale', r: 255, g: 229, b: 135 },
  { code: 'DMC 745', name: 'Yellow - Light Pale', r: 255, g: 235, b: 169 },
  { code: 'DMC 3820', name: 'Straw - Dark', r: 188, g: 143, b: 77 },
  { code: 'DMC 3821', name: 'Straw', r: 220, g: 167, b: 62 },
  { code: 'DMC 3827', name: 'Golden Brown - Pale', r: 244, g: 192, b: 118 },
  // Greens
  { code: 'DMC 334', name: 'Blue - Medium Baby', r: 112, g: 162, b: 190 },
  { code: 'DMC 3345', name: 'Hunter Green - Dark', r: 63, g: 87, b: 70 },
  { code: 'DMC 3346', name: 'Hunter Green', r: 85, g: 111, b: 63 },
  { code: 'DMC 3347', name: 'Yellow Green - Medium', r: 113, g: 138, b: 60 },
  { code: 'DMC 3348', name: 'Yellow Green - Light', r: 201, g: 217, b: 137 },
  { code: 'DMC 469', name: 'Avocado Green', r: 108, g: 124, b: 58 },
  { code: 'DMC 470', name: 'Avocado Green - Light', r: 137, g: 153, b: 78 },
  { code: 'DMC 471', name: 'Avocado Green - Very Light', r: 164, g: 181, b: 98 },
  { code: 'DMC 472', name: 'Avocado Green - Ultra Light', r: 208, g: 225, b: 137 },
  { code: 'DMC 699', name: 'Green', r: 5, g: 108, b: 60 },
  { code: 'DMC 700', name: 'Green - Bright', r: 47, g: 122, b: 62 },
  { code: 'DMC 701', name: 'Green - Light', r: 89, g: 146, b: 77 },
  { code: 'DMC 702', name: 'Kelly Green', r: 64, g: 152, b: 64 },
  { code: 'DMC 703', name: 'Chartreuse', r: 129, g: 172, b: 64 },
  { code: 'DMC 704', name: 'Chartreuse - Bright', r: 160, g: 198, b: 68 },
  { code: 'DMC 909', name: 'Emerald Green - Very Dark', r: 31, g: 83, b: 70 },
  { code: 'DMC 910', name: 'Emerald Green - Dark', r: 41, g: 104, b: 75 },
  { code: 'DMC 911', name: 'Emerald Green - Medium', r: 24, g: 126, b: 80 },
  { code: 'DMC 912', name: 'Emerald Green - Light', r: 61, g: 153, b: 107 },
  { code: 'DMC 913', name: 'Nile Green - Medium', r: 116, g: 179, b: 140 },
  // Blues
  { code: 'DMC 311', name: 'Blue - Medium Navy', r: 28, g: 56, b: 97 },
  { code: 'DMC 312', name: 'Blue - Very Dark Navy', r: 30, g: 51, b: 102 },
  { code: 'DMC 322', name: 'Blue - Dark', r: 63, g: 96, b: 149 },
  { code: 'DMC 333', name: 'Blue Violet - Dark', r: 87, g: 62, b: 144 },
  { code: 'DMC 336', name: 'Blue - Navy', r: 34, g: 55, b: 103 },
  { code: 'DMC 340', name: 'Blue Violet - Medium', r: 138, g: 108, b: 189 },
  { code: 'DMC 341', name: 'Blue Violet - Light', r: 164, g: 140, b: 211 },
  { code: 'DMC 3743', name: 'Blue Violet - Very Light', r: 212, g: 203, b: 218 },
  { code: 'DMC 517', name: 'Wedgewood - Dark', r: 46, g: 135, b: 175 },
  { code: 'DMC 518', name: 'Wedgewood - Light', r: 77, g: 150, b: 183 },
  { code: 'DMC 519', name: 'Sky Blue', r: 118, g: 182, b: 208 },
  { code: 'DMC 775', name: 'Blue - Very Light Baby', r: 205, g: 229, b: 239 },
  { code: 'DMC 798', name: 'Delft Blue - Dark', r: 64, g: 100, b: 163 },
  { code: 'DMC 799', name: 'Delft Blue - Medium', r: 98, g: 137, b: 190 },
  { code: 'DMC 800', name: 'Delft Blue - Pale', r: 170, g: 196, b: 223 },
  { code: 'DMC 820', name: 'Royal Blue - Very Dark', r: 17, g: 51, b: 118 },
  { code: 'DMC 823', name: 'Navy Blue - Dark', r: 17, g: 34, b: 83 },
  { code: 'DMC 824', name: 'Blue - Very Dark', r: 41, g: 67, b: 135 },
  { code: 'DMC 825', name: 'Blue - Dark', r: 66, g: 98, b: 159 },
  { code: 'DMC 826', name: 'Blue - Medium', r: 96, g: 134, b: 189 },
  { code: 'DMC 827', name: 'Blue - Very Light', r: 185, g: 212, b: 234 },
  { code: 'DMC 939', name: 'Navy Blue - Very Dark', r: 15, g: 24, b: 52 },
  { code: 'DMC 995', name: 'Electric Blue - Dark', r: 40, g: 112, b: 179 },
  { code: 'DMC 996', name: 'Electric Blue - Medium', r: 56, g: 146, b: 211 },
  // Purples
  { code: 'DMC 208', name: 'Lavender - Very Dark', r: 141, g: 104, b: 175 },
  { code: 'DMC 209', name: 'Lavender - Dark', r: 163, g: 126, b: 192 },
  { code: 'DMC 210', name: 'Lavender - Medium', r: 185, g: 154, b: 211 },
  { code: 'DMC 211', name: 'Lavender - Light', r: 215, g: 193, b: 229 },
  { code: 'DMC 550', name: 'Violet - Very Dark', r: 88, g: 54, b: 109 },
  { code: 'DMC 552', name: 'Violet - Medium', r: 124, g: 82, b: 148 },
  { code: 'DMC 553', name: 'Violet', r: 151, g: 101, b: 174 },
  { code: 'DMC 554', name: 'Violet - Light', r: 195, g: 158, b: 208 },
  // Browns
  { code: 'DMC 300', name: 'Mahogany - Very Dark', r: 111, g: 47, b: 0 },
  { code: 'DMC 301', name: 'Mahogany - Medium', r: 179, g: 97, b: 46 },
  { code: 'DMC 400', name: 'Mahogany - Dark', r: 143, g: 67, b: 22 },
  { code: 'DMC 402', name: 'Mahogany - Very Light', r: 247, g: 167, b: 119 },
  { code: 'DMC 433', name: 'Brown - Medium', r: 122, g: 62, b: 34 },
  { code: 'DMC 434', name: 'Brown - Light', r: 153, g: 83, b: 52 },
  { code: 'DMC 435', name: 'Brown - Very Light', r: 181, g: 106, b: 55 },
  { code: 'DMC 436', name: 'Tan', r: 197, g: 126, b: 69 },
  { code: 'DMC 437', name: 'Tan - Light', r: 222, g: 168, b: 117 },
  { code: 'DMC 838', name: 'Beige Brown - Very Dark', r: 88, g: 59, b: 46 },
  { code: 'DMC 839', name: 'Beige Brown - Dark', r: 102, g: 58, b: 41 },
  { code: 'DMC 840', name: 'Beige Brown - Medium', r: 128, g: 96, b: 74 },
  { code: 'DMC 841', name: 'Beige Brown - Light', r: 159, g: 128, b: 105 },
  { code: 'DMC 842', name: 'Beige Brown - Very Light', r: 212, g: 191, b: 170 },
  { code: 'DMC 898', name: 'Coffee Brown - Very Dark', r: 74, g: 42, b: 27 },
  { code: 'DMC 938', name: 'Coffee Brown - Ultra Dark', r: 54, g: 25, b: 14 },
  { code: 'DMC 975', name: 'Golden Brown - Dark', r: 141, g: 77, b: 20 },
  { code: 'DMC 976', name: 'Golden Brown - Medium', r: 210, g: 138, b: 58 },
  // Neutrals
  { code: 'DMC 310', name: 'Black', r: 0, g: 0, b: 0 },
  { code: 'DMC 762', name: 'Pearl Gray - Very Light', r: 219, g: 219, b: 219 },
  { code: 'DMC 3865', name: 'Winter White', r: 249, g: 247, b: 241 },
  { code: 'DMC 822', name: 'Beige Gray - Light', r: 231, g: 226, b: 213 },
  { code: 'DMC 644', name: 'Beige Gray - Medium', r: 221, g: 210, b: 196 },
  { code: 'DMC 642', name: 'Beige Gray - Dark', r: 169, g: 156, b: 140 },
  { code: 'DMC 640', name: 'Beige Gray - Very Dark', r: 133, g: 124, b: 111 },
  { code: 'BLANC', name: 'White', r: 255, g: 255, b: 255 },
];

// Find the nearest DMC color using Euclidean distance in RGB space
function nearestDmc(r: number, g: number, b: number): { hex: string; code: string; name: string } {
  let best = DMC_PALETTE[0];
  let bestDist = Infinity;
  for (const dmc of DMC_PALETTE) {
    const dr = r - dmc.r, dg = g - dmc.g, db = b - dmc.b;
    const dist = dr * dr + dg * dg + db * db;
    if (dist < bestDist) { bestDist = dist; best = dmc; }
  }
  const hex = '#' + [best.r, best.g, best.b].map(c => c.toString(16).padStart(2, '0')).join('');
  return { hex, code: best.code, name: best.name };
}

// K-means color quantization: reduces image to exactly K colors
function quantizeColors(pixels: Array<{r: number; g: number; b: number}>, k: number): Array<{r: number; g: number; b: number}> {
  if (pixels.length === 0 || k <= 0) return [];
  if (k >= pixels.length) {
    // More clusters than pixels — each pixel is its own cluster color
    return pixels.map(p => ({ r: p.r, g: p.g, b: p.b }));
  }
  
  // Initialize centroids by picking evenly-spaced pixels
  const centroids: Array<{r: number; g: number; b: number}> = [];
  const step = Math.max(1, Math.floor(pixels.length / k));
  for (let i = 0; i < k; i++) {
    const idx = Math.min(i * step, pixels.length - 1);
    centroids.push({ r: pixels[idx].r, g: pixels[idx].g, b: pixels[idx].b });
  }
  
  // Run k-means iterations
  const MAX_ITER = 10;
  for (let iter = 0; iter < MAX_ITER; iter++) {
    // Assign each pixel to nearest centroid
    const clusters: Array<Array<{r: number; g: number; b: number}>> = centroids.map(() => []);
    for (const pixel of pixels) {
      let best = 0;
      let bestDist = Infinity;
      for (let c = 0; c < centroids.length; c++) {
        const dr = pixel.r - centroids[c].r;
        const dg = pixel.g - centroids[c].g;
        const db = pixel.b - centroids[c].b;
        const dist = dr * dr + dg * dg + db * db;
        if (dist < bestDist) { bestDist = dist; best = c; }
      }
      clusters[best].push(pixel);
    }
    
    // Recompute centroids
    let changed = false;
    for (let c = 0; c < centroids.length; c++) {
      if (clusters[c].length === 0) continue;
      let sr = 0, sg = 0, sb = 0;
      for (const p of clusters[c]) { sr += p.r; sg += p.g; sb += p.b; }
      const nr = Math.round(sr / clusters[c].length);
      const ng = Math.round(sg / clusters[c].length);
      const nb = Math.round(sb / clusters[c].length);
      if (nr !== centroids[c].r || ng !== centroids[c].g || nb !== centroids[c].b) {
        changed = true;
        centroids[c] = { r: nr, g: ng, b: nb };
      }
    }
    if (!changed) break;
  }
  
  return centroids;
}

// Convert an uploaded image to a DMC-colored grid with color quantization
function imageToGrid(
  img: CanvasImageSource,
  gridW: number,
  gridH: number,
  numColors: number = 20,
): { grid: Record<string, string>; palette: Array<{ code: string; name: string; hex: string; count: number }> } {
  const canvas = document.createElement('canvas');
  canvas.width = gridW;
  canvas.height = gridH;
  const ctx = canvas.getContext('2d')!;
  
  // Fill with white background first (so transparent areas become white)
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, gridW, gridH);
  ctx.drawImage(img, 0, 0, gridW, gridH);
  const imageData = ctx.getImageData(0, 0, gridW, gridH);
  
  // Step 1: Collect all pixels
  const allPixels: Array<{r: number; g: number; b: number; y: number; x: number}> = [];
  for (let y = 0; y < gridH; y++) {
    for (let x = 0; x < gridW; x++) {
      const idx = (y * gridW + x) * 4;
      allPixels.push({
        r: imageData.data[idx],
        g: imageData.data[idx + 1],
        b: imageData.data[idx + 2],
        y, x,
      });
    }
  }
  
  // Step 2: Quantize to limited palette using k-means
  const quantizedColors = quantizeColors(allPixels, numColors);
  
  // Step 3: Map each quantized color to nearest DMC thread
  const quantizedToDmc = new Map<string, { hex: string; code: string; name: string }>();
  for (const qc of quantizedColors) {
    const key = `${qc.r},${qc.g},${qc.b}`;
    if (!quantizedToDmc.has(key)) {
      const dmc = nearestDmc(qc.r, qc.g, qc.b);
      quantizedToDmc.set(key, dmc);
    }
  }
  
  // Step 4: Fill grid — snap each pixel to nearest quantized color, then to DMC
  const grid: Record<string, string> = {};
  const colorCounts: Record<string, { code: string; name: string; count: number }> = {};
  
  for (const pixel of allPixels) {
    // Find nearest quantized color
    let bestQ = quantizedColors[0];
    let bestDist = Infinity;
    for (const qc of quantizedColors) {
      const dr = pixel.r - qc.r;
      const dg = pixel.g - qc.g;
      const db = pixel.b - qc.b;
      const dist = dr * dr + dg * dg + db * db;
      if (dist < bestDist) { bestDist = dist; bestQ = qc; }
    }
    
    // Map to DMC via quantized color
    const qKey = `${bestQ.r},${bestQ.g},${bestQ.b}`;
    const dmc = quantizedToDmc.get(qKey)!;
    
    const key = `${pixel.y},${pixel.x}`;
    grid[key] = dmc.hex;
    
    if (!colorCounts[dmc.hex]) {
      colorCounts[dmc.hex] = { code: dmc.code, name: dmc.name, count: 0 };
    }
    colorCounts[dmc.hex].count++;
  }
  
  const palette = Object.entries(colorCounts)
    .map(([hex, info]) => ({ ...info, hex }))
    .sort((a, b) => b.count - a.count);
  
  return { grid, palette };
}

/**
 * Most frequent color among the cells in the outer 2-cell border of the grid.
 * Falls back to the most frequent color overall when the border is empty/absent.
 * Returns null for a fully empty grid.
 */
function detectBackgroundColor(grid: Record<string, string>, width: number, height: number): string | null {
  const borderCounts = new Map<string, number>();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (y < 2 || y >= height - 2 || x < 2 || x >= width - 2) {
        const color = grid[`${y},${x}`];
        if (color) borderCounts.set(color, (borderCounts.get(color) ?? 0) + 1);
      }
    }
  }
  if (borderCounts.size > 0) {
    let best = '';
    let bestCount = -1;
    for (const [color, count] of borderCounts) {
      if (count > bestCount) { best = color; bestCount = count; }
    }
    return best;
  }
  const overall = new Map<string, number>();
  for (const color of Object.values(grid)) {
    if (color) overall.set(color, (overall.get(color) ?? 0) + 1);
  }
  if (overall.size > 0) {
    let best = '';
    let bestCount = -1;
    for (const [color, count] of overall) {
      if (count > bestCount) { best = color; bestCount = count; }
    }
    return best;
  }
  return null;
}

/**
 * Auto-frame a generated/imported pattern inside the grid (owner bug report):
 * generated/imported patterns were cut off at the grid edges because the image
 * fills the grid edge-to-edge, so a subject that fills the photo (e.g. the
 * Blank Stocking) ran flush into the pattern border.
 *
 * 1. Detect the background color (border majority, fallback to most frequent).
 * 2. Compute the content bbox (cells ≠ background; empty cells = background).
 * 3. If the content already has ≥ M empty cells on all four sides → unchanged.
 * 4. Otherwise scale (nearest-neighbor) + center with margin M, dropping
 *    background-colored cells (they become empty fabric, not stitches).
 */
/** Point-in-polygon (ray casting) — stocking silhouette mask. */
function pointInPolygon(x: number, y: number, pts: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1];
    const xj = pts[j][0], yj = pts[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Clip a generated grid to the active product-shape guide (owner request: an AI
 * image must stay within the preset mask). Geometry mirrors drawGuide in
 * components/StitchGrid.tsx — circle (ornament), rounded rect (pillow),
 * stocking silhouette (stocking). 'rect' frames fill the whole canvas (guide ==
 * canvas), so no clip is needed.
 */
export function maskGridToGuide(
  guide: ProductGuide,
  grid: Record<string, string>,
  types: Record<string, string>,
  W: number,
  H: number,
): { grid: Record<string, string>; types: Record<string, string> } {
  if (guide.type === 'rect') return { grid, types };
  const colW = guide.colW;
  const rowH = guide.rowH;
  const ox = (W - colW) / 2;
  const oy = (H - rowH) / 2;
  const stocked = guide.type === 'stocking' ? stockingPointsInBox(colW, rowH) : [];
  const inside = (c: number, r: number): boolean => {
    const cx = c + 0.5 + ox;
    const cy = r + 0.5 + oy;
    switch (guide.type) {
      case 'circle': {
        // Mirror the SERVER's buildProductSilhouette geometry exactly (owner
        // P0 1c6d2de8 Appendix C): rim inset 3% of the min side (2 cells at
        // 70x70 => r33, not r35), center at (w-1)/2 with +0.5 cell centers, so
        // the saved grid shows the same r33 fabric-rim circle the server
        // masks to (client r35 no-inset previously won and left no rim).
        const inset = Math.max(1, Math.round(0.03 * Math.min(colW, rowH)));
        const rad = Math.min(colW, rowH) / 2 - inset;
        const dx = cx - (colW - 1) / 2;
        const dy = cy - (rowH - 1) / 2;
        return dx * dx + dy * dy <= rad * rad;
      }
      case 'roundedRect': {
        const rx = 0.15 * Math.min(colW, rowH);
        const halfW = colW / 2;
        const halfH = rowH / 2;
        const dx = Math.abs(cx - colW / 2);
        const dy = Math.abs(cy - rowH / 2);
        if (dx > halfW || dy > halfH) return false;
        if (dx <= halfW - rx || dy <= halfH - rx) return true;
        const cdx = dx - (halfW - rx);
        const cdy = dy - (halfH - rx);
        return cdx * cdx + cdy * cdy <= rx * rx;
      }
      case 'stocking':
        if (stocked.length < 3) return true;
        return pointInPolygon(cx, cy, stocked);
      default:
        return true;
    }
  };
  const masked: Record<string, string> = {};
  const maskedTypes: Record<string, string> = {};
  for (const key of Object.keys(grid)) {
    const [r, c] = key.split(',').map(Number);
    if (inside(c, r)) {
      masked[key] = grid[key];
      if (types[key]) maskedTypes[key] = types[key];
    }
  }
  return { grid: masked, types: maskedTypes };
}

/**
 * Save-time hard clip (task d1ee3f17): mirror the backend's clipShapeEdge
 * TRUE-CORNER convention (src/domain/stitch/productShapeMask.ts) so
 * hand-drawn ring/corner cells on circle (ornament) designs are clipped to
 * the visible guide circle at SAVE time. The server clips every NEW
 * generation (b131/b132), but a manual paint/erase after generation lands
 * in the raw grid and the save payload used to be written unclipped — a
 * straddling ring cell (center inside the arc, corners outside) could
 * persist as "color outside the charm". `maskGridToGuide` (above) uses the
 * soft CENTER convention for the generation mask; this is the hard
 * farthest-corner test, so nothing stitched outside the drawn guide can
 * survive a save.
 *
 * Geometry port (1:1, incl. gating): a cell spans [c, c+1] × [rw, rw+1];
 * keep it only when ALL FOUR true corners are within radius
 * r = min(w,h)/2 − rimInset (rimInset = max(1, round(0.03·min))), center
 * (w−1)/2 / (h−1)/2, and only when min(w,h) ≤ 60 — exactly the ornament
 * small-grid clipShapeEdge, nothing more (70×70+ ornaments, other shapes
 * and custom canvases are untouched, IDENTICALLY to the server).
 * Caller gates on the circle guide. Pure: never mutates its input.
 */
export function clipGridToCircleCorners(cells: SavedPatternCell[][]): SavedPatternCell[][] {
  const height = cells.length;
  const width = cells[0]?.length ?? 0;
  if (height === 0 || width === 0) return cells;
  if (Math.min(width, height) > 60) return cells;
  const inset = Math.max(1, Math.round(0.03 * Math.min(width, height)));
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const r = Math.min(width, height) / 2 - inset;
  return cells.map((row, rw) =>
    row.map((cell, c) => {
      const dxMax = Math.max(Math.abs(c - cx), Math.abs(c + 1 - cx));
      const dyMax = Math.max(Math.abs(rw - cy), Math.abs(rw + 1 - cy));
      if (dxMax * dxMax + dyMax * dyMax > r * r) return { color: '' };
      return cell;
    }),
  );
}

/**
 * REGENERATE-DIMS (owner retest2 2026-10-26 P0): a generation response's grid
 * IS the canvas — adopt it VERBATIM, always (b133 doctrine: the backend emits
 * the exact requested canvas). The legacy dimsMatch/framePatternInGrid fallback
 * existed for square-era backend responses; when a 54x54 direct-draw response
 * lands on a stale 28-canvas it re-framed the bear DOWN to 28 ("blank center,
 * weird outlines"), and the guide-mask clamp used the stale targetW/H the same
 * way. Never re-frame or scale a valid response.
 */
export function resolveGenerationResponse(opts: {
  newGrid: Record<string, string>;
  newStitchTypes: Record<string, string>;
  newW: number;
  newH: number;
  targetW: number;
  targetH: number;
}): { grid: Record<string, string>; stitchTypes: Record<string, string>; width: number; height: number } {
  if (opts.newW > 0 && opts.newH > 0) {
    return { grid: opts.newGrid, stitchTypes: opts.newStitchTypes, width: opts.newW, height: opts.newH };
  }
  return { grid: opts.newGrid, stitchTypes: opts.newStitchTypes, width: opts.targetW, height: opts.targetH };
}

/**
 * REGENERATE-MASK (owner retest2 2026-10-26 P0): never re-mask a DIRECT-DRAW
 * response — those grids are constructed designs with their own defined edges
 * (true-corner circle, silhouette + outline). Re-masking them through the guide
 * polygon culls their own cuff/toe/outline (stocking -2 save: white cuff+toe
 * holed, "missing details, broken"); the mask exists to contain AI-ART bleeding,
 * and AI art only.
 */
export function shouldMaskGeneration(opts: { directDraw?: boolean; hasGuide: boolean; targetW: number }): boolean {
  return !!opts.hasGuide && opts.targetW > 0 && !opts.directDraw;
}
/**
 * REGENERATE-SOURCE (owner 2026-10-29 P0): a generate request may only carry
 * `patternId` — which tells the backend to RE-CONVERT that saved pattern's
 * stored source image instead of rolling a brand-new AI subject (b133/#197) —
 * when the loaded pattern actually HAS a usable stored source image.
 *
 * Direct-draw designs (the built-in bear, the stocking) never store one, so
 * carrying their id made the backend refuse the whole request with 400
 * "This pattern has no saved source image — open the design and run Generate
 * to create a new one" (owner: saved the 54x54 charm, then picked the stocking
 * preset and hit Generate — the stale charm id was still on the request).
 *
 * This mirrors the backend guard EXACTLY (handleRegeneratePattern in
 * stitchwise-backend/src/infrastructure/routes/aiEmbroidery.ts):
 *   if (!source || source.length < 64 || !source.includes(",")) -> 400
 * Keep the two in sync: the client must never send a request the server is
 * guaranteed to reject.
 */
export function hasRegenerableSource(sourceImage?: string | null): boolean {
  if (typeof sourceImage !== 'string') return false;
  return sourceImage.length >= 64 && sourceImage.includes(',');
}
/**
 * The design-identity state a generate request reads. It is captured ONCE, at
 * load time, and never re-derived from live canvas/artwork state (which can
 * change under it) — the two fields always move together so a clear can never
 * leave a stale id behind.
 */
export interface LoadedRegenSource {
  /** The saved pattern this design was loaded from (null = no loaded design). */
  patternId: string | null;
  /** Whether that saved pattern has a usable source image (backend's own test). */
  hasSource: boolean;
}
/** No loaded design: the next Generate is a brand-new design. */
export const NO_REGEN_SOURCE: LoadedRegenSource = { patternId: null, hasSource: false };
/** Capture the regenerate identity of a pattern the user just loaded. */
export function regenSourceAfterLoad(id: string, sourceImage?: string | null): LoadedRegenSource {
  return { patternId: id, hasSource: hasRegenerableSource(sourceImage) };
}
/**
 * The `patternId` field to spread into the generate request body. Empty unless
 * BOTH a loaded pattern and its usable source exist, so a source-less loaded
 * design (every direct-draw pattern) can never trigger the backend's 400.
 */
export function regenPayload(src: LoadedRegenSource): { patternId?: string } {
  return src.patternId && src.hasSource ? { patternId: src.patternId } : {};
}

/**
 * CANVAS-DIMS (b136, owner retest2 follow-up 10-29): the ONE decision point for
 * the canvas once a generation response has landed. Two rules, in this order:
 *
 *  1. A DIRECT-DRAW response OWNS the canvas: its grid dims are adopted
 *     verbatim and NOTHING may resize them afterwards. This closes the second
 *     regression door of 10-29: the legacy "preset dims win" re-apply
 *     (`activePreset && (presetW !== canvasW || presetH !== canvasH)`) fired on
 *     the SECOND generate of a session, because by then canvasW is the ADOPTED
 *     54 while presetW is still the 28 of the Bag Charm preset - it snapped a
 *     correct 54x54 bear back to 28x28 (canvas windowed at 28 over a 54 grid,
 *     save clipped to 28x28, undo already cleared).
 *  2. For an AI response the preset still wins over a stale leftover canvas
 *     (owner 08-18: picked the 5x5 ornament but the pattern came out 17x17) -
 *     i.e. exactly today's behaviour for every non-direct-draw flow.
 */
export function resolvePostGenerationCanvas(opts: {
  /** True when the response came from the deterministic direct-draw path. */
  directDraw: boolean;
  /** Response grid dims (0/0 when the response carried none). */
  adoptedW: number;
  adoptedH: number;
  /** Canvas dims captured BEFORE the request. */
  canvasW: number;
  canvasH: number;
  /** Preset dims at the current fabric count (== canvas dims when no preset). */
  presetW: number;
  presetH: number;
  hasPreset: boolean;
}): { width: number; height: number } {
  const adopted = opts.adoptedW > 0 && opts.adoptedH > 0;
  const base = adopted
    ? { width: opts.adoptedW, height: opts.adoptedH }
    : { width: opts.canvasW, height: opts.canvasH };
  if (opts.directDraw) return base; // a direct-draw adopt is final
  if (opts.hasPreset && (opts.presetW !== opts.canvasW || opts.presetH !== opts.canvasH)) {
    return { width: opts.presetW, height: opts.presetH };
  }
  return base;
}

export function framePatternInGrid(
  grid: Record<string, string>,
  stitchTypes: Record<string, string>,
  cellFractions: Record<string, number>,
  width: number,
  height: number,
  srcWidth?: number,
  srcHeight?: number,
): { grid: Record<string, string>; stitchTypes: Record<string, string>; cellFractions: Record<string, number> } {
  // The grid being framed can be LARGER than the canvas it lands on: AI
  // generation returns a square gridSize×gridSize art (238×238 for the 154×238
  // stocking canvas). Read content over the SOURCE grid dims, write the scaled
  // result into the TARGET canvas dims (width × height). Without source dims
  // (image upload) the grid is already ≤ canvas size and both coincide.
  const readW = srcWidth ?? width;
  const readH = srcHeight ?? height;
  const bg = detectBackgroundColor(grid, readW, readH);
  if (!bg) return { grid, stitchTypes, cellFractions }; // fully empty grid

  // Content bbox: rows/cols where cell color ≠ background (empty = background).
  let minR = readH, maxR = -1, minC = readW, maxC = -1;
  for (let y = 0; y < readH; y++) {
    for (let x = 0; x < readW; x++) {
      const color = grid[`${y},${x}`];
      if (color && color !== bg) {
        if (y < minR) minR = y;
        if (y > maxR) maxR = y;
        if (x < minC) minC = x;
        if (x > maxC) maxC = x;
      }
    }
  }
  if (maxR < 0) return { grid, stitchTypes, cellFractions }; // no content

  const M = Math.max(2, Math.round(0.02 * Math.min(width, height)));

  // Count fully-empty (absent) rows/cols from each edge inward — a design that
  // already has ≥ M empty cells on all four sides is well-framed: leave it alone.
  // Only valid when the grid IS the target canvas (image upload); AI art is
  // always re-framed into the canvas because its dims differ from the canvas.
  if (srcWidth === undefined && srcHeight === undefined) {
    const emptyTop = countEmptyTop(grid, readW, minR);
    const emptyBottom = countEmptyBottom(grid, readW, readH, maxR);
    const emptyLeft = countEmptyLeft(grid, readH, minC);
    const emptyRight = countEmptyRight(grid, readH, readW, maxC);
    if (emptyTop >= M && emptyBottom >= M && emptyLeft >= M && emptyRight >= M) {
      return { grid, stitchTypes, cellFractions };
    }
  }

  const bboxW = maxC - minC + 1;
  const bboxH = maxR - minR + 1;
  const scale = Math.min((width - 2 * M) / bboxW, (height - 2 * M) / bboxH, 1);
  const scaledW = Math.max(1, Math.round(bboxW * scale));
  const scaledH = Math.max(1, Math.round(bboxH * scale));
  const offsetX = Math.floor((width - scaledW) / 2);
  const offsetY = Math.floor((height - scaledH) / 2);

  const newGrid: Record<string, string> = {};
  const newStitchTypes: Record<string, string> = {};
  const newCellFractions: Record<string, number> = {};
  for (let tr = 0; tr < scaledH; tr++) {
    for (let tc = 0; tc < scaledW; tc++) {
      // Nearest-neighbor: sample the source bbox cell this target maps to.
      const sr = Math.min(minR + Math.floor(tr / scale), maxR);
      const sc = Math.min(minC + Math.floor(tc / scale), maxC);
      const srcKey = `${sr},${sc}`;
      const color = grid[srcKey];
      // Keep EVERY cell as a stitch (owner 09-03: no background-hollowing —
      // a 27%-fill canvas is not stitchable). Background-colored cells become
      // the light fabric color #ffffff so coverage stays dense and the chart
      // reads as a real cross-stitch pattern, not blank holes.
      if (color) {
        const dstKey = `${offsetY + tr},${offsetX + tc}`;
        newGrid[dstKey] = color === bg ? '#ffffff' : color;
        if (stitchTypes[srcKey]) newStitchTypes[dstKey] = stitchTypes[srcKey];
        if (cellFractions[srcKey] !== undefined) newCellFractions[dstKey] = cellFractions[srcKey];
      }
    }
  }
  return { grid: newGrid, stitchTypes: newStitchTypes, cellFractions: newCellFractions };
}

/**
 * Add back-stitch outlines: convert color-boundary cells (neighbor of a
 * different color, empty fabric, or the design edge) to 'back' stitch type.
 * The cell keeps its color fill; a back-stitch symbol is drawn over it, so
 * fine features (eyes, beaks, leaf veins) trace crisp lines even on small
 * product canvases where there aren't enough cells for a smooth shape.
 * (Owner 08-18: "still does not give you detail like eyes on the bird".)
 */
export function applyBackstitchOutlines(
  grid: Record<string, string>,
  types: Record<string, string>,
  width: number,
  height: number,
): Record<string, string> {
  const at = (r: number, c: number): string | undefined => {
    if (r < 0 || c < 0 || r >= height || c >= width) return undefined;
    return grid[`${r},${c}`];
  };
  const boundary: string[] = [];
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const color = at(r, c);
      if (!color) continue;
      const n = at(r - 1, c), s = at(r + 1, c), w = at(r, c - 1), e = at(r, c + 1);
      const onBoundary =
        n === undefined || s === undefined || w === undefined || e === undefined ||
        (n !== undefined && n !== color) || (s !== undefined && s !== color) ||
        (w !== undefined && w !== color) || (e !== undefined && e !== color);
      if (onBoundary) boundary.push(`${r},${c}`);
    }
  }
  const merged: Record<string, string> = { ...types };
  for (const k of boundary) merged[k] = 'back';
  return merged;
}

function countEmptyTop(grid: Record<string, string>, width: number, minR: number): number {
  let n = 0;
  for (let y = 0; y < minR; y++) {
    for (let x = 0; x < width; x++) {
      if (grid[`${y},${x}`]) return n;
    }
    n++;
  }
  return n;
}

function countEmptyBottom(grid: Record<string, string>, width: number, height: number, maxR: number): number {
  let n = 0;
  for (let y = height - 1; y > maxR; y--) {
    for (let x = 0; x < width; x++) {
      if (grid[`${y},${x}`]) return n;
    }
    n++;
  }
  return n;
}

function countEmptyLeft(grid: Record<string, string>, height: number, minC: number): number {
  let n = 0;
  for (let x = 0; x < minC; x++) {
    for (let y = 0; y < height; y++) {
      if (grid[`${y},${x}`]) return n;
    }
    n++;
  }
  return n;
}

function countEmptyRight(grid: Record<string, string>, height: number, width: number, maxC: number): number {
  let n = 0;
  for (let x = width - 1; x > maxC; x--) {
    for (let y = 0; y < height; y++) {
      if (grid[`${y},${x}`]) return n;
    }
    n++;
  }
  return n;
}

const STITCH_STYLES: StitchStyle[] = [
  { id: 'cross', name: 'Cross Stitch', description: 'Traditional X-shaped intersection' },
  { id: 'satin', name: 'Satin Stitch', description: 'Flat, glossy parallel stitches' },
  { id: 'back', name: 'Back Stitch', description: 'Perfect for outlining fine borders' },
  { id: 'french', name: 'French Knot', description: 'Raised, textured point details' },
];

const TOOLS: { id: EditTool; icon: React.ReactNode; label: string }[] = [
  { id: 'select', icon: <MousePointer2 className="h-3.5 w-3.5" />, label: 'Select' },
  { id: 'paint', icon: <Paintbrush className="h-3.5 w-3.5" />, label: 'Paint' },
  { id: 'rectangle', icon: <RectangleHorizontal className="h-3.5 w-3.5" />, label: 'Rect' },
  { id: 'circle', icon: <Circle className="h-3.5 w-3.5" />, label: 'Circle' },
  { id: 'line', icon: <Minus className="h-3.5 w-3.5" />, label: 'Line' },
  { id: 'fill', icon: <PaintBucket className="h-3.5 w-3.5" />, label: 'Fill' },
  { id: 'erase', icon: <Eraser className="h-3.5 w-3.5" />, label: 'Erase' },
  { id: 'eyedropper', icon: <Pipette className="h-3.5 w-3.5" />, label: 'Pick' },
  { id: 'clone', icon: <Copy className="h-3.5 w-3.5" />, label: 'Clone' },
  { id: 'mirror', icon: <FlipHorizontal className="h-3.5 w-3.5" />, label: 'Mirror' },
  { id: 'alphabet', icon: <Type className="h-3.5 w-3.5" />, label: 'Text' },
  { id: 'pan', icon: <Hand className="h-3.5 w-3.5" />, label: 'Pan' },
  { id: 'half', icon: <Triangle className="h-3.5 w-3.5" />, label: 'Half' },
];

/** Canvas size presets defined as physical dimensions (inches).
 *  Grid size = inches × fabricCount (e.g. 3″ ornament on 14ct = 42×42 stitches).
 *  `guide` (optional) names the product shape shown as a dashed overlay on the
 *  canvas so customers can design within it. */
interface CanvasPreset {
  name: string;
  inchW: number;
  inchH: number;
  guide?: ProductGuideType;
  /** Which mask this preset applies — the key into MASK_MIN_GRID
   *  (data/maskMinGrid.ts). No guide means no mask. */
  mask?: MaskKind;
  /** Hard stitch floor this preset's canvas may never go below, whatever
   *  inches × fabric count works out to. The charm is the one case: 2″ on 14ct
   *  is 28 stitches, but a charm cannot hold detail under 54 — the same floor
   *  the server enforces (owner 10-26). Taken from MASK_MIN_GRID so there is
   *  ONE number, and the preset can never disagree with the steering panel. */
  stitchFloor?: number;
}

/** Map the active product-guide type to the backend's accepted shape enum
 *  ('circle' → 'ornament', 'roundedRect' → 'pillow', else passthrough).
 *  Sending the raw guide type (e.g. 'circle') would 400 the schema and fail AI
 *  generation (owner test 09-03). Extracted from the inline mapping so the
 *  preset→shape contract is unit-testable (Bag Charm → 'ornament', task 16e05580). */
export function aiShapeForGuide(
  guide?: ProductGuideType,
): 'ornament' | 'pillow' | 'rect' | 'stocking' | undefined {
  if (guide === 'circle') return 'ornament';
  if (guide === 'roundedRect') return 'pillow';
  return guide; // 'rect' | 'stocking' | undefined
}
/** Inverse of aiShapeForGuide: inferred backend shape -> dashed-overlay guide
 *  type. Used to BUILD a guide at the canvas dims when no preset is active but
 *  the prompt names a product shape (owner 10-19 P0 c9f3e630). */
export function guideTypeForShape(shape: 'stocking' | 'ornament' | 'pillow'): ProductGuideType {
  if (shape === 'ornament') return 'circle';
  if (shape === 'pillow') return 'roundedRect';
  return 'stocking';
}
const STOCKING_EXPLICIT = /\bstockings?\b/i;
// Bare "stock" only counts as a stocking when a stocking-part/holiday noun is
// nearby (toe/top/cuff/sock/snowflake/Christmas...) - "stock market" must not
// fire a geometric mask on a square canvas.
const STOCKING_BARE = /\bstock\b/i;
const STOCKING_CONTEXT = /\b(toes?|tops?|cuffs?|socks?|snowflakes?|christmas|holiday|xmas)\b/i;
const ORNAMENT_RE =
  /\b(ornaments?|baubles?|bag\s+charms?|christmas\s+trees?|xmas\s+trees?|holiday\s+trees?|snow\s?flakes?|holiday\s+decorations?|christmas\s+decorations?)\b/i;
const PILLOW_RE = /\b(pillows?|cushions?)\b/i;
/**
 * Prompt->product-shape inference (owner 10-19 P0 c9f3e630). Mirrors the
 * server's src/domain/ai/shapeInference.ts so the client-side clip + dashed
 * overlay agree with the backend mask. Conservative: false positives are
 * worse than none.
 */
export function inferShapeFromPrompt(prompt: string): 'stocking' | 'ornament' | 'pillow' | undefined {
  if (!prompt) return undefined;
  if (STOCKING_EXPLICIT.test(prompt) || (STOCKING_BARE.test(prompt) && STOCKING_CONTEXT.test(prompt))) return 'stocking';
  if (ORNAMENT_RE.test(prompt)) return 'ornament';
  if (PILLOW_RE.test(prompt)) return 'pillow';
  return undefined;
}
export const CANVAS_PRESETS: CanvasPreset[] = [
  // Bag Charm is a 2″ circle — owner P0 (10-08): it generated a SQUARE with
  // no detail because the preset had no `guide`. Wiring 'circle' gives the dashed
  // overlay, the client-side maskGridToGuide circle clip, and the backend
  // shape=ornament (circle mask + small-grid face-feature guard).
  // `stitchFloor` (owner 10-26): the server floors every charm to 54×54, so the
  // preset must START at 54×54 too — otherwise picking "Bag Charm" on 14ct made
  // a 28×28 canvas and immediately tripped "a bag charm needs at least 54×54".
  { name: 'Bag Charm', inchW: 2, inchH: 2, guide: 'circle', mask: 'charm', stitchFloor: MASK_MIN_GRID.charm.fixedFloor },
  { name: 'Ornament', inchW: 3, inchH: 3, guide: 'circle', mask: 'ornament' },
  { name: 'Large Ornament', inchW: 5, inchH: 5, guide: 'circle', mask: 'ornament' },
  { name: '5×7 Frame', inchW: 5, inchH: 7, guide: 'rect', mask: 'frame' },
  { name: '8×10 Frame', inchW: 8, inchH: 10, guide: 'rect', mask: 'frame' },
  { name: 'Pillow', inchW: 6, inchH: 6, guide: 'roundedRect', mask: 'pillow' },
  { name: 'Stocking', inchW: 11, inchH: 17, guide: 'stocking', mask: 'stocking' },
  { name: 'Large Pillow', inchW: 8, inchH: 8, guide: 'roundedRect', mask: 'pillow' },
  { name: 'Wall Hanging', inchW: 8, inchH: 16 },
];

/** Compute stitch count from physical inches and fabric count, clamped to [6, 240] */
/** Deterministic per-palette chart symbol: A-Z, then 1,2,3… (stable per pattern). */
export function chartSymbolForIndex(index: number): string {
  if (index < 26) return String.fromCharCode(65 + index); // A..Z
  return String(index - 25); // 1, 2, ...
}

export function inchesToStitches(inches: number, fabricCount: number): number {
  return Math.max(6, Math.min(240, Math.round(inches * fabricCount)));
}

/**
 * The stitch dims a preset ACTUALLY produces on a given mesh — inches × fabric
 * count, lifted to the preset's `stitchFloor` when it has one. Every place that
 * needs a preset's canvas size (the button label, the fresh canvas, the AI
 * target size, the guide dims, a fabric-count change) goes through here, so the
 * preset label, the canvas and the min-grid panel can never disagree.
 */
export function presetStitches(
  preset: Pick<CanvasPreset, 'inchW' | 'inchH' | 'stitchFloor'>,
  fabricCount: number,
): { w: number; h: number } {
  const floor = preset.stitchFloor ?? 0;
  return {
    w: Math.max(floor, inchesToStitches(preset.inchW, fabricCount)),
    h: Math.max(floor, inchesToStitches(preset.inchH, fabricCount)),
  };
}

/** Physical size of a stitch grid on a given mesh, 1 decimal (3.9″, not 3.857″). */
export function fmtInches(stitches: number, fabricCount: number): string {
  if (!Number.isFinite(fabricCount) || fabricCount <= 0) return '—';
  return String(Math.round((stitches / fabricCount) * 10) / 10);
}

/**
 * Auto-fit zoom so the whole canvas (cols×rows cells at 12px/cell) fits the
 * available panel space (px). Only ever zooms OUT to fit — never above 1 —
 * with a 0.95 margin and a 0.15 floor (so very large canvases like the
 * 154×238 stocking still fit on screen).
 */
export function fitZoomFor(cols: number, rows: number, availW: number, availH: number): number {
  return Math.min(1, Math.max(0.15, Math.min(availW / (cols * 12), availH / (rows * 12)) * 0.95));
}

/**
 * The part of the phone canvas stage a user can actually SEE.
 *
 * The bottom sheet is `fixed` to the viewport bottom and lies OVER the stage
 * (up to 62dvh), so the stage's own `clientHeight` includes an area nobody can
 * look at. Fitting a loaded pattern to that height left the bottom two-thirds
 * of it under the sheet (owner bug 12-10: "new bag charm save. Cut off half the
 * pattern."). The visible strip runs from the stage's top edge down to the
 * sheet's top edge — or to the stage's bottom edge when no sheet is open.
 */
export function visibleStageFor(
  stage: { top: number; bottom: number; width: number },
  sheetTop: number | null,
): { width: number; height: number } {
  const bottom = sheetTop === null ? stage.bottom : Math.min(stage.bottom, sheetTop);
  return { width: stage.width, height: Math.max(0, bottom - stage.top) };
}

/** Distance from point (px,py) to line segment (x1,y1)-(x2,y2) */
function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1, dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** Build a StitchGridData from the manual grid state (flat key-value records) */
export function buildManualGridData(
  grid: Record<string, string>,
  stitchTypes: Record<string, string>,
  width: number,
  height: number,
): StitchGridData {
  // Note: AIPatternResponse type removed - buildManualGridData is used directly
  const dmcColorCounts: Record<string, number> = {};
  Object.values(grid).forEach(color => {
    if (color) dmcColorCounts[color] = (dmcColorCounts[color] || 0) + 1;
  });
  const dmcPalette = Object.entries(dmcColorCounts).map(([hex, count], i) => ({
    code: `MAN-${i + 1}`,
    name: hex,
    hex,
    count,
    // Distinct per-color chart symbol (letters A-Z, then numbers) so each
    // color can be told apart at a glance and in print (owner 08-18: "each
    // color to have a different symbol or letter"). Rendered on every filled
    // cell by StitchGrid + shown in DmcLegend.
    symbol: chartSymbolForIndex(i),
  }));

  const cells: StitchCell[][] = [];
  for (let r = 0; r < height; r++) {
    const row: StitchCell[] = [];
    for (let c = 0; c < width; c++) {
      const key = `${r},${c}`;
      const color = grid[key] || '';
      row.push({
        row: r,
        col: c,
        color,
        stitchType: (stitchTypes[key] as StitchCell['stitchType']) || 'cross',
      });
    }
    cells.push(row);
  }

  const totalStitches = Object.values(grid).filter(Boolean).length;
  return { grid: cells, width, height, dmcPalette, totalStitches };
}

// ── Silent-failure guards (owner 11-17) ─────────────────────────────────────
// Two failures used to vanish without a word: a draft write that hit a full
// browser store, and an image that could not be read. Each one now returns a
// persistent, dismissable reason instead of nothing.
export interface DesignerDraft {
  grid: Record<string, string>;
  stitchTypes: Record<string, string>;
  gridWidth?: number;
  gridHeight?: number;
  savedAt?: string;
  /** True when the draft came from a completed AI generation (has source artwork). */
  hasAiArtwork?: boolean;
  aiPrompt?: string;
  /**
   * Partial-cell fills, edge cells only (< 10 KB). Without them a restored
   * draft renders every half/quarter cell as a solid square, so circle, line
   * and half-tool edges come back blocky.
   */
  cellFractions?: Record<string, number>;
  /**
   * The AI source artwork (base64 data URL). Kept so a restored draft still
   * saves with its provenance (`sourceImage`) instead of losing it for good.
   * Capped by DRAFT_ARTWORK_MAX_CHARS so one big image cannot blow the store.
   */
  aiArtworkUrl?: string;
}

const DESIGNER_DRAFT_KEY = 'stitchwise_designer_save';

/** A full (or blocked) browser store — the draft is NOT saved. */
export const DRAFT_STORAGE_FULL_MESSAGE =
  "Your draft couldn't be saved: this browser's storage is full or blocked. The design is still on the canvas, but it will not come back after a refresh — save the pattern to your account to keep it.";
/** Any other reason the draft write failed — the draft is still not kept. */
export const DRAFT_SAVE_FAILED_MESSAGE =
  "Your draft couldn't be saved, so it will not come back after a refresh. Save the pattern to your account to keep it.";

/** Names browsers give a QuotaExceededError (Chrome/Safari/Firefox/legacy). */
export function describeDraftSaveFailure(err: unknown): string {
  const name = (err as { name?: string } | null | undefined)?.name ?? '';
  if (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    name === 'QUOTA_EXCEEDED_ERR'
  ) {
    return DRAFT_STORAGE_FULL_MESSAGE;
  }
  return DRAFT_SAVE_FAILED_MESSAGE;
}

/**
 * The ONE way the Designer writes its working draft. Returns null when the
 * write landed, or the reason to show when it did not — a thrown
 * QuotaExceededError must never be swallowed.
 */
export function saveDesignerDraft(
  draft: DesignerDraft,
  storage: { setItem: (key: string, value: string) => void } = window.localStorage,
): string | null {
  try {
    storage.setItem(DESIGNER_DRAFT_KEY, JSON.stringify(draft));
    return null;
  } catch (err) {
    return describeDraftSaveFailure(err);
  }
}

/**
 * The most artwork a stored draft may carry (~1 MB of base64). The grid itself
 * can already be ~660 KB and the browser quota is ~5 MB, so the thumbnail is
 * the first thing to go — the pattern is what must survive.
 */
export const DRAFT_ARTWORK_MAX_CHARS = 1_000_000;

/** The grid was saved, the AI image was not — say so instead of losing it quietly. */
export const DRAFT_ARTWORK_DROPPED_MESSAGE =
  "Your draft was saved without its generated image: this browser's storage is nearly full. The pattern itself will come back after a refresh — save it to your account to keep the image too.";

/** Drop artwork too big for a draft. The grid is never touched. */
export function capDraftArtwork(draft: DesignerDraft): DesignerDraft {
  const url = draft.aiArtworkUrl;
  if (!url || url.length <= DRAFT_ARTWORK_MAX_CHARS) return draft;
  const capped: DesignerDraft = { ...draft };
  delete capped.aiArtworkUrl;
  return capped;
}

/**
 * The ONE write both the debounced persist and the post-generation write use.
 * Same never-silent guard as saveDesignerDraft, plus a fallback: when the
 * artwork is what filled the store, retry without it so the GRID still comes
 * back after a refresh instead of the whole draft being lost.
 */
export function persistDesignerDraft(
  draft: DesignerDraft,
  storage: { setItem: (key: string, value: string) => void } = window.localStorage,
): string | null {
  const capped = capDraftArtwork(draft);
  const failure = saveDesignerDraft(capped, storage);
  if (failure === null) return null;
  if (capped.aiArtworkUrl) {
    const withoutArtwork: DesignerDraft = { ...capped };
    delete withoutArtwork.aiArtworkUrl;
    if (saveDesignerDraft(withoutArtwork, storage) === null) {
      return DRAFT_ARTWORK_DROPPED_MESSAGE;
    }
  }
  return failure;
}

/** Where an image import stopped: reading the file, decoding it, or tracing it. */
export type ImageImportStage = 'read' | 'decode' | 'trace';

/** The reason shown when an image import fails — never a stuck "Processing…". */
export function describeImageImportFailure(stage: ImageImportStage): string {
  if (stage === 'read') {
    return "That file couldn't be read — it may be damaged, or the browser blocked access to it. Nothing on the canvas was changed. Try another copy of the image.";
  }
  if (stage === 'decode') {
    return "That image couldn't be opened — it may be damaged or in a format this browser can't show. Nothing on the canvas was changed. Try a PNG or a JPG.";
  }
  return "That image couldn't be turned into a pattern. Nothing on the canvas was changed. Try a simpler image or a lower colour count.";
}

export const Designer: React.FC = () => {

// Old-format drafts stored only a grid map; infer the canvas size from the
// largest occupied row/col (min 6) so restored drafts keep their proportions.
function inferDimsFromGrid(grid: Record<string, string>): { w: number; h: number } {
  let maxR = 0;
  let maxC = 0;
  for (const key of Object.keys(grid)) {
    const [r, c] = key.split(',').map(Number);
    if (Number.isFinite(r)) maxR = Math.max(maxR, r);
    if (Number.isFinite(c)) maxC = Math.max(maxC, c);
  }
  return { w: Math.max(6, maxC + 1), h: Math.max(6, maxR + 1) };
}

/** Partial-cell fills only: a real number in (0, 1] per cell key. */
function parseDraftFractions(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1) {
      out[key] = value;
    }
  }
  return out;
}

function parseDesignerDraft(raw: string | null): DesignerDraft | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw);
    if (!p.grid || typeof p.grid !== 'object' || Object.keys(p.grid).length === 0) return null;
    const dims = p.gridWidth > 0 && p.gridHeight > 0 ? { w: p.gridWidth, h: p.gridHeight } : inferDimsFromGrid(p.grid);
    return {
      grid: p.grid,
      stitchTypes: p.stitchTypes || {},
      gridWidth: dims.w,
      gridHeight: dims.h,
      savedAt: p.savedAt,
      hasAiArtwork: !!p.hasAiArtwork,
      aiPrompt: typeof p.aiPrompt === 'string' ? p.aiPrompt : '',
      cellFractions: parseDraftFractions(p.cellFractions),
      aiArtworkUrl: typeof p.aiArtworkUrl === 'string' && p.aiArtworkUrl ? p.aiArtworkUrl : undefined,
    };
  } catch {
    return null;
  }
}
  const [gridWidth, setGridWidth] = useState(100);
  const [gridHeight, setGridHeight] = useState(100);
  const [showResizeWarning, setShowResizeWarning] = useState(false);
  const [pendingGridWidth, setPendingGridWidth] = useState(100);
  const [pendingGridHeight, setPendingGridHeight] = useState(100);
  const [zoom, setZoom] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [selectedColor, setSelectedColor] = useState(COLORS[0].hex);
  // Session-only custom colors the owner adds from the color picker (quick re-select)
  const [customColors, setCustomColors] = useState<string[]>([]);
  const [selectedStitch, setSelectedStitch] = useState('cross');
  const [grid, setGrid] = useState<Record<string, string>>({});
  const [gridStitchTypes, setGridStitchTypes] = useState<Record<string, string>>({});
  const [cellFractions, setCellFractions] = useState<Record<string, number>>({});

  // ── Undo / Redo history (owner request 08-18) ──
  const [undoStack, setUndoStack] = useState<HistorySnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<HistorySnapshot[]>([]);
  // Reference mirrors of the current grid state, kept fresh every render so the
  // stable setCell/clearCell callbacks (empty deps) can snapshot the LIVE grid
  // without re-creating themselves or closing over a stale value.
  const gridRef = useRef(grid); gridRef.current = grid;
  const stitchTypesRef = useRef(gridStitchTypes); stitchTypesRef.current = gridStitchTypes;
  const fractionsRef = useRef(cellFractions); fractionsRef.current = cellFractions;
  // True from mousedown until the FIRST mutation of a gesture consumes it, so a
  // whole paint/erase stroke, flood fill, shape commit, or letter placement is
  // ONE undo step (never per-cell). Re-armed on every new gesture via the
  // onMouseDownCapture handler on the canvas container.
  const undoPendingRef = useRef(false);
  const lastSaved = useRef<Record<string, string>>({});
  // Save/Load state (F-2: studio toolbar Save/Load wired to /api/patterns)
  const [patternName, setPatternName] = useState('');
  // b133/b137: the saved pattern this design was loaded from — its id is sent
  // as patternId on generate so the server re-converts the SAME source image,
  // but ONLY when that pattern actually HAS a source (regenPayload). Direct-draw
  // patterns (the built-in bear, the stocking) store none, and carrying their
  // id made the backend 400 the whole generate (owner 10-29).
  const [loadedRegenSource, setLoadedRegenSource] = useState<LoadedRegenSource>(NO_REGEN_SOURCE);
  // Single entry point for every "this canvas is now a DIFFERENT design" path,
  // so a stale pattern id can never ride the next generate request.
  const clearLoadedRegenSource = useCallback(() => setLoadedRegenSource(NO_REGEN_SOURCE), []);
  const [isSavingPattern, setIsSavingPattern] = useState(false);
  const [savedPatterns, setSavedPatterns] = useState<SavedPatternSummary[]>([]);
  const [showPatternLoad, setShowPatternLoad] = useState(false);
  const [patternSaveMsg, setPatternSaveMsg] = useState<string | null>(null);
  // Batch A (designer-hardening.md): a failed save/load/delete must say why and
  // stay until dismissed — never a 2.5 s flash, never a silent no-op.
  const [patternError, setPatternError] = useState<string | null>(null);
  // A draft write that failed (browser storage full/blocked) is NOT silent: it
  // says so here and stays until dismissed or until a write succeeds again.
  const [draftError, setDraftError] = useState<string | null>(null);
  const [patternsLoadError, setPatternsLoadError] = useState<string | null>(null);
  const [isLoadingPatterns, setIsLoadingPatterns] = useState(false);
  const [loadingPatternId, setLoadingPatternId] = useState<string | null>(null);

  // Editing Tools state
  const [activeTool, setActiveTool] = useState<EditTool>('select');
  const [isMouseDown, setIsMouseDown] = useState(false);
  const [mirrorEnabled, setMirrorEnabled] = useState(false);
  const [cloneSource, setCloneSource] = useState<{ row: number; col: number } | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);

  // ── Phone shell (below lg) ────────────────────────────────────────────────
  // The Designer renders two trees: the desktop two-column layout (unchanged)
  // and the phone shell — top bar → canvas stage → bottom bar → one sheet.
  // Gating on the viewport rather than CSS keeps a hidden second copy of every
  // control out of the DOM, so the desktop DOM is exactly what it was.
  const isDesktop = useIsDesktop();
  /**
   * Phone sheet: one sheet, five tabs. It opens on the DESCRIBE panel (owner
   * 12-08, twice: "no where to write what you want to design"). The description
   * box and the product shapes are the only creative starting points on a
   * phone, so they are the first thing on screen instead of a tab nobody opens.
   */
  const [phoneSheet, setPhoneSheet] = useState<PhoneSheet>('ai');
  // The phone hides StitchGrid's own toolbar, so grid lines are controlled here
  // (the Canvas tab's switch) instead of inside StitchGrid.
  const [phoneGridLines, setPhoneGridLines] = useState(true);
  const [moreOpen, setMoreOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isProcessingImage, setIsProcessingImage] = useState(false);
  // An image that could not be read/traced used to leave the button stuck on
  // "Processing…" forever. It now ends with this persistent reason.
  const [imageError, setImageError] = useState<string | null>(null);
  const [numColors, setNumColors] = useState(15); // color count for quantization
  const [referenceImage, setReferenceImage] = useState<string | null>(null);
  const [showReference, setShowReference] = useState(true);
  const [referenceOpacity, setReferenceOpacity] = useState(0.20);

  // Image upload → grid conversion. Split in two: convertImageFile does the
  // work, handleImageUpload asks first when the canvas already has stitches.
  const convertImageFile = useCallback((file: File) => {
    setRestoredDraft(null); // an upload replaces the canvas -- no pending draft banner
    // b137: an imported image is a NEW design — the loaded pattern's saved
    // source is no longer what this canvas came from.
    clearLoadedRegenSource();
    setImageError(null); // a new pick clears the previous reason
    setIsProcessingImage(true);

    // ONE exit for every failure: the spinner stops AND the reason stays on
    // screen. Nothing here may leave the button on "Processing…".
    const fail = (stage: ImageImportStage) => {
      setIsProcessingImage(false);
      setImageError(describeImageImportFailure(stage));
    };

    const reader = new FileReader();
    reader.onerror = () => fail('read');
    reader.onabort = () => fail('read');
    reader.onload = (ev) => {
      const dataUrl = typeof ev.target?.result === 'string' ? ev.target.result : null;
      if (!dataUrl) {
        fail('read');
        return;
      }
      const img = new window.Image();
      // A damaged/unsupported file fires onerror instead of onload — without
      // this handler that image was lost and Upload never came back.
      img.onerror = () => fail('decode');
      img.onload = () => {
        // A 0×0 decode (truncated file) would divide by zero and trace nothing.
        if (!img.width || !img.height) {
          fail('decode');
          return;
        }
        try {
          // Maintain aspect ratio: fit image into grid dimensions
          const scale = Math.min(gridWidth / img.width, gridHeight / img.height);
          const drawW = Math.round(img.width * scale);
          const drawH = Math.round(img.height * scale);

          // Convert to grid at the aspect-preserving dimensions
          const result = imageToGrid(img, drawW, drawH, numColors);

          // Auto-frame: fit + center with a margin, and drop the detected
          // background (owner bug report — subjects were running flush into the
          // pattern border). Handles the old offsetX/offsetY centering too.
          const framed = framePatternInGrid(result.grid, {}, {}, gridWidth, gridHeight);

          clearHistory(); // image import is a fresh baseline — undo must not cross it
          setGrid(framed.grid);
          setGridStitchTypes(framed.stitchTypes);
          setCellFractions(framed.cellFractions);
          // Save the original image for the reference overlay — only once the
          // trace actually landed, so a failed import changes nothing.
          setReferenceImage(dataUrl);
          setShowReference(true);
          setIsProcessingImage(false);
        } catch {
          fail('trace');
        }
      };
      img.src = dataUrl;
    };
    try {
      reader.readAsDataURL(file);
    } catch {
      fail('read');
    }
  }, [gridWidth, gridHeight, numColors, clearLoadedRegenSource]);

  /** Upload entry point: tracing an image replaces the grid, so ask first. */
  const handleImageUpload = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    // Reset the input NOW so re-picking the same file still fires onChange
    // (the File object itself is kept in hand for the confirm).
    e.currentTarget.value = '';
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (Object.keys(grid).some((k) => Boolean(grid[k]))) {
      pendingUploadFile.current = file;
      setPendingUpload(true);
      return;
    }
    convertImageFile(file);
  }, [grid, convertImageFile]);

  const confirmImageUpload = () => {
    const file = pendingUploadFile.current;
    pendingUploadFile.current = null;
    setPendingUpload(false);
    if (file) convertImageFile(file);
  };

  const cancelImageUpload = () => {
    pendingUploadFile.current = null;
    setPendingUpload(false);
  };

  // Drawing tools state
  const [drawStart, setDrawStart] = useState<{ row: number; col: number } | null>(null);
  const [shapeEnd, setShapeEnd] = useState<{ row: number; col: number } | null>(null);

  // Shape browser state
  const [selectedShape, setSelectedShape] = useState<ClipartShape | null>(null);

  // AI pattern generation state (single-phase, handles both sync 200 and async 202)
  const [aiPrompt, setAiPrompt] = useState('');
  // Optional style chip (owner 12-10). null = no chip = today's prompt exactly.
  const [patternStyle, setPatternStyle] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  // Single-flight guard for Generate. It must be a REF, not the isGenerating
  // state: React state updates are async, so a double-click (or Enter racing a
  // click) both read isGenerating === false and start two generations — two
  // allowance units for one pattern. The ref flips synchronously on call 1.
  const generatingRef = useRef(false);
  const [aiError, setAiError] = useState('');
  const [aiStats, setAiStats] = useState<{ stitches: number; colors: number; backstitch: number; crossStitch: number } | null>(null);
  const [aiArtworkUrl, setAiArtworkUrl] = useState<string | null>(null);
  // Restore-draft guard (owner 09-14 "stick figure in every mask"): a saved
  // localStorage draft is held behind an explicit banner choice instead of
  // silently populating the canvas on mount (which kept reframing into masks).
  const [restoredDraft, setRestoredDraft] = useState<DesignerDraft | null>(null);
  // pendingPreset - ask before a preset click clears stitches off a canvas.
  const [pendingPreset, setPendingPreset] = useState<{ preset: CanvasPreset; stitchW: number; stitchH: number } | null>(null);

  // Destructive-action confirms (owner 11-17: nothing overwrites drawn work
  // silently). Each asks with the same amber ConfirmPanel the preset and
  // resize confirms use. They only appear when there is something to lose —
  // on an empty canvas every one of these actions runs straight through.
  const [pendingGenerate, setPendingGenerate] = useState(false);
  const [pendingUpload, setPendingUpload] = useState(false);
  // Reset (canvas header) and Clear grid (toolbar / phone More menu) are the
  // same action; the value remembers which button asked so the panel opens
  // next to it.
  const [pendingClear, setPendingClear] = useState<null | 'reset' | 'clear'>(null);
  const [pendingMaskFloor, setPendingMaskFloor] = useState(false);
  // The picked file is held here while the confirm is open, so the image is
  // only traced if the user says yes.
  const pendingUploadFile = useRef<File | null>(null);

  // CREATE-YOUR-OWN MODE (owner doctrine 10-26/10-29). Entered from the
  // below-floor steering: the AI mask flow is put away, no mask is applied and
  // the canvas is the user's to draw on. A preset click or "Generate again"
  // leaves it. Defaults to false, so every existing flow is untouched.
  const [createOwnMode, setCreateOwnMode] = useState(false);
  // pendingSaveConfirm - one-click confirm before saving a canvas that has no
  // AI source image (no previewUrl) so a restored-stale-grid save can't happen
  // silently.
  const [pendingSaveConfirm, setPendingSaveConfirm] = useState(false);
  const [pollingStatus, setPollingStatus] = useState('');
  // Pre-click cost visibility (owner rule ratified 10-30: EVERY generation costs
  // one allowance unit - the zero-AI-cost direct-draw designs included). This is a
  // read-only snapshot of the caller's allowance; null means "unknown", which
  // fails open and never blocks Generate.
  const [aiUsage, setAiUsage] = useState<AIUsageSnapshot | null>(null);
  /** Re-reads the allowance snapshot (GET /api/ai/usage - read-only, charges nothing). */
  const refreshAIUsage = useCallback(async () => {
    const snapshot = await api.getAIUsage();
    setAiUsage(snapshot);
    return snapshot;
  }, []);
  useEffect(() => {
    void refreshAIUsage();
  }, [refreshAIUsage]);
  // The cost line shown next to Generate BEFORE the click.
  const generationNotice = generationCostNotice(aiUsage, { signedIn: api.isAuthenticated() });
  // Premium art model toggle (Design Studio only; server enforces the tier gate).
  const [premiumModel, setPremiumModel] = useState(false);
  const isStudioTier = (typeof window !== 'undefined' && localStorage.getItem('stitchwise_tier')) === 'Design Studio';

  // Material Estimator state
  const [fabricCount, setFabricCount] = useState(14);
  
  // Active preset tracking (physical inches) — when set, fabric count changes recalc grid
  const [activePreset, setActivePreset] = useState<{ inchW: number; inchH: number; stitchFloor?: number } | null>(null);

  // DIRECT-DRAW ADOPTED CANVAS (b136): a direct-draw response adopts its own
  // grid dims verbatim, so the preset's inch-derived guide dims no longer
  // describe the canvas (owner 10-29: after the 54x54 bear adopt the dashed
  // 26-cell rose circle was still drawn across the bear's face). ONLY set on a
  // direct-draw adopt and cleared whenever another path re-derives the canvas,
  // so every non-direct-draw flow keeps its exact current behaviour.
  const [adoptedGuideDims, setAdoptedGuideDims] = useState<{ colW: number; rowH: number } | null>(null);

  // Product-shape guide for the active preset (null for custom canvases).
  // colW/rowH use the same inchesToStitches call the preset buttons use, so the
  // guide always matches the canvas exactly.
  const activeGuide: ProductGuide | null = React.useMemo(() => {
    if (!activePreset) return null;
    const preset = CANVAS_PRESETS.find(
      (p) => p.inchW === activePreset.inchW && p.inchH === activePreset.inchH,
    );
    if (!preset?.guide) return null;
    // b136: on a direct-draw adopt the guide is drawn at the ADOPTED canvas dims
    // (the preset's inches no longer describe the canvas). adoptedGuideDims is
    // null on every non-DD flow, so those stay byte-identical to before.
    const dims = presetStitches(activePreset, fabricCount);
    return {
      type: preset.guide,
      colW: adoptedGuideDims ? adoptedGuideDims.colW : dims.w,
      rowH: adoptedGuideDims ? adoptedGuideDims.rowH : dims.h,
    };
  }, [activePreset, fabricCount, adoptedGuideDims]);
  // Prompt-driven product shape (owner 10-19 P0 c9f3e630): on a CUSTOM
  // canvas (no active preset guide) a prompt that plainly names a product
  // shape must still be masked to that shape AND show its dashed overlay -
  // otherwise the server treats the canvas as a FRAME and the art bleeds
  // full-bleed square (her 100x100 "Red stock with snowflakes" save: 10000
  // cells colored, 3324 non-white cells outside the stocking silhouette).
  // The explicit preset guide always wins; the inferred guide is built AT
  // the canvas dims so mask + overlay line up.
  const inferredShape = React.useMemo(() => inferShapeFromPrompt(aiPrompt), [aiPrompt]);
  const effectiveGuide: ProductGuide | null = React.useMemo(() => {
    // Create-Your-Own is the manual path: no mask at all, not even an inferred one.
    if (createOwnMode) return null;
    if (activeGuide) return activeGuide;
    if (!inferredShape) return null;
    return { type: guideTypeForShape(inferredShape), colW: gridWidth, rowH: gridHeight };
  }, [activeGuide, inferredShape, gridWidth, gridHeight, createOwnMode]);

  // WHICH MASK IS ABOUT TO BE APPLIED — the preset's mask wins; on a custom
  // canvas a prompt that names a product shape infers one (same rule the mask
  // itself follows). null = no mask, so no floor to enforce.
  const activeMask: MaskKind | null = React.useMemo(() => {
    if (createOwnMode) return null;
    if (activePreset) {
      const preset = CANVAS_PRESETS.find(
        (p) => p.inchW === activePreset.inchW && p.inchH === activePreset.inchH,
      );
      return preset?.mask ?? null;
    }
    return inferredShape ? MASK_FOR_INFERRED_SHAPE[inferredShape] : null;
  }, [activePreset, inferredShape, createOwnMode]);

  // THE PER-MASK MINIMUM-GRID VERDICT (data/maskMinGrid.ts). When the chosen
  // grid is below the mask's floor the Designer says so in plain words,
  // pauses Generate and offers Create-Your-Own instead of quietly producing a
  // pattern the mask can't hold.
  const maskSteering = maskGridVerdict({
    mask: activeMask,
    gridWidth,
    gridHeight,
    fabricCount,
    prompt: aiPrompt,
  });

  // THE BASIC-SIMPLE-OPTIONS GALLERY (data/basicOptions.ts). Every mask gets a
  // row of one-click designs the AI can reliably complete — a single subject,
  // flat colours, thick outline. A pick only FILLS THE PROMPT; it never
  // generates, so the allowance line above Generate stays true.
  const basicOptions = basicOptionsFor(activeMask);

  /**
   * Zoom that frames a cols×rows grid in the strip of the phone stage the
   * bottom sheet does NOT cover. The sheet is fixed over the stage, so
   * `clientHeight` measures area the user cannot see — fitting to it hid the
   * bottom two-thirds of a loaded charm pattern (owner bug 12-10: "new bag
   * charm save. Cut off half the pattern."). Returns null when the stage has
   * not been laid out yet, so callers never fit against a 0×0 box.
   */
  const fitZoomToVisibleStage = useCallback((cols: number, rows: number): number | null => {
    const el = canvasRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const sheetEl = document.querySelector('[data-testid="phone-bottom-sheet"]');
    const { width, height } = visibleStageFor(
      { top: rect.top, bottom: rect.bottom, width: rect.width },
      sheetEl ? sheetEl.getBoundingClientRect().top : null,
    );
    if (width < 60 || height < 60) return null;
    return fitZoomFor(cols, rows, Math.max(120, width - 16), Math.max(120, height - 16));
  }, []);

  // Keep the whole canvas visible when the panel resizes (owner report 08-17:
  // shrinking the window after picking the Stocking cut the toe off). Only ever
  // zooms OUT, and only when the canvas would overflow the panel — deliberate
  // zoom-ins are left alone unless the panel physically shrinks.
  React.useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    // Track the panel's own size so re-fit only happens when the panel
    // SHRINKS. Growth events are caused by the canvas growing (user zoom-in /
    // larger canvas) and must NOT fight the user's zoom — otherwise the zoom
    // controls are neutralized on any canvas larger than the panel (owner
    // report 08-17: "unable to use paint, fill or any tools" — trapped at a
    // tiny auto-fit zoom where manual editing is unusable).
    const prevAvail = { w: Infinity, h: Infinity }; // first event always fits
    const doFit = () => {
      setZoom((z) => {
        const availW = Math.max(120, el.clientWidth - 48);
        const availH = Math.max(120, el.clientHeight - 48);
        if (availW >= prevAvail.w && availH >= prevAvail.h) {
          prevAvail.w = availW;
          prevAvail.h = availH;
          return z;
        }
        prevAvail.w = availW;
        prevAvail.h = availH;
        const canvasW = gridWidth * 12 * z;
        const canvasH = gridHeight * 12 * z;
        if (canvasW <= availW && canvasH <= availH) return z;
        return Math.min(z, fitZoomFor(gridWidth, gridHeight, availW, availH));
      });
    };
    const ro = new ResizeObserver(doFit);
    ro.observe(el);
    window.addEventListener('resize', doFit);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', doFit);
    };
  }, [gridWidth, gridHeight]);

  /** Frame the whole grid in the phone canvas stage (Fit button). */
  const fitCanvasToStage = useCallback(() => {
    const el = canvasRef.current;
    if (!el) return;
    setZoom(fitZoomFor(
      gridWidth,
      gridHeight,
      Math.max(120, el.clientWidth - 16),
      Math.max(120, el.clientHeight - 16),
    ));
  }, [gridWidth, gridHeight]);

  // Phone: open framed. The stage is the only space there is, so a fresh
  // canvas, a new preset, a loaded pattern and a resize all re-fit instead of
  // leaving the user staring at a corner of an oversized grid. The fit is to
  // the VISIBLE strip, not the stage's full height: the bottom sheet covers
  // the lower part of the stage, and the sheet's own size changes the strip
  // whenever it opens or closes.
  useEffect(() => {
    if (isDesktop) return;
    const z = fitZoomToVisibleStage(gridWidth, gridHeight);
    if (z !== null) setZoom(z);
  }, [isDesktop, gridWidth, gridHeight, fabricCount, phoneSheet, fitZoomToVisibleStage]);

  // Fetch the saved-pattern list when the phone More menu opens (the desktop
  // Load dropdown does this on click; the phone menu has no dropdown).
  useEffect(() => {
    if (!moreOpen) return;
    api.listPatterns().then(setSavedPatterns).catch(() => setSavedPatterns([]));
  }, [moreOpen]);

  // Phone Canvas tab: the same nine presets the desktop left column shows,
  // with their stitch size and physical size at the current fabric count.
  const phonePresetRows = CANVAS_PRESETS.map((preset) => {
    const { w, h } = presetStitches(preset, fabricCount);
    return {
      name: preset.name,
      stitchW: w,
      stitchH: h,
      meta: `${w}×${h} st · ${fmtInches(w, fabricCount)}″×${fmtInches(h, fabricCount)}″ on ${fabricCount}ct`,
      active: activePreset?.inchW === preset.inchW && activePreset?.inchH === preset.inchH,
    };
  });

  /** The same decision the desktop preset buttons make: never wipe stitches silently. */
  const handlePhonePreset = (name: string) => {
    const preset = CANVAS_PRESETS.find((p) => p.name === name);
    if (!preset) return;
    const { w, h } = presetStitches(preset, fabricCount);
    const hasStitches = Object.keys(grid).some((k) => grid[k]);
    if (hasStitches) {
      setPendingPreset({ preset, stitchW: w, stitchH: h });
      return;
    }
    startFreshPresetCanvas(preset, w, h);
  };

  /**
   * The five product shapes the owner looks for first (owner 12-08: "no option
   * for stocking bag charm..."). They sit at the TOP of the describe panel so a
   * phone never has to find the Canvas tab: same CANVAS_PRESETS, same handler,
   * same canvas + mask — and never a prompt and never a generation.
   */
  const PHONE_SHAPE_NAMES = ['Bag Charm', 'Stocking', 'Ornament', '5×7 Frame', 'Pillow'];
  const phoneShapeRow = PHONE_SHAPE_NAMES
    .map((name) => CANVAS_PRESETS.find((p) => p.name === name))
    .filter((preset): preset is CanvasPreset => Boolean(preset))
    .map((preset) => ({
      name: preset.name,
      active: activePreset?.inchW === preset.inchW && activePreset?.inchH === preset.inchH,
    }));

  /**
   * A shape picked in the describe panel. Identical to the Canvas tab, except
   * that a canvas which already holds stitches sends the sheet to the Canvas
   * tab, where the "replace what's on the canvas?" confirm lives — a pick from
   * here can never wipe drawn work silently.
   */
  const handleDescribeShape = (name: string) => {
    const hasStitches = Object.keys(grid).some((k) => grid[k]);
    handlePhonePreset(name);
    if (hasStitches) setPhoneSheet('canvas');
  };

  /** Fabric count on the phone re-derives an active preset's canvas, like desktop. */
  const handlePhoneFabricChange = (newCount: number) => {
    setFabricCount(newCount);
    if (activePreset) {
      const { w, h } = presetStitches(activePreset, newCount);
      requestResize(w, h);
    }
  };

  // The File tab lists saved patterns, so fetch them when it opens (the desktop
  // Load dropdown does the same on click).
  useEffect(() => {
    if (phoneSheet !== 'file') return;
    void loadPatternList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phoneSheet]);

  /** Arm a tool — shared by the desktop toolbar and the phone Tools tab. */
  const handleSelectTool = (id: string) => {
    setActiveTool(id as EditTool);
    if (id !== 'clone') setCloneSource(null);
    if (id !== 'mirror') setMirrorEnabled(false);
    if (id !== 'paint') setSelectedShape(null);
  };


  // Utility: stitches to inches based on fabric count
  const stitchesToInches = (stitches: number, count: number): number => stitches / count;

  // --- Material Estimation Calculations ---
  const threadPerStitchCm = 0.5;
  const threadPerStitchAdjustment = fabricCount / 14;

  const colorThreadEstimates = React.useMemo(() => {
    const counts: Record<string, { count: number; hex: string }> = {};
    Object.entries(grid).forEach(([, hex]) => {
      if (!hex) return;
      if (!counts[hex]) counts[hex] = { count: 0, hex };
      counts[hex].count++;
    });
    return Object.entries(counts).map(([hex, data]) => {
      const meters = data.count * threadPerStitchCm * threadPerStitchAdjustment / 100;
      const colorName = COLORS.find(c => c.hex === hex)?.name || hex;
      return { hex, colorName, stitchCount: data.count, meters: Math.round(meters * 100) / 100 };
    }).sort((a, b) => b.stitchCount - a.stitchCount);
  }, [grid, fabricCount]);

  const fabricEstimates = React.useMemo(() => {
    const widthInches = gridWidth / fabricCount;
    const heightInches = gridHeight / fabricCount;
    const fabricWidthInches = widthInches + 4;
    const fabricHeightInches = heightInches + 4;
    return {
      designWidthInches: Math.round(widthInches * 100) / 100,
      designHeightInches: Math.round(heightInches * 100) / 100,
      designWidthCm: Math.round(widthInches * 2.54 * 100) / 100,
      designHeightCm: Math.round(heightInches * 2.54 * 100) / 100,
      fabricWidthInches: Math.round(fabricWidthInches * 100) / 100,
      fabricHeightInches: Math.round(fabricHeightInches * 100) / 100,
      totalSkeins: Math.max(1, Math.ceil(colorThreadEstimates.reduce((sum, c) => sum + c.meters, 0) / 8.7)),
    };
  }, [gridWidth, gridHeight, fabricCount, colorThreadEstimates]);

  const FABRIC_COUNTS = [11, 13, 14, 18, 22, 25, 28, 32, 36];

  // Alphabet tool state
  const [alphabetText, setAlphabetText] = useState('');
  const [selectedFontId, setSelectedFontId] = useState('block');
  const [placeRow, setPlaceRow] = useState(4);
  const [placeCol, setPlaceCol] = useState(2);

  // ── Undo / Redo handlers ──
  // Capture the CURRENT grid once per committed edit (gated by undoPendingRef).
  // Reads the reference mirrors so it stays correct from any call site without
  // re-creating this callback. Pushing a new edit always clears the redo stack.
  const pushIfPending = useCallback(() => {
    if (!undoPendingRef.current) return;
    undoPendingRef.current = false;
    setRedoStack([]);
    setUndoStack(prev => pushSnapshot(prev, {
      grid: { ...gridRef.current },
      stitchTypes: { ...stitchTypesRef.current },
      fractions: { ...fractionsRef.current },
    }));
  }, []);

  // New-baseline operations (load pattern, image import, AI generation, preset
  // click, Clear, resize) wipe history so Ctrl+Z never jumps across a
  // load/regenerate/resize boundary.
  const clearHistory = useCallback(() => {
    setUndoStack([]);
    setRedoStack([]);
    undoPendingRef.current = false;
  }, []);

  const handleUndo = useCallback(() => {
    const popped = popSnapshot(undoStack);
    if (!popped.top) return;
    const current: HistorySnapshot = {
      grid: { ...gridRef.current },
      stitchTypes: { ...stitchTypesRef.current },
      fractions: { ...fractionsRef.current },
    };
    setUndoStack(popped.stack);
    setRedoStack(prev => pushSnapshot(prev, current));
    setGrid({ ...popped.top.grid });
    setGridStitchTypes({ ...popped.top.stitchTypes });
    setCellFractions({ ...popped.top.fractions });
    undoPendingRef.current = false; // a fresh gesture must re-arm before pushing
  }, [undoStack]);

  const handleRedo = useCallback(() => {
    const popped = popSnapshot(redoStack);
    if (!popped.top) return;
    const current: HistorySnapshot = {
      grid: { ...gridRef.current },
      stitchTypes: { ...stitchTypesRef.current },
      fractions: { ...fractionsRef.current },
    };
    setRedoStack(popped.stack);
    setUndoStack(prev => pushSnapshot(prev, current));
    setGrid({ ...popped.top.grid });
    setGridStitchTypes({ ...popped.top.stitchTypes });
    setCellFractions({ ...popped.top.fractions });
  }, [redoStack]);

  // Keyboard shortcuts: Ctrl+Z undo, Ctrl+Shift+Z / Ctrl+Y redo. Ignore while
  // typing in an input/select/textarea so text entry (alphabet, hex) is unaffected.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo(); else handleUndo();
      } else if (key === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo]);

  const setCell = useCallback((row: number, col: number, color: string, stitch: string) => {
    pushIfPending(); // snapshot once at the start of this gesture's first mutation
    const key = `${row},${col}`;
    setGrid(prev => ({ ...prev, [key]: color }));
    setGridStitchTypes(prev => ({ ...prev, [key]: stitch }));
    // A full paint must render solid — clear any leftover fractional-fill entry
    // (owner report 08-17: painting white over a tan area randomly half-filled,
    // because shape-tool edge fractions from the tan fill were still clipping
    // freshly painted cells with the #fdf2f8 diagonal).
    setCellFractions(prev => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, [pushIfPending]);

  const clearCell = useCallback((row: number, col: number) => {
    pushIfPending(); // snapshot once at the start of this gesture's first mutation
    const key = `${row},${col}`;
    setGrid(prev => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setGridStitchTypes(prev => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setCellFractions(prev => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, [pushIfPending]);

  const handlePlaceText = useCallback(() => {
    if (!alphabetText.trim()) return;
    undoPendingRef.current = true; // the Place button isn't a canvas gesture — arm manually
    const font = FONTS.find(f => f.id === selectedFontId) || FONTS[0];
    renderTextToGrid(alphabetText, font, placeRow, placeCol, selectedColor, selectedStitch, gridWidth, gridHeight, setCell);
    setAlphabetText('');
  }, [alphabetText, selectedFontId, placeRow, placeCol, selectedColor, selectedStitch, gridWidth, gridHeight, setCell]);

  const mirrorCellEdit = useCallback((row: number, col: number, color: string, stitch: string) => {
    if (!mirrorEnabled) return;
    const mirroredRow = gridHeight - 1 - row;
    const mirroredCol = gridWidth - 1 - col;
    if (mirroredRow === row && mirroredCol === col) return;
    setCell(mirroredRow, mirroredCol, color, stitch);
  }, [mirrorEnabled, gridWidth, gridHeight, setCell]);

  const handleCellAction = useCallback((row: number, col: number) => {
    const key = `${row},${col}`;

    // Shape stamping: only when paint tool is active
    // If a shape is selected from the ShapePicker, clicking with paint stamps it
    if (selectedShape && activeTool === 'paint') {
      pushIfPending(); // one stamp = one undo step
      const result = stampShape(grid, gridStitchTypes, selectedShape, row, col, selectedColor, selectedStitch, gridWidth, gridHeight);
      setGrid(result.grid);
      setGridStitchTypes(result.stitchTypes);
      return; // shape stays selected for multiple stamps
    }

    switch (activeTool) {
      case 'erase': {
        clearCell(row, col);
        if (mirrorEnabled) {
          const mRow = gridHeight - 1 - row;
          const mCol = gridWidth - 1 - col;
          if (mRow !== row || mCol !== col) clearCell(mRow, mCol);
        }
        break;
      }
      case 'paint': {
        setCell(row, col, selectedColor, selectedStitch);
        if (mirrorEnabled) mirrorCellEdit(row, col, selectedColor, selectedStitch);
        break;
      }
      case 'eyedropper': {
        const existingColor = grid[key];
        if (existingColor) { setSelectedColor(existingColor); setActiveTool('paint'); }
        break;
      }
      case 'clone': {
        if (!cloneSource) {
          if (grid[key]) setCloneSource({ row, col });
        } else {
          const srcKey = `${cloneSource.row},${cloneSource.col}`;
          const srcColor = grid[srcKey];
          const srcStitch = gridStitchTypes[srcKey];
          if (srcColor) {
            setCell(row, col, srcColor, srcStitch || 'cross');
            if (mirrorEnabled) mirrorCellEdit(row, col, srcColor, srcStitch || 'cross');
          }
          setCloneSource(null);
        }
        break;
      }
      // ── Drawing Tools ──
      case 'rectangle':
      case 'circle':
      case 'line': {
        if (!drawStart) {
          setDrawStart({ row, col });
          setShapeEnd(null);
        } else {
          // Draw the shape
          const r1 = Math.min(drawStart.row, row);
          const r2 = Math.max(drawStart.row, row);
          const c1 = Math.min(drawStart.col, col);
          const c2 = Math.max(drawStart.col, col);
          const cx = (c1 + c2) / 2;
          const cy = (r1 + r2) / 2;
          const rx = Math.max(0.5, (c2 - c1) / 2);
          const ry = Math.max(0.5, (r2 - r1) / 2);

          const newFractions: Record<string, number> = {};
          for (let r = r1; r <= r2; r++) {
            for (let c = c1; c <= c2; c++) {
              if (activeTool === 'rectangle') {
                // Grid-aligned rectangle: every cell in [r1..r2]×[c1..c2] is
                // fully inside — fill solid. (Owner report 08-17: "Rectangle
                // drags but does not fill solid. It is scattered grids of
                // color." Old code sampled 4 subpixel points over r1-1..r2+1,
                // so a 1×1 rect hit zero samples at its own cell (nothing
                // filled) while the four diagonal halo cells filled — scattered
                // dots, and every rect came out one cell oversized.)
                setCell(r, c, selectedColor, selectedStitch);
              } else if (activeTool === 'circle') {
                // Compute fraction: sample 4 sub-pixel points per cell
                let hits = 0;
                for (const [sr, sc] of [[0.25,0.25],[0.25,0.75],[0.75,0.25],[0.75,0.75]]) {
                  const dx = (c + sc - cx) / rx;
                  const dy = (r + sr - cy) / ry;
                  if (dx * dx + dy * dy <= 1) hits++;
                }
                if (hits === 4) {
                  setCell(r, c, selectedColor, selectedStitch);
                } else if (hits > 0) {
                  newFractions[`${r},${c}`] = hits / 4;
                  setCell(r, c, selectedColor, selectedStitch);
                }
              } else if (activeTool === 'line') {
                const d = distToSegment(c + 0.5, r + 0.5, drawStart.col + 0.5, drawStart.row + 0.5, col + 0.5, row + 0.5);
                if (d < 1) {
                  setCell(r, c, selectedColor, selectedStitch);
                } else if (d < 1.5) {
                  newFractions[`${r},${c}`] = 0.5;
                  setCell(r, c, selectedColor, selectedStitch);
                }
              }
            }
          }
          setCellFractions(prev => ({ ...prev, ...newFractions }));
          setDrawStart(null);
          setShapeEnd(null);
        }
        break;
      }
      case 'fill': {
        // Flood fill
        const targetColor = grid[key] || '';
        const fillColor = selectedColor;
        if (targetColor === fillColor) break;
        pushIfPending(); // one flood fill = one undo step
        const newGrid = { ...grid };
        const newStitchTypes = { ...gridStitchTypes };
        const newFractions = { ...cellFractions };
        const stack = [{ row, col }];
        const visited = new Set<string>();
        visited.add(key);
        while (stack.length > 0) {
          const { row: r, col: c } = stack.pop()!;
          const k = `${r},${c}`;
          if ((grid[k] || '') !== targetColor) continue;
          newGrid[k] = fillColor;
          newStitchTypes[k] = selectedStitch;
          delete newFractions[k];
          for (const [dr, dc] of [[-1,0],[1,0],[0,-1],[0,1]]) {
            const nr = r + dr, nc = c + dc;
            if (nr < 0 || nr >= gridHeight || nc < 0 || nc >= gridWidth) continue;
            const nk = `${nr},${nc}`;
            if (visited.has(nk)) continue;
            visited.add(nk);
            stack.push({ row: nr, col: nc });
          }
        }
        setGrid(newGrid);
        setGridStitchTypes(newStitchTypes);
        setCellFractions(newFractions);
        break;
      }
      case 'pan': {
        // Pan is handled by scroll — no-op on cell click
        break;
      }
      case 'half': {
        // Half-stitch: cycle empty → 0.5 fraction → full → empty
        const currentFrac = cellFractions[key];
        if (!grid[key]) {
          // Empty → half-fill
          setCell(row, col, selectedColor, selectedStitch);
          setCellFractions(prev => ({ ...prev, [key]: 0.5 }));
          if (mirrorEnabled) {
            const mRow = gridHeight - 1 - row;
            const mCol = gridWidth - 1 - col;
            if (mRow !== row || mCol !== col) {
              setCell(mRow, mCol, selectedColor, selectedStitch);
              setCellFractions(prev => ({ ...prev, [`${mRow},${mCol}`]: 0.5 }));
            }
          }
        } else if (currentFrac === 0.5) {
          // Half → full (remove fraction)
          setCellFractions(prev => {
            const next = { ...prev };
            delete next[key];
            return next;
          });
          if (mirrorEnabled) {
            const mRow = gridHeight - 1 - row;
            const mCol = gridWidth - 1 - col;
            if (mRow !== row || mCol !== col) {
              setCellFractions(prev => {
                const next = { ...prev };
                delete next[`${mRow},${mCol}`];
                return next;
              });
            }
          }
        } else {
          // Full → empty
          clearCell(row, col);
          setCellFractions(prev => {
            const next = { ...prev };
            delete next[key];
            return next;
          });
          if (mirrorEnabled) {
            const mRow = gridHeight - 1 - row;
            const mCol = gridWidth - 1 - col;
            if (mRow !== row || mCol !== col) {
              clearCell(mRow, mCol);
              setCellFractions(prev => {
                const next = { ...prev };
                delete next[`${mRow},${mCol}`];
                return next;
              });
            }
          }
        }
        break;
      }
      case 'alphabet': {
        // Click to place text at click position
        if (alphabetText.trim()) {
          const font = FONTS.find(f => f.id === selectedFontId) || FONTS[0];
          renderTextToGrid(alphabetText, font, row, col, selectedColor, selectedStitch, gridWidth, gridHeight, setCell);
        }
        break;
      }
      default: {
        pushIfPending(); // default tool toggles a cell — one toggle = one undo step
        const newGrid = { ...grid };
        const newStitchTypes = { ...gridStitchTypes };
        if (newGrid[key] === selectedColor) {
          delete newGrid[key];
          delete newStitchTypes[key];
        } else {
          newGrid[key] = selectedColor;
          newStitchTypes[key] = selectedStitch;
        }
        setGrid(newGrid);
        setGridStitchTypes(newStitchTypes);

        if (mirrorEnabled) {
          const mRow = gridHeight - 1 - row;
          const mCol = gridWidth - 1 - col;
          if (mRow !== row || mCol !== col) {
            const mKey = `${mRow},${mCol}`;
            if (newGrid[key] === selectedColor) {
              newGrid[mKey] = selectedColor;
              newStitchTypes[mKey] = selectedStitch;
            } else {
              delete newGrid[mKey];
              delete newStitchTypes[mKey];
            }
            setGrid({ ...newGrid });
            setGridStitchTypes({ ...newStitchTypes });
          }
        }
        break;
      }
    }
  }, [activeTool, alphabetText, clearCell, cloneSource, grid, gridStitchTypes, gridWidth, gridHeight, mirrorCellEdit, mirrorEnabled, selectedColor, selectedFontId, selectedStitch, setCell, drawStart, selectedShape, cellFractions, pushIfPending]);

  const handleCellHover = useCallback((row: number, col: number) => {
    if (!isMouseDown) return;
    if (activeTool === 'paint') {
      setCell(row, col, selectedColor, selectedStitch);
      if (mirrorEnabled) mirrorCellEdit(row, col, selectedColor, selectedStitch);
    } else if (activeTool === 'erase') {
      clearCell(row, col);
      if (mirrorEnabled) {
        const mRow = gridHeight - 1 - row;
        const mCol = gridWidth - 1 - col;
        if (mRow !== row || mCol !== col) clearCell(mRow, mCol);
      }
    } else if (activeTool === 'half') {
      // On drag: set half-fill if cell is empty
      const key = `${row},${col}`;
      if (!grid[key]) {
        setCell(row, col, selectedColor, selectedStitch);
        setCellFractions(prev => ({ ...prev, [key]: 0.5 }));
      }
    } else if (activeTool === 'rectangle' || activeTool === 'circle' || activeTool === 'line') {
      // Shape drag: update the live preview endpoint
      if (drawStart) setShapeEnd({ row, col });
    }
  }, [activeTool, clearCell, isMouseDown, mirrorCellEdit, mirrorEnabled, selectedColor, selectedStitch, setCell, grid, gridWidth, gridHeight, drawStart, setShapeEnd]);

  /** Clear/Reset entry point: wiping a drawn canvas always asks first. */
  const requestClearGrid = (from: 'reset' | 'clear') => {
    if (!canvasHasStitches) {
      handleClearGrid();
      return;
    }
    setPendingClear(from);
  };

  const confirmClearGrid = () => {
    setPendingClear(null);
    handleClearGrid();
  };

  const handleClearGrid = () => {
    // b137: Clear starts a blank design — no saved pattern owns this canvas.
    clearLoadedRegenSource();
    setRestoredDraft(null); // an explicit Clear also dismisses the restore banner
    clearHistory(); // Clear starts a brand-new baseline
    setGrid({});
    setGridStitchTypes({});
    setCellFractions({});
    setCloneSource(null);
    setSelectedShape(null);
    setDrawStart(null);
    setReferenceImage(null);
    setShowReference(false);
    setReferenceOpacity(0.20);
    setAiError('');
    setAiStats(null);
    setPollingStatus('');
  };
  // ── Pattern Save / Load (F-2) ──
  /** The reason a pattern action failed, in words the user can act on. */
  const patternFailureReason = (err: unknown): string =>
    err instanceof Error && err.message ? err.message : 'Something went wrong. Try again.';
  const doSavePattern = async () => {
    const name = patternName.trim() || `Pattern ${new Date().toLocaleDateString()}`;
    const stitchData = buildManualGridData(grid, gridStitchTypes, gridWidth, gridHeight);
    const payloadGrid: SavedPatternCell[][] = stitchData.grid.map(row =>
      row.map(cell => {
        const c: SavedPatternCell = { color: cell.color || '' };
        // Carry non-cross stitch type through dmcCode so it round-trips
        if (cell.stitchType && cell.stitchType !== 'cross') c.dmcCode = cell.stitchType;
        return c;
      }),
    );
    const gridSize = Math.max(16, Math.min(500, Math.max(gridWidth, gridHeight)));
    // b134-follow-up (d1ee3f17): hard-clip hand-drawn spill to the visible
    // circle at SAVE time for small circle-guide designs — the server clips
    // NEW generations only (b131/b132 clipShapeEdge); manual edits made
    // after generation would otherwise persist straddling ring cells
    // outside the drawn guide (center in, corners out).
    const savePayloadGrid =
      effectiveGuide?.type === 'circle'
        ? clipGridToCircleCorners(payloadGrid)
        : payloadGrid;
    setIsSavingPattern(true);
    setPatternSaveMsg(null);
    setPatternError(null);
    try {
      // Save provenance: the AI prompt + source artwork (data URL) travel with
      // the design so it round-trips on load (backend persists both columns).
      await api.savePattern(name, savePayloadGrid, stitchData.dmcPalette, gridSize, stitchData.totalStitches, {
        prompt: aiPrompt.trim() || undefined,
        sourceImage: aiArtworkUrl || undefined,
      });
      setPatternName('');
      setShowPatternLoad(false);
      setPatternSaveMsg(`Saved "${name}"!`);
      setTimeout(() => setPatternSaveMsg(null), 2500);
    } catch (err) {
      // A backend that answered and refused (401/500/…) lands here and the
      // message stays until the user dismisses it.
      setPatternError(`Save failed. ${patternFailureReason(err)}`);
    } finally {
      setIsSavingPattern(false);
    }
  };

  const confirmSaveWithoutSource = () => {
    setPendingSaveConfirm(false);
    void doSavePattern();
  };

  // Save guard: saving a canvas that has NO AI source image means the stored
  // pixels are exactly what's on canvas right now (a restored stale grid
  // included) — ask once, never save silently (owner 09-14).
  const handleSavePattern = async () => {
    if (!aiArtworkUrl) {
      const stitchData = buildManualGridData(grid, gridStitchTypes, gridWidth, gridHeight);
      if (stitchData.totalStitches > 0) {
        setPendingSaveConfirm(true);
        return;
      }
    }
    await doSavePattern();
  };
  const loadPatternList = async () => {
    setIsLoadingPatterns(true);
    setPatternsLoadError(null);
    try {
      const patterns = await api.listPatterns();
      setSavedPatterns(patterns);
    } catch (err) {
      // Never render a failed list as "No saved patterns yet" — that reads as
      // "you have none" (Batch A).
      setPatternsLoadError(patternFailureReason(err));
    } finally {
      setIsLoadingPatterns(false);
    }
  };
  const handleLoadPatterns = async () => {
    await loadPatternList();
    setShowPatternLoad(prev => !prev);
  };
  const handleLoadPattern = async (id: string) => {
    setRestoredDraft(null); // an explicit library load wins over any pending draft
    setPatternError(null);
    setLoadingPatternId(id);
    try {
      const p = await api.loadPattern(id);
      if (!p) throw new Error('That pattern is no longer in your library.');
      // Restore grid dims + cells from the persisted grid
      const height = p.grid.length;
      const width = p.grid[0]?.length || p.gridSize;
      setGridWidth(width);
      setGridHeight(height);
      setAdoptedGuideDims(null); // b136: the loaded pattern owns the canvas dims
      const restored: Record<string, string> = {};
      const restoredTypes: Record<string, string> = {};
      p.grid.forEach((row, r) => {
        row.forEach((cell, c) => {
          if (cell.color) restored[`${r},${c}`] = cell.color;
          if (cell.dmcCode) restoredTypes[`${r},${c}`] = cell.dmcCode;
        });
      });
      setGrid(restored);
      setGridStitchTypes(restoredTypes);
      clearHistory(); // loading a saved pattern is a fresh baseline
      // Show the whole loaded design in the panel (e.g. a granted stocking/trout).
      // On a phone this fits the strip ABOVE the sheet — the sheet covers the
      // bottom two-thirds of the stage, and fitting to the stage's full height
      // put most of a 54×54 charm under it (owner bug 12-10).
      const z = fitZoomToVisibleStage(width, height);
      if (z !== null) setZoom(z);
      setPatternName(p.name);
      // b133/b137: remember which saved pattern this design came from so a
      // later "generate" re-converts ITS saved source image (deterministic
      // regenerate) instead of rolling a brand-new AI subject — and remember
      // whether that pattern HAS a source at all. Captured HERE, from the load
      // response, never re-derived later: a source-less design (every
      // direct-draw pattern) must never send patternId.
      setLoadedRegenSource(regenSourceAfterLoad(id, p.sourceImage));
      // Restore AI provenance so a round-trip load→save keeps the prompt +
      // source artwork (owner 09-11: "teddy bear ornament2" saved with a NULL
      // sourceImage — the load path never restored it, so the save lost it).
      setAiPrompt(p.prompt || '');
      setAiArtworkUrl(p.sourceImage || null);
      setShowPatternLoad(false);
      setPatternSaveMsg(`Loaded "${p.name}" (${width}×${height}).`);
      setTimeout(() => setPatternSaveMsg(null), 2500);
    } catch (err) {
      setPatternError(`Load failed. ${patternFailureReason(err)}`);
    } finally {
      setLoadingPatternId(null);
    }
  };
  const handleDeletePattern = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setPatternError(null);
    try {
      // Only drop the row once the server confirmed the delete (Batch A).
      await api.deletePattern(id);
      setSavedPatterns(prev => prev.filter(p => p.id !== id));
    } catch (err) {
      setPatternError(`Delete failed. ${patternFailureReason(err)}`);
    }
  };

  /** Single-phase generation: prompt → pattern (handles sync 200 and async 202 with polling) */
  const handleGenerate = useCallback(async () => {
    // Below the mask's minimum grid the button is disabled — Enter must not
    // slip past it (the steering panel offers a route instead).
    if (maskSteering.below) return;
    if (!aiPrompt.trim() || generatingRef.current) return;
    generatingRef.current = true;
    setIsGenerating(true);
    setAiError('');
    setAiStats(null);
    setAiArtworkUrl(null);
    setPollingStatus('');
    try {
      // Keep the CURRENT canvas size — AI generation must never resize the
      // canvas (owner bug report 08-17: generating on the 11x17 stocking
      // canvas came back as a 100x100 grid because the backend clamps grid
      // sizes >200 and the old code then replaced the canvas with the
      // returned square). The generated art is auto-framed into the canvas
      // we already have, exactly like image upload does.
      const canvasW = gridWidth;
      const canvasH = gridHeight;
      // A selected product template (preset) IS the output size: when one is
      // active, always force the target to the preset's physical stitch dims at
      // this fabric count, so a stale/larger canvas can never make the pattern
      // come out at the wrong size (owner 08-18: picked the 5x5 ornament
      // template but the pattern was made on a 17x17 canvas left over from an
      // earlier generation). Computed BEFORE the API call so the backend can
      // generate art at the exact canvas aspect/size (owner 09-03: a square
      // 200x200 art crushed into a 154x238 stocking lost coverage -> 27% fill).
      const presetDims = activePreset ? presetStitches(activePreset, fabricCount) : null;
      const presetW = presetDims ? presetDims.w : canvasW;
      const presetH = presetDims ? presetDims.h : canvasH;
      const targetW = presetW;
      const targetH = presetH;
      // Legacy gridSize stays for backward compat; the backend uses
      // canvasWidth/canvasHeight when present to generate at the correct
      // aspect. No maxColors:6 — the backend decides the color cap so scenes
      // keep 10-16 distinct colors instead of collapsing to 5 browns.
      const gridSize = Math.min(240, Math.max(canvasW, canvasH, 200));
      setPollingStatus(
        premiumModel && isStudioTier
          ? 'Generating with the premium art model — this can take 1–3 minutes…'
          : 'Generating your pattern — this usually takes about a minute…'
      );
      // Map the preset guide type to the backend's accepted shape enum
      // (see aiShapeForGuide). Sending the raw guide type (e.g. 'circle') would
      // 400 the schema and fail AI generation (owner test 09-03).
      const aiShape = aiShapeForGuide(effectiveGuide?.type);
      const data = await api.generatePatternFromText(aiPrompt.trim(), {
        gridSize,
        fabricCount,
        canvasWidth: targetW,
        canvasHeight: targetH,
        shape: aiShape,
        premiumModel: premiumModel && isStudioTier ? true : undefined,
        // Style chip: only sent when one is selected, so an untouched
        // sheet produces exactly the request it produced before.
        style: patternStyle ?? undefined,
        // b133/b137: a design opened from the pattern library carries its pattern
        // id so "generate" on a saved design REGENERATES that design's saved
        // source image deterministically (no new AI subject) — backend re-converts
        // the stored sourceImage with the product shape recovered from the pattern
        // name + prompt. regenPayload() emits patternId ONLY when that saved
        // pattern has a usable source, mirroring the backend's own guard: a
        // source-less design (direct-draw) falls through to a fresh generation
        // instead of the guaranteed 400 "no saved source image".
        ...regenPayload(loadedRegenSource),
      });
      // Backend quality gate: if the image didn't convert cleanly, say so
      // instead of silently showing a bad grid (owner 09-03 definition of done).
      if (data.conversionWarning) {
        setAiError(
          `${data.conversionWarning} This didn't convert to a clean stitchable pattern — try rewording your prompt and generating again.`
        );
      }

      // Process the response into the grid
      const newGrid: Record<string, string> = {};
      const newStitchTypes: Record<string, string> = {};
      let backstitch = 0;
      let crossStitch = 0;
      const dmcSet = new Set<string>();

      for (let r = 0; r < data.grid.length; r++) {
        for (let c = 0; c < data.grid[r].length; c++) {
          const color = data.grid[r][c];
          if (color) {
            const key = `${r},${c}`;
            newGrid[key] = color;
            const st = (data.stitchTypes?.[r]?.[c]) || 'cross';
            newStitchTypes[key] = st;
            if (st === 'back') backstitch++;
            else crossStitch++;
          }
        }
      }

      const newH = data.grid.length;
      const newW = data.grid[0]?.length || 0;
      let finalGrid = newGrid;
      let finalStitchTypes = newStitchTypes;
      let finalW = targetW;
      let finalH = targetH;
      if (newW > 0 && newH > 0) {
        // REGENERATE-DIMS (owner retest2 10-26): ALWAYS adopt the response
        // grid VERBATIM — the backend emits the exact requested canvas (b133
        // non-square support), so no re-framing is ever legitimate. The legacy
        // dimsMatch/framePatternInGrid fallback re-framed a 54×54 direct-draw
        // response down to a stale 28-canvas ("blank center, weird outlines")
        // and must never run again.
        const resolved = resolveGenerationResponse({
          newGrid,
          newStitchTypes,
          newW,
          newH,
          targetW,
          targetH,
        });
        finalGrid = resolved.grid;
        finalStitchTypes = resolved.stitchTypes;
        finalW = resolved.width;
        finalH = resolved.height;
      }

      // Mask generated art to the ACTIVE/EFFECTIVE PRODUCT-SHAPE GUIDE (owner
      // request: any preset mask must contain the AI image) — circle
      // (ornament), rounded rect (pillow), stocking silhouette. On custom
      // canvases the prompt-inferred guide (owner 10-19 P0) clips the same
      // way. Frames are the full canvas.
      if (effectiveGuide && shouldMaskGeneration({ directDraw: data.directDraw, hasGuide: true, targetW })) {
        // Clamp the mask guide to the canvas — identical clamp to drawGuide in
        // StitchGrid.tsx, so the mask and the visibly drawn guide are always the
        // same canvas-tangent shape. Without this, a fabric-count change that
        // resized the guide memo but not the canvas (declined resize) made the
        // mask and the drawn circle disagree, and generated art appeared outside
        // the visible circle (owner 08-18: "did not stay in the circle").
        const maskW = finalW > 0 ? finalW : targetW;
        const maskH = finalH > 0 ? finalH : targetH;
        const maskGuide = effectiveGuide.type === 'rect'
          ? effectiveGuide
          : {
              ...effectiveGuide,
              colW: Math.min(effectiveGuide.colW, maskW),
              rowH: Math.min(effectiveGuide.rowH, maskH),
            };
        const masked = maskGridToGuide(maskGuide, finalGrid, finalStitchTypes, maskW, maskH);
        finalGrid = masked.grid;
        finalStitchTypes = masked.types;
      }

      // Back-stitch only on canvases big enough to read outlines (>=90).
      // Tiny ornament canvases (42x42, 70x70) get NO auto back-stitch — the
      // boundaries traced on every other cell made them a 'blob mess'
      // (owner 09-03). Larger canvases keep the denser-outline behavior.
      if (activePreset && Math.min(targetW, targetH) >= 90) {
        finalStitchTypes = applyBackstitchOutlines(finalGrid, finalStitchTypes, targetW, targetH);
      }
      setGrid(finalGrid);
      setGridStitchTypes(finalStitchTypes);
      // REGENERATE-DIMS (owner retest2 10-26): adopt the RESPONSE dims as the
      // canvas unconditionally when the response changed them — the stale
      // 28-canvas was why the charm's 54×54 bear saved (and showed) at 28.
      // b136: this is now the ONLY place the post-generation canvas is decided
      // (see resolvePostGenerationCanvas). The legacy "preset dims win" block
      // that used to run ~30 lines below re-applied presetW/presetH whenever
      // presetW !== canvasW — on the SECOND generate of a session canvasW is
      // the ADOPTED 54 while presetW is still the 28 preset, so it snapped the
      // canvas back to 28 while the grid stayed 54x54 (windowed render, 28x28
      // save, undo already cleared). A direct-draw adopt is final.
      const nextCanvas = resolvePostGenerationCanvas({
        directDraw: !!data.directDraw,
        adoptedW: finalW,
        adoptedH: finalH,
        canvasW,
        canvasH,
        presetW,
        presetH,
        hasPreset: !!activePreset,
      });
      if (nextCanvas.width !== gridWidth || nextCanvas.height !== gridHeight) {
        setGridWidth(nextCanvas.width);
        setGridHeight(nextCanvas.height);
      }
      // b136: the drawn guide follows the adopted canvas on a direct-draw
      // response (owner-visible: the rose circle must not cut across the bear's
      // face). Cleared for AI responses so non-DD flows keep today's guide.
      setAdoptedGuideDims(
        data.directDraw && finalW > 0 && finalH > 0 ? { colW: finalW, rowH: finalH } : null,
      );
      clearHistory(); // AI generation is a fresh baseline — undo must not cross it
      // A fresh AI result supersedes any pre-AI draft: write the NEW canvas to
      // the stored draft immediately, so the next session restores this result
      // -- never the stale grid that was on canvas before generation (owner
      // 09-14 "stick figure in every mask"). The debounced persist effect
      // keeps the draft current from here on.
      setRestoredDraft(null);
      const freshDraft: DesignerDraft = {
        grid: finalGrid,
        stitchTypes: finalStitchTypes,
        gridWidth: finalW,
        gridHeight: finalH,
        savedAt: new Date().toISOString(),
        aiPrompt: aiPrompt.trim(),
        hasAiArtwork: !!data.previewUrl,
        cellFractions: {}, // a fresh generation starts with no partial cells
        aiArtworkUrl: data.previewUrl || undefined,
      };
      // Best-effort: a full store must not fail the generation — but it is
      // never silent, the same reason the debounced write shows is set here.
      setDraftError(persistDesignerDraft(freshDraft));
      // (b136) The "when a product template is active the canvas becomes the
      // preset size" re-apply that used to live here is now folded into
      // resolvePostGenerationCanvas above, where it can never override a
      // direct-draw adopt. Non-preset/non-DD behaviour is unchanged.
      setCellFractions({});
      setReferenceImage(null);
      setShowReference(false);

      // Collect DMC palette info
      if (data.dmcPalette) {
        data.dmcPalette.forEach(c => dmcSet.add(c.code));
      }

      setAiStats({
        stitches: Object.keys(finalGrid).length,
        colors: dmcSet.size,
        backstitch,
        crossStitch,
      });
      setAiArtworkUrl(data.previewUrl || null);
      setPollingStatus('');
    } catch (err: unknown) {
      const base = describeAiGenerationError(err, 'Failed to generate pattern. Please try again.');
      if (allowanceWasRefunded(err)) {
        // The server gave the unit back (a generation that produced nothing
        // must not keep it) - re-read the allowance and say so on screen.
        const snapshot = await refreshAIUsage();
        setAiError(`${base}${refundedUnitNotice(snapshot)}`);
      } else {
        setAiError(base);
      }
      setPollingStatus('');
    } finally {
      generatingRef.current = false;
      setIsGenerating(false);
      // A generation just spent a unit - re-read the allowance so the cost line
      // stays true (and so a spent allowance is caught before the next click).
      void refreshAIUsage();
    }
  }, [aiPrompt, maskSteering.below, gridWidth, gridHeight, fabricCount, premiumModel, isStudioTier, activePreset, effectiveGuide, loadedRegenSource, refreshAIUsage]);

  /** Does the canvas hold any stitch at all? Every confirm below asks only then. */
  const canvasHasStitches = React.useMemo(
    () => Object.keys(grid).some((k) => Boolean(grid[k])),
    [grid],
  );

  /**
   * Generate entry point. A generation REPLACES whatever is on the canvas, so
   * when stitches are already there the user is asked first — with the same
   * panel a preset click uses. Enter in the prompt goes through here too.
   */
  const requestGenerate = () => {
    if (isGenerating || generatingRef.current) return;
    if (canvasHasStitches) {
      setPendingGenerate(true);
      return;
    }
    void handleGenerate();
  };

  const confirmGenerate = () => {
    setPendingGenerate(false);
    void handleGenerate();
  };

  const handleExportPdf = useCallback(() => {
    const colorNames: Record<string, string> = {};
    for (const c of COLORS) colorNames[c.hex] = c.name;
    exportPatternToPdf({
      patternName: 'StitchWise Pattern',
      grid,
      gridWidth,
      gridHeight,
      fabricCount,
      colorNames,
      cellFractions,
    });
  }, [grid, gridWidth, gridHeight, fabricCount, cellFractions]);

  // Canvas resize logic
  const hasStitchesOutside = (newW: number, newH: number): boolean => {
    for (const key of Object.keys(grid)) {
      if (!grid[key]) continue;
      const [r, c] = key.split(',').map(Number);
      if (r >= newH || c >= newW) return true;
    }
    return false;
  };

  // A preset click starts a FRESH canvas at the preset's physical stitch dims:
  // blank grid, no reframing of whatever was on canvas, auto-fit zoom. This is
  // the only place a preset is applied to the canvas.
  const startFreshPresetCanvas = (preset: CanvasPreset, stitchW: number, stitchH: number) => {
    // b137: picking a product template starts a NEW design (owner 10-29: a
    // source-less 54x54 charm was still loaded when she picked the stocking
    // preset, so Generate sent the charm's id and 400'd). Identity cleared.
    clearLoadedRegenSource();
    setCreateOwnMode(false); // picking a mask means the AI flow again
    setActivePreset({ inchW: preset.inchW, inchH: preset.inchH, stitchFloor: preset.stitchFloor });
    setAdoptedGuideDims(null); // b136: a fresh preset canvas has no DD-adopted dims
    setPendingPreset(null);
    clearHistory(); // a fresh preset canvas is a new baseline
    // Selecting a product template starts a fresh canvas at that product's
    // size — clear any prior content so a larger leftover canvas can never
    // persist (owner: ornament kept coming out 17x17).
    setGrid({});
    setGridStitchTypes({});
    setCellFractions({});
    setGridWidth(stitchW);
    setGridHeight(stitchH);
    // Auto-fit zoom so the whole canvas (e.g. the stocking toe) is visible in
    // the panel after a preset click.
    const el = canvasRef.current;
    if (el) {
      setZoom(fitZoomFor(
        stitchW,
        stitchH,
        Math.max(120, el.clientWidth - 48),
        Math.max(120, el.clientHeight - 48),
      ));
    }
  };

  const applyResize = (newW: number, newH: number) => {
    // b137: a resized canvas is re-derived — the next Generate is a NEW design,
    // not a re-convert of whatever saved pattern happened to be loaded.
    clearLoadedRegenSource();
    clearHistory(); // a canvas resize changes dimensions — treat as a new baseline
    setAdoptedGuideDims(null); // b136: the canvas was re-derived, adopted dims are stale
    // Clip any stitches outside the new bounds
    const newGrid: Record<string, string> = {};
    const newStitchTypes: Record<string, string> = {};
    for (const key of Object.keys(grid)) {
      if (!grid[key]) continue;
      const [r, c] = key.split(',').map(Number);
      if (r < newH && c < newW) {
        newGrid[key] = grid[key];
        if (gridStitchTypes[key]) newStitchTypes[key] = gridStitchTypes[key];
      }
    }
    setGrid(newGrid);
    setGridStitchTypes(newStitchTypes);
    setGridWidth(newW);
    setGridHeight(newH);
    setShowResizeWarning(false);
  };

  const requestResize = (newW: number, newH: number) => {
    setPendingGridWidth(newW);
    setPendingGridHeight(newH);
    if (hasStitchesOutside(newW, newH)) {
      setShowResizeWarning(true);
    } else {
      applyResize(newW, newH);
    }
  };

  // ONE-CLICK CREATE-YOUR-OWN (the steering route, owner doctrine 10-26/10-29):
  // drop the mask, put the AI bar away and leave the canvas — at the size the
  // user already chose — to be drawn by hand.
  const startCreateOwn = () => {
    setCreateOwnMode(true);
    setActivePreset(null);
    setAdoptedGuideDims(null);
    setPendingPreset(null);
  };

  // ONE-CLICK "make it big enough": the mask's floor, aspect preserved, so the
  // same mask can do its job. A preset canvas restarts at the new dims (like a
  // preset click) and the guide is drawn at those dims, not the preset inches.
  const useMaskFloorSize = () => {
    const { width, height } = maskSteering.target;
    const preset = activePreset
      ? CANVAS_PRESETS.find((p) => p.inchW === activePreset.inchW && p.inchH === activePreset.inchH)
      : undefined;
    if (preset) {
      startFreshPresetCanvas(preset, width, height);
    } else {
      requestResize(width, height);
    }
    setAdoptedGuideDims({ colW: width, rowH: height });
  };

  /**
   * "Use 54×54" entry point. Making room for the mask restarts the canvas, so a
   * drawn canvas is asked about first. (The target is never smaller than the
   * current canvas, so the resize confirm cannot fire on top of this one.)
   */
  const requestMaskFloorSize = () => {
    if (canvasHasStitches) {
      setPendingMaskFloor(true);
      return;
    }
    useMaskFloorSize();
  };

  const confirmMaskFloorSize = () => {
    setPendingMaskFloor(false);
    useMaskFloorSize();
  };


  // Memoized: rebuilding the 36k-cell grid array on EVERY Designer render was
  // a major contributor to sluggish tools on large canvases (owner report 08-17).
  const stitchData: StitchGridData = React.useMemo(
    () => buildManualGridData(grid, gridStitchTypes, gridWidth, gridHeight),
    [grid, gridStitchTypes, gridWidth, gridHeight],
  );

  // Persist a working draft (debounced) so a hard refresh can offer to restore
  // it. Draft v2 carries dims + AI provenance; empty canvases delete the draft
  // instead of storing {}. A fresh AI result (handleGenerate) writes the draft
  // immediately; this effect keeps it current during later edits.
  useEffect(() => {
    // A draft waiting to be restored is NEVER overwritten or deleted. On mount
    // the canvas is still blank, so the empty-canvas branch below used to
    // removeItem() the saved draft ~2 s after the Designer opened — the safety
    // net only worked if Keep was clicked first. Nothing is persisted until
    // the customer has acted on the banner (Keep or Clear + start blank).
    if (restoredDraft) return;
    const timeout = setTimeout(() => {
      if (!grid || Object.keys(grid).length === 0) {
        try {
          localStorage.removeItem(DESIGNER_DRAFT_KEY);
        } catch {
          // Nothing was stored, so there is nothing to lose and nothing to say.
        }
        lastSaved.current = grid;
        return;
      }
      const draft: DesignerDraft = {
        grid,
        stitchTypes: gridStitchTypes,
        gridWidth,
        gridHeight,
        savedAt: new Date().toISOString(),
        hasAiArtwork: !!aiArtworkUrl,
        aiPrompt: aiPrompt.trim(),
        cellFractions,
        aiArtworkUrl: aiArtworkUrl ?? undefined,
      };
      // A QuotaExceededError used to vanish here, losing the draft silently.
      // saveDesignerDraft never throws: it returns null when the draft landed
      // and the reason to show when it did not.
      setDraftError(persistDesignerDraft(draft));
      lastSaved.current = grid;
    }, 2000);
    return () => clearTimeout(timeout);
  }, [grid, gridStitchTypes, gridWidth, gridHeight, aiPrompt, aiArtworkUrl, cellFractions, restoredDraft]);

  // Mount: NEVER silently setGrid() from localStorage (owner 09-14). The draft
  // is surfaced behind a banner; the user decides Keep or Clear + start blank.
  useEffect(() => {
    const draft = parseDesignerDraft(localStorage.getItem(DESIGNER_DRAFT_KEY));
    if (draft) setRestoredDraft(draft);
  }, []);
  const handleKeepDraft = () => {
    if (!restoredDraft) return;
    // b137: a restored local draft is its own design, not the loaded pattern's.
    clearLoadedRegenSource();
    const d = restoredDraft;
    setRestoredDraft(null); // persist effect may re-write the draft below
    setGrid(d.grid);
    setGridStitchTypes(d.stitchTypes);
    if (d.gridWidth !== undefined && d.gridWidth >= 6) setGridWidth(d.gridWidth);
    if (d.gridHeight !== undefined && d.gridHeight >= 6) setGridHeight(d.gridHeight);
    if (d.aiPrompt) setAiPrompt(d.aiPrompt);
    // Provenance: partial cells and the AI source artwork come back with the
    // grid, so a restored draft saves as the design it actually was.
    setCellFractions(d.cellFractions ?? {});
    setAiArtworkUrl(d.aiArtworkUrl ?? null);
    clearHistory(); // a restored draft starts a fresh undo baseline
  };

  const handleClearDraft = () => {
    // b137: "start blank" — the canvas no longer belongs to a saved pattern.
    clearLoadedRegenSource();
    setRestoredDraft(null);
    localStorage.removeItem(DESIGNER_DRAFT_KEY);
    setGrid({});
    setGridStitchTypes({});
    setCellFractions({});
    clearHistory();
  };

  // Escape key to exit fullscreen
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isFullscreen) {
        setIsFullscreen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isFullscreen]);
  // Custom color support: accept #RGB / #RRGGBB (with or without #) and normalize
  const handleHexInput = (v: string) => {
    const t = v.trim();
    if (/^#?[0-9a-fA-F]{6}$/.test(t)) setSelectedColor('#' + t.replace('#', '').toLowerCase());
    else if (/^#?[0-9a-fA-F]{3}$/.test(t)) {
      const h = t.replace('#', '');
      setSelectedColor('#' + h.split('').map(ch => ch + ch).join('').toLowerCase());
    }
  };
  // Pin the current custom color as a session swatch for quick re-selection
  const addCustomColor = () => {
    const hex = selectedColor.toLowerCase();
    if (COLORS.some(c => c.hex.toLowerCase() === hex) || customColors.includes(hex)) return;
    setCustomColors(prev => (prev.length >= 24 ? prev : [...prev, hex]));
  };

  return (
    <div className={`${isFullscreen ? 'fixed inset-0 z-50 bg-white' : isDesktop ? 'bg-gradient-to-b from-white via-blush-50/30 to-white min-h-screen py-16 px-6 lg:px-8 relative overflow-hidden' : 'bg-white flex-1 min-h-0 overflow-hidden relative'}`}>
      <div className="fixed inset-0 pointer-events-none z-0 opacity-[0.02]">
        <svg className="w-full h-full"><defs><pattern id="des-floral" x="0" y="0" width="160" height="160" patternUnits="userSpaceOnUse">
          <circle cx="30" cy="30" r="12" fill="#f472b6" /><circle cx="30" cy="30" r="6" fill="#f9a8d4" />
          <circle cx="80" cy="80" r="16" fill="#f472b6" /><circle cx="80" cy="80" r="8" fill="#f9a8d4" />
          <circle cx="130" cy="30" r="12" fill="#f472b6" /><circle cx="130" cy="130" r="10" fill="#f472b6" />
        </pattern></defs><rect width="100%" height="100%" fill="url(#des-floral)" /></svg>
      </div>
      {isDesktop ? (
      <div className="max-w-7xl mx-auto relative z-10">
        <div className="mb-6 flex justify-between items-center">
          <Link to="/dashboard" className="text-sm font-semibold text-slate-500 hover:text-blush-600 flex items-center gap-1.5 transition-colors">
            <ArrowLeft className="h-4 w-4" /> Back to Dashboard
          </Link>
        </div>
        <div className="text-center mb-12">
          <div className="inline-flex items-center gap-x-2 rounded-full bg-blush-50/80 backdrop-blur-sm px-4 py-1 text-sm font-semibold leading-6 text-blush-600 ring-1 ring-inset ring-blush-100 mb-4">
            <Scissors className="h-4 w-4 text-blush-500" /> Solo Designer Studio
          </div>
          <h1 className="text-3xl font-extrabold tracking-tight text-slate-800 sm:text-5xl">
            StitchWise <span className="text-transparent bg-clip-text bg-gradient-to-r from-blush-500 to-blush-400">Pattern Designer</span>
          </h1>
          <p className="mt-4 text-lg text-slate-600 max-w-3xl mx-auto">Design perfect patterns stitch by stitch.</p>
        </div>

        {/* Restored-draft banner: a saved draft is NEVER applied silently
            (owner 09-14 "stick figure in every mask" -- the old grid kept
            popping back into every product mask). The canvas starts blank and
            the user explicitly decides Keep vs Clear + start blank. */}
        {restoredDraft && (
          <div className="mb-6 w-full rounded-2xl border border-amber-200 bg-amber-50/80 p-4 shadow-sm" data-testid="restored-draft-banner">
            <div className="flex flex-col sm:flex-row sm:items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="flex-1">
                <p className="text-sm font-bold text-amber-900">Restored draft from your last session</p>
                <p className="text-xs text-amber-800 mt-0.5">
                  {Object.keys(restoredDraft.grid).filter(k => restoredDraft.grid[k]).length} stitches
                  {` · ${restoredDraft.gridWidth}×${restoredDraft.gridHeight} canvas`}
                  {restoredDraft.hasAiArtwork ? ' · from a previous generation' : ' · a saved draft, not a fresh result'}
                  . This draft is never re-shaped to fit a product mask.
                </p>
              </div>
              <div className="flex gap-2 shrink-0">
                <button
                  onClick={handleKeepDraft}
                  className="rounded-lg bg-blush-600 hover:bg-blush-700 text-white text-xs font-bold px-4 py-2 transition-all"
                  type="button"
                >
                  Keep
                </button>
                <button
                  onClick={handleClearDraft}
                  className="rounded-lg bg-white border border-amber-300 text-amber-800 text-xs font-bold px-4 py-2 hover:bg-amber-100 transition-all"
                  type="button"
                >
                  Clear + start blank
                </button>
              </div>
            </div>
          </div>
        )}


        {/* ==================== EXISTING GRID EDITOR ==================== */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* LEFT PANEL */}
          <div className="lg:col-span-4 space-y-6">

            <div className="bg-white/80 backdrop-blur-sm rounded-2xl p-6 shadow-lg shadow-blush-100/50 border border-blush-100 space-y-5">
              <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                <Palette className="h-5 w-5 text-blush-500" /> Designer Thread Box
              </h2>
              <ThreadBoxPanel
                colors={COLORS}
                customColors={customColors}
                selectedColor={selectedColor}
                onSelectColor={setSelectedColor}
                onHexInput={handleHexInput}
                onAddCustomColor={addCustomColor}
              />
              <StitchStylePicker
                styles={STITCH_STYLES}
                selectedStitch={selectedStitch}
                onSelectStitch={setSelectedStitch}
              />
            </div>

            {/* === CANVAS SIZE CONTROLS === */}
            <div className="bg-white/80 backdrop-blur-sm rounded-2xl p-5 shadow-lg shadow-blush-100/50 border border-blush-100 space-y-4">
              <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                <Ruler className="h-5 w-5 text-blush-500" /> Canvas Size
              </h2>

              {/* Resize warning */}
              {showResizeWarning && (
                <div className="p-3 bg-amber-50 rounded-xl border border-amber-200 space-y-2">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <p className="text-[11px] font-bold text-amber-800">Stitches will be lost</p>
                      <p className="text-[10px] text-amber-700">
                        Resizing to {pendingGridWidth}×{pendingGridHeight} will remove stitches outside the new bounds.
                      </p>
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => applyResize(pendingGridWidth, pendingGridHeight)}
                      className="flex-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-[10px] font-bold py-1.5 transition-all"
                    >
                      Resize & Clip
                    </button>
                    <button
                      onClick={() => setShowResizeWarning(false)}
                      className="flex-1 rounded-lg bg-white border border-amber-200 text-amber-700 text-[10px] font-bold py-1.5 hover:bg-amber-50 transition-all"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {/* Preset sizes */}
              <div>
                <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">Preset Sizes</label>
                <div className="grid grid-cols-2 gap-1.5">
                  {CANVAS_PRESETS.map((preset) => {
                    const { w: stitchW, h: stitchH } = presetStitches(preset, fabricCount);
                    const isActive = activePreset?.inchW === preset.inchW && activePreset?.inchH === preset.inchH;
                    return (
                      <button
                        key={preset.name}
                        onClick={() => {
                          // A preset click means "start a fresh canvas at this
                          // product size". NEVER silently reframe the current
                          // grid into the new shape (owner 09-14: a stale draft
                          // was popping into every mask) and never wipe a real
                          // design without asking. With stitches on canvas we
                          // ask first; on an empty canvas we just start fresh.
                          const hasStitches = Object.keys(grid).some(k => grid[k]);
                          if (hasStitches) {
                            setPendingPreset({ preset, stitchW, stitchH });
                            return;
                          }
                          startFreshPresetCanvas(preset, stitchW, stitchH);
                        }}
                        className={`px-2.5 py-2 rounded-lg text-left border transition-all ${
                          isActive
                            ? 'bg-blush-500 text-white border-blush-500 shadow-sm'
                            : 'bg-white text-slate-700 border-blush-100 hover:bg-blush-50'
                        }`}
                      >
                        <div className="text-[10px] font-bold leading-tight">{preset.name}</div>
                        <div className={`text-[9px] ${isActive ? 'text-white/70' : 'text-slate-400'}`}>
                          {stitchW}×{stitchH} st · {fmtInches(stitchW, fabricCount)}″×{fmtInches(stitchH, fabricCount)}″ on {fabricCount}ct
                        </div>
                      </button>
                    );
                  })}
                </div>
                {pendingPreset && (
                  <div className="mt-2 p-3 bg-amber-50 rounded-xl border border-amber-200 space-y-2">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                      <div>
                        <p className="text-[11px] font-bold text-amber-800">
                          Start a fresh {pendingPreset.preset.name} canvas?
                        </p>
                        <p className="text-[10px] text-amber-700">
                          Your current stitches will be cleared — a product preset always starts blank
                          ({pendingPreset.stitchW}×{pendingPreset.stitchH} st).
                        </p>
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <button
                        onClick={() => startFreshPresetCanvas(pendingPreset.preset, pendingPreset.stitchW, pendingPreset.stitchH)}
                        className="flex-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-[10px] font-bold py-1.5 transition-all"
                        type="button"
                      >
                        Start fresh
                      </button>
                      <button
                        onClick={() => setPendingPreset(null)}
                        className="flex-1 rounded-lg bg-white border border-amber-200 text-amber-700 text-[10px] font-bold py-1.5 hover:bg-amber-50 transition-all"
                        type="button"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Manual size inputs */}
              <div>
                <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">Custom Size</label>
                <div className="flex items-center gap-2">
                  <div className="flex items-center gap-1">
                    <span className="text-[10px] text-slate-500">W:</span>
                    <input
                      type="number"
                      value={gridWidth}
                      onChange={(e) => {
                        const v = Math.max(6, Math.min(200, Number(e.target.value) || 6));
                        setActivePreset(null);
                        requestResize(v, gridHeight);
                      }}
                      className="w-14 rounded-lg border-blush-100 text-[11px] font-bold text-slate-700 px-2 py-1.5 border text-center focus:border-blush-500 focus:ring-blush-500"
                      min={6} max={200}
                    />
                  </div>
                  <span className="text-slate-300 font-bold">×</span>
                  <div className="flex items-center gap-1">
                    <span className="text-[10px] text-slate-500">H:</span>
                    <input
                      type="number"
                      value={gridHeight}
                      onChange={(e) => {
                        const v = Math.max(6, Math.min(200, Number(e.target.value) || 6));
                        setActivePreset(null);
                        requestResize(gridWidth, v);
                      }}
                      className="w-14 rounded-lg border-blush-100 text-[11px] font-bold text-slate-700 px-2 py-1.5 border text-center focus:border-blush-500 focus:ring-blush-500"
                      min={6} max={200}
                    />
                  </div>
                </div>
                <p className="text-[10px] text-slate-400 mt-1.5">
                  Physical size on {fabricCount}ct: {stitchesToInches(gridWidth, fabricCount).toFixed(1)}″ × {stitchesToInches(gridHeight, fabricCount).toFixed(1)}″
                  {gridWidth !== gridHeight && <span className="text-amber-500 ml-1">(non-square)</span>}
                </p>
              </div>
            </div>

            {stitchData && stitchData.dmcPalette.length > 0 && (
              <div className="bg-white/80 backdrop-blur-sm rounded-2xl p-5 shadow-lg shadow-blush-100/50 border border-blush-100">
                <DmcLegend palette={stitchData.dmcPalette} />
                <div className="mt-3 pt-3 border-t border-blush-100 text-[10px] text-slate-500 space-y-0.5">
                  <p>Total stitches: <span className="font-bold text-blush-600">{stitchData.totalStitches}</span></p>
                  <p>Grid: <span className="font-bold text-slate-700">{stitchData.width}×{stitchData.height}</span></p>
                </div>
              </div>
            )}


            {/* === SHAPE BROWSER === */}
            <ShapePicker
              selectedShape={selectedShape}
              selectedColor={selectedColor}
              onSelectShape={(shape) => {
                setSelectedShape(shape);
                setActiveTool('paint');
              }}
            />

            {/* === MATERIAL ESTIMATOR === */}
            <div className="bg-white/80 backdrop-blur-sm rounded-2xl p-5 shadow-lg shadow-blush-100/50 border border-blush-100 space-y-4">
              <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                <Ruler className="h-5 w-5 text-blush-500" /> Material Estimator
              </h2>

              <div>
                <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">Fabric Count (stitches/inch)</label>
                <select
                  value={fabricCount}
                  onChange={(e) => {
                    const newCount = Number(e.target.value);
                    setFabricCount(newCount);
                    // If a preset is active, recalculate grid from physical dimensions
                    if (activePreset) {
                      const { w: newW, h: newH } = presetStitches(activePreset, newCount);
                      requestResize(newW, newH);
                      // Keep the whole design (e.g. the stocking toe) visible at the new count
                      const el = canvasRef.current;
                      if (el) {
                        setZoom(fitZoomFor(
                          newW,
                          newH,
                          Math.max(120, el.clientWidth - 48),
                          Math.max(120, el.clientHeight - 48),
                        ));
                      }
                    }
                  }}
                  className="w-full rounded-xl border-blush-100 text-sm text-slate-700 font-semibold px-3 py-2 bg-white shadow-sm focus:border-blush-500 focus:ring-blush-500"
                >
                  {FABRIC_COUNTS.map((count) => (
                    <option key={count} value={count}>{count} count — {count === 11 ? 'Coarse' : count === 13 ? 'Mesh' : count === 14 ? 'Standard' : count === 18 ? 'Fine' : count >= 28 ? 'Extra Fine' : 'Medium'}</option>
                  ))}
                </select>
              </div>

              <div className="bg-blush-50/50 rounded-xl p-4 border border-blush-100 space-y-2">
                <p className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                  <Square className="h-3.5 w-3.5 text-blush-500" /> Design Size
                </p>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="bg-white rounded-lg p-2 border border-blush-100">
                    <span className="text-slate-400">Width</span>
                    <p className="font-bold text-slate-800">{fabricEstimates.designWidthInches}″ / {fabricEstimates.designWidthCm} cm</p>
                  </div>
                  <div className="bg-white rounded-lg p-2 border border-blush-100">
                    <span className="text-slate-400">Height</span>
                    <p className="font-bold text-slate-800">{fabricEstimates.designHeightInches}″ / {fabricEstimates.designHeightCm} cm</p>
                  </div>
                </div>
                <p className="text-[10px] text-slate-500 italic mt-1">
                  Fabric needed (with 2″ margins): {fabricEstimates.fabricWidthInches}″ × {fabricEstimates.fabricHeightInches}″
                </p>
              </div>

              <div>
                <p className="text-xs font-bold text-slate-700 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                  <svg className="h-3.5 w-3.5 text-blush-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10 10-4.5 10-10S17.5 2 12 2z"/><path d="M12 6v6l4 2"/></svg>
                  Thread Estimate
                </p>
                <div className="space-y-1.5 max-h-36 overflow-y-auto">
                  {colorThreadEstimates.length === 0 ? (
                    <p className="text-[10px] text-slate-400 italic">Add stitches to see thread estimates</p>
                  ) : (
                    colorThreadEstimates.map((c) => (
                      <div key={c.hex} className="flex items-center gap-2 p-1.5 bg-white rounded-lg border border-blush-100">
                        <span className="h-4 w-4 rounded-full border border-slate-200 shrink-0" style={{ backgroundColor: c.hex }} />
                        <span className="flex-1 text-[10px] font-semibold text-slate-700 truncate">{c.colorName}</span>
                        <span className="text-[10px] text-slate-500">{c.stitchCount} st</span>
                        <span className="text-[10px] font-bold text-blush-700">{c.meters}m</span>
                      </div>
                    ))
                  )}
                </div>
                <div className="mt-2 pt-2 border-t border-blush-100 flex justify-between text-[10px] text-slate-600">
                  <span>Total thread</span>
                  <span className="font-bold text-blush-700">{colorThreadEstimates.reduce((s, c) => s + c.meters, 0).toFixed(2)}m</span>
                </div>
                <div className="flex justify-between text-[10px] text-slate-600">
                  <span>DMC skeins needed (8.7m/skein)</span>
                  <span className="font-bold text-blush-700">~{fabricEstimates.totalSkeins} skein{fabricEstimates.totalSkeins > 1 ? 's' : ''}</span>
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT PANEL */}
          <div className="lg:col-span-8 space-y-6">
            <div className="bg-white/80 backdrop-blur-sm rounded-2xl p-6 shadow-lg shadow-blush-100/50 border border-blush-100 flex flex-col items-center">
              <div className="w-full flex flex-col sm:flex-row justify-between items-center mb-6 gap-4 border-b border-blush-100 pb-4">
                <div>
                  <h3 className="text-base font-bold text-slate-800 flex items-center gap-2">
                    <Layers className="h-5 w-5 text-blush-500" /> Embroidery Canvas
                  </h3>
                  <p className="text-xs text-slate-500">Upload an image or click cells to paint your pattern.</p>
                </div>
                <div className="flex items-center gap-2">
                  <div className="flex items-center gap-1 bg-blush-50 p-1 rounded-xl border border-blush-100">
                    <button onClick={() => setZoom(z => Math.max(z - 0.2, 0.2))} className="p-1.5 rounded-lg hover:bg-white text-slate-500"><ZoomOut className="h-4 w-4" /></button>
                    <span className="text-[10px] font-bold text-slate-600 w-8 text-center">{Math.round(zoom * 100)}%</span>
                    <button onClick={() => setZoom(z => Math.min(z + 0.2, 3))} className="p-1.5 rounded-lg hover:bg-white text-slate-500"><ZoomIn className="h-4 w-4" /></button>
                  </div>
                  <button onClick={() => requestClearGrid('reset')} className="p-2 rounded-lg hover:bg-blush-50 text-slate-600 text-xs font-semibold flex items-center gap-1.5 border border-blush-100">
                    <RotateCcw className="h-3.5 w-3.5" /> Reset
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handleImageUpload}
                    className="hidden"
                    id="image-upload"
                  />
                  <select
                    value={numColors}
                    onChange={(e) => setNumColors(Number(e.target.value))}
                    className="rounded-lg border border-blush-100 text-[10px] font-bold text-slate-600 px-1.5 py-2 bg-white"
                    title="Number of colors"
                  >
                    <option value={5}>5 colors</option>
                    <option value={10}>10 colors</option>
                    <option value={15}>15 colors</option>
                    <option value={20}>20 colors</option>
                    <option value={30}>30 colors</option>
                  </select>
                  <label
                    htmlFor="image-upload"
                    className={`p-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-all ${
                      isProcessingImage
                        ? 'bg-blush-100 text-blush-400 cursor-wait'
                        : 'bg-blush-500 hover:bg-blush-600 text-white'
                    }`}
                  >
                    {isProcessingImage ? (
                      <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" />
                    ) : (
                      <Upload className="h-3.5 w-3.5" />
                    )}
                    {isProcessingImage ? 'Processing...' : 'Upload Image'}
                  </label>
                  <div className="flex items-center gap-1.5 relative">
                    <input
                      type="text"
                      value={patternName}
                      onChange={(e) => setPatternName(e.target.value)}
                      placeholder="Pattern name..."
                      className="w-24 rounded-lg border border-blush-100 text-[10px] font-bold text-slate-600 px-1.5 py-2 bg-white focus:border-blush-400 focus:ring-1 focus:ring-blush-400"
                      onKeyDown={(e) => { if (e.key === 'Enter') handleSavePattern(); }}
                      title="Name this pattern, then Save"
                    />
                    <button
                      onClick={handleSavePattern}
                      disabled={isSavingPattern}
                      className="p-2 rounded-lg bg-blush-500 hover:bg-blush-600 text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                      title="Save pattern to your library"
                    >
                      {isSavingPattern ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                      Save
                    </button>
                    <div className="relative">
                      <button
                        onClick={handleLoadPatterns}
                        className="p-2 rounded-lg border border-blush-100 hover:bg-blush-50 text-slate-600 text-xs font-semibold flex items-center gap-1.5"
                        title="Load a saved pattern"
                      >
                        <FolderOpen className="h-3.5 w-3.5" /> Load <ChevronDown className="h-3 w-3" />
                      </button>
                      {showPatternLoad && (
                        <div className="absolute right-0 top-full mt-1 w-60 bg-white rounded-lg shadow-lg border border-blush-100 z-50 max-h-60 overflow-y-auto">
                          {isLoadingPatterns ? (
                            <p className="p-3 text-[11px] text-slate-400 text-center flex items-center justify-center gap-1.5">
                              <Loader2 className="h-3 w-3 animate-spin" /> Loading…
                            </p>
                          ) : patternsLoadError ? (
                            <div className="p-3 text-center space-y-1">
                              <p className="text-[11px] font-bold text-red-600">Couldn't load your patterns</p>
                              <p className="text-[10px] text-red-500">{patternsLoadError}</p>
                              <button
                                onClick={() => { void loadPatternList(); }}
                                className="text-[10px] font-bold text-blush-600 hover:underline"
                                title="Try loading your patterns again"
                              >
                                Retry
                              </button>
                            </div>
                          ) : savedPatterns.length === 0 ? (
                            <p className="p-3 text-[11px] text-slate-400 text-center">No saved patterns yet</p>
                          ) : (
                            savedPatterns.map(p => (
                              <div
                                key={p.id}
                                onClick={() => handleLoadPattern(p.id)}
                                className="flex items-center justify-between p-2 hover:bg-blush-50 cursor-pointer border-b border-blush-50 last:border-0"
                              >
                                <span className="text-xs text-slate-700 truncate flex-1">
                                  {p.name}
                                  {loadingPatternId === p.id ? (
                                    <Loader2 className="inline h-3 w-3 ml-2 animate-spin text-blush-500" />
                                  ) : (
                                    <span className="text-[10px] text-slate-400 ml-2">{new Date(p.updatedAt).toLocaleDateString()}</span>
                                  )}
                                </span>
                                <button
                                  onClick={(e) => handleDeletePattern(p.id, e)}
                                  className="text-slate-300 hover:text-red-500 p-1"
                                  title="Delete pattern"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                  <button onClick={handleExportPdf} className="p-2 rounded-lg bg-blush-500 hover:bg-blush-600 text-white text-xs font-semibold flex items-center gap-1.5">
                    <Download className="h-3.5 w-3.5" /> Export PDF
                  </button>
                  {referenceImage && (
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => setShowReference(!showReference)}
                        className={`p-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all ${
                          showReference
                            ? 'bg-pink-100 text-pink-700 border border-pink-200 hover:bg-pink-200'
                            : 'bg-slate-100 text-slate-400 border border-slate-200 hover:bg-slate-200'
                        }`}
                        title={showReference ? 'Hide reference image' : 'Show reference image'}
                      >
                        <Eye className={`h-3.5 w-3.5 ${showReference ? '' : 'opacity-50'}`} />
                        Ref
                      </button>
                      <input
                        type="range"
                        min="5"
                        max="50"
                        value={Math.round(referenceOpacity * 100)}
                        onChange={(e) => setReferenceOpacity(Number(e.target.value) / 100)}
                        className="w-14 h-1.5 accent-pink-500 cursor-pointer"
                        title={`Reference opacity: ${Math.round(referenceOpacity * 100)}%`}
                      />
                    </div>
                  )}
                </div>
              </div>

              {pendingClear === 'reset' && (
                <div className="w-full mb-4">
                  <ConfirmPanel
                    testId="confirm-clear"
                    title="Reset this canvas?"
                    message="Every stitch on the canvas will be deleted. Undo cannot bring them back."
                    confirmLabel="Reset canvas"
                    cancelLabel="Keep it"
                    onConfirm={confirmClearGrid}
                    onCancel={() => setPendingClear(null)}
                  />
                </div>
              )}

              {pendingUpload && (
                <div className="w-full mb-4">
                  <ConfirmPanel
                    testId="confirm-upload"
                    title="Replace what's on the canvas?"
                    message="Tracing an image replaces the stitches you have drawn with the image's colours."
                    confirmLabel="Upload and replace"
                    onConfirm={confirmImageUpload}
                    onCancel={cancelImageUpload}
                  />
                </div>
              )}

              {patternError && (
                <div
                  role="alert"
                  className="w-full mb-4 text-[11px] px-2 py-1.5 rounded bg-red-50 text-red-700 border border-red-200 flex items-start gap-2"
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span className="flex-1">{patternError}</span>
                  <button
                    onClick={() => setPatternError(null)}
                    className="text-[10px] font-bold text-red-500 hover:text-red-700 shrink-0"
                    title="Dismiss this message"
                  >
                    Dismiss
                  </button>
                </div>
              )}
              {draftError && (
                <div
                  role="alert"
                  data-testid="draft-save-error"
                  className="w-full mb-4 text-[11px] px-2 py-1.5 rounded bg-amber-50 text-amber-800 border border-amber-200 flex items-start gap-2"
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span className="flex-1">{draftError}</span>
                  <button
                    onClick={() => setDraftError(null)}
                    className="text-[10px] font-bold text-amber-700 hover:text-amber-900 shrink-0"
                    title="Dismiss this message"
                  >
                    Dismiss
                  </button>
                </div>
              )}
              {imageError && (
                <div
                  role="alert"
                  data-testid="image-import-error"
                  className="w-full mb-4 text-[11px] px-2 py-1.5 rounded bg-red-50 text-red-700 border border-red-200 flex items-start gap-2"
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span className="flex-1">{imageError}</span>
                  <button
                    onClick={() => setImageError(null)}
                    className="text-[10px] font-bold text-red-500 hover:text-red-700 shrink-0"
                    title="Dismiss this message"
                  >
                    Dismiss
                  </button>
                </div>
              )}
              {patternSaveMsg && (
                <p className="w-full mb-4 text-[11px] px-2 py-1 rounded bg-green-50 text-green-700">
                  {patternSaveMsg}
                </p>
              )}
              {pendingSaveConfirm && (
                <div className="w-full mb-4 p-3 bg-amber-50 rounded-xl border border-amber-200 space-y-2">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                    <p className="text-[11px] font-bold text-amber-800">
                      This pattern has no source image — it's your current canvas as-is. Save anyway?
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={confirmSaveWithoutSource}
                      className="flex-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-[10px] font-bold py-1.5 transition-all"
                      type="button"
                    >
                      Save anyway
                    </button>
                    <button
                      onClick={() => setPendingSaveConfirm(false)}
                      className="flex-1 rounded-lg bg-white border border-amber-200 text-amber-700 text-[10px] font-bold py-1.5 hover:bg-amber-50 transition-all"
                      type="button"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {/* AI Prompt Bar */}
              <div className="w-full mb-4 p-3 bg-gradient-to-r from-purple-50 to-blush-50 rounded-xl border border-purple-200">
                {createOwnMode ? (
                  <div data-testid="create-own-banner" className="flex items-start gap-2">
                    <Paintbrush className="h-4 w-4 text-blush-500 shrink-0 mt-0.5" />
                    <div>
                      <p className="text-[11px] font-bold text-slate-700">Create-Your-Own</p>
                      <p className="text-[10px] text-slate-600">
                        No prompt and no mask — this canvas is yours. Pick a colour and a tool and draw it
                        stitch by stitch, at the size you want.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setCreateOwnMode(false)}
                      className="ml-auto shrink-0 rounded-lg bg-white border border-purple-200 text-[10px] font-bold text-slate-600 px-2 py-1 hover:bg-purple-50 transition-all"
                    >
                      Generate again
                    </button>
                  </div>
                ) : (
                <>
                {basicOptions.length > 0 && activeMask && (
                  <div className="mb-2" data-testid="basic-options-gallery">
                    <p className="text-[10px] font-bold text-slate-600 mb-1.5">
                      {basicOptionsHeading(activeMask)}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {basicOptions.map((option) => (
                        <button
                          key={option.id}
                          type="button"
                          data-testid={`basic-option-${option.id}`}
                          onClick={() => applyBasicOption(option, setAiPrompt)}
                          disabled={isGenerating}
                          title={option.prompt}
                          className="rounded-full bg-white border border-purple-200 text-[10px] font-bold text-slate-700 px-2.5 py-1 hover:bg-purple-50 hover:border-purple-300 transition-all disabled:opacity-50"
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                    <p className="mt-1 text-[10px] text-slate-500">{BASIC_OPTIONS_COST_NOTE}</p>
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-purple-500 shrink-0" />
                  <input
                    type="text"
                    value={aiPrompt}
                    onChange={(e) => setAiPrompt(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') requestGenerate(); }}
                    placeholder="Describe your pattern in detail — subject, colors, details (e.g. 'a teddy bear with a brown sweater')..."
                    className="flex-1 rounded-lg border-purple-200 text-xs text-slate-700 px-3 py-2 border bg-white focus:border-blush-500 focus:ring-blush-500"
                    disabled={isGenerating}
                  />
                  <button
                    onClick={requestGenerate}
                    disabled={!aiPrompt.trim() || isGenerating || generationNotice.blocked || maskSteering.below}
                    title={
                      generationNotice.blocked
                        ? generationNotice.text
                        : maskSteering.below
                          ? maskSteering.title
                          : undefined
                    }
                    className="px-4 py-2 rounded-lg bg-gradient-to-r from-blush-600 to-blush-500 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50 transition-all shrink-0 hover:from-blush-700 hover:to-blush-600"
                  >
                    {isGenerating ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    {isGenerating ? (pollingStatus || 'Generating…') : 'Generate'}
                  </button>
                </div>

                <p
                  data-testid="ai-generation-cost"
                  className={`mt-2 text-[10px] flex items-center gap-1 ${
                    generationNotice.state === 'exhausted' ? 'text-amber-600 font-semibold' : 'text-slate-500'
                  }`}
                >
                  {generationNotice.text}
                </p>

                {pendingGenerate && (
                  <div className="mt-2">
                    <ConfirmPanel
                      testId="confirm-generate"
                      title="Replace what's on the canvas?"
                      message="Generating a new pattern clears the stitches you have drawn. It still uses one allowance unit."
                      confirmLabel="Generate anyway"
                      onConfirm={confirmGenerate}
                      onCancel={() => setPendingGenerate(false)}
                    />
                  </div>
                )}

                {maskSteering.below && (
                  <div
                    data-testid="mask-min-grid-steering"
                    className="mt-2 p-3 bg-amber-50 rounded-xl border border-amber-200 space-y-2"
                  >
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                      <div>
                        <p className="text-[11px] font-bold text-amber-800">{maskSteering.title}</p>
                        <p className="text-[10px] text-amber-700">{maskSteering.message}</p>
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={startCreateOwn}
                        className="flex-1 rounded-lg bg-white border border-amber-300 text-amber-800 text-[10px] font-bold py-1.5 hover:bg-amber-100 transition-all"
                      >
                        {maskSteering.createOwnLabel}
                      </button>
                      <button
                        type="button"
                        onClick={requestMaskFloorSize}
                        className="flex-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-[10px] font-bold py-1.5 transition-all"
                      >
                        {maskSteering.resizeLabel}
                      </button>
                    </div>
                  </div>
                )}

                {pendingMaskFloor && (
                  <div className="mt-2">
                    <ConfirmPanel
                      testId="confirm-mask-floor"
                      title="Make room for the mask?"
                      message={`This restarts the canvas at ${maskSteering.target.width}×${maskSteering.target.height}, so the stitches you have drawn will be cleared.`}
                      confirmLabel={maskSteering.resizeLabel}
                      onConfirm={confirmMaskFloorSize}
                      onCancel={() => setPendingMaskFloor(false)}
                    />
                  </div>
                )}

                <p className="mt-2 text-[10px] text-slate-500">
                  💡 Tip: descriptive prompts give the best patterns — name the subject and add a few details (colors, texture, pose). Short prompts work too, but specifics come out richer.
                </p>

                {isStudioTier && (
                  <div className="mt-2 flex items-center gap-2">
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

                {aiError && (
                  <p className="mt-2 text-[10px] text-red-500 flex items-center gap-1">
                    <AlertTriangle className="h-3 w-3" /> {aiError}
                  </p>
                )}
                {isGenerating && pollingStatus && !aiError && (
                  <p className="mt-2 text-[10px] text-blush-600 flex items-center gap-1">
                    <Loader2 className="h-3 w-3 animate-spin" /> {pollingStatus}
                  </p>
                )}
                {aiStats && (
                  <div className="mt-2 flex items-center gap-3 text-[10px] text-slate-600">
                    <span className="font-bold text-slate-700">{aiStats.stitches} stitches</span>
                    <span className="text-slate-400">•</span>
                    <span>{aiStats.colors} DMC colors</span>
                    <span className="text-slate-400">•</span>
                    <span>{aiStats.crossStitch} cross</span>
                    <span className="text-slate-400">•</span>
                    <span>{aiStats.backstitch} backstitch</span>
                  </div>
                )}
                {aiArtworkUrl && (
                  <div className="mt-3 rounded-xl border border-purple-200 bg-white p-3">
                    <p className="text-[10px] font-bold text-slate-700 mb-2 flex items-center gap-1">
                      <Sparkles className="h-3 w-3 text-blush-500" /> 1 · Your artwork
                      <span className="font-normal text-slate-400">— this is what was generated; the stitch grid on your canvas (step 2) is converted from it</span>
                    </p>
                    <img src={aiArtworkUrl} alt="Generated artwork" className="w-full rounded-lg border border-slate-100" />
                  </div>
                )}
                </>
                )}
              </div>

              {/* Toolbar */}
              <div className="w-full flex items-center justify-between mb-4 pb-3 border-b border-blush-100">
                <ToolButtons tools={TOOLS} activeTool={activeTool} onSelectTool={handleSelectTool} />
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleUndo}
                    disabled={undoStack.length === 0}
                    className="px-3 py-1.5 rounded-lg text-[10px] font-bold transition-all bg-white text-slate-600 border border-blush-100 hover:bg-blush-50 disabled:opacity-40 disabled:pointer-events-none flex items-center gap-1"
                    title="Undo last edit (Ctrl+Z)"
                  >
                    <Undo2 className="h-3 w-3" /> Undo
                  </button>
                  <button
                    onClick={handleRedo}
                    disabled={redoStack.length === 0}
                    className="px-3 py-1.5 rounded-lg text-[10px] font-bold transition-all bg-white text-slate-600 border border-blush-100 hover:bg-blush-50 disabled:opacity-40 disabled:pointer-events-none flex items-center gap-1"
                    title="Redo edit (Ctrl+Shift+Z / Ctrl+Y)"
                  >
                    <Redo2 className="h-3 w-3" /> Redo
                  </button>
                  <button
                    onClick={() => requestClearGrid('clear')}
                    className="px-3 py-1.5 rounded-lg text-[10px] font-bold transition-all bg-red-50 text-red-600 border border-red-200 hover:bg-red-100 hover:text-red-700 flex items-center gap-1"
                    title="Clear entire grid and start over"
                  >
                    <Trash2 className="h-3 w-3" /> Clear Grid
                  </button>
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
                  {activeTool === 'clone' && cloneSource && (
                    <span className="text-[10px] font-bold text-blush-600 bg-blush-50 px-2 py-1 rounded-lg">
                      Source: ({cloneSource.row},{cloneSource.col}) — click to paste
                    </span>
                  )}
                  {activeTool === 'eyedropper' && (
                    <span className="text-[10px] text-slate-500 italic">Click a cell to pick its color</span>
                  )}
                  {activeTool === 'paint' && (
                    <span className="text-[10px] text-slate-500 italic">Click & drag to paint</span>
                  )}
                  {activeTool === 'erase' && (
                    <span className="text-[10px] text-slate-500 italic">Click or drag to erase</span>
                  )}
                  {activeTool === 'half' && (
                    <span className="text-[10px] text-slate-500 italic">Click to cycle: empty → ½ → full</span>
                  )}
                  {activeTool === 'alphabet' && (
                    <div className="flex items-center gap-3">
                      <input type="text" value={alphabetText}
                        onChange={(e) => setAlphabetText(e.target.value.toUpperCase())}
                        placeholder="TYPE TEXT"
                        className="w-28 rounded-lg border-blush-100 text-[10px] font-mono font-bold text-slate-800 uppercase px-2 py-1 border focus:border-blush-500 focus:ring-blush-500"
                        maxLength={12}
                      />
                      <select value={selectedFontId}
                        onChange={(e) => setSelectedFontId(e.target.value)}
                        className="rounded-lg border-blush-100 text-[10px] font-bold text-slate-600 px-2 py-1 border bg-white"
                      >
                        {FONTS.map((f) => (<option key={f.id} value={f.id}>{f.name}</option>))}
                      </select>
                      <div className="flex items-center gap-1">
                        <span className="text-[10px] text-slate-400">R:</span>
                        <input type="number" value={placeRow}
                          onChange={(e) => setPlaceRow(Math.max(0, Math.min(gridHeight - 1, Number(e.target.value))))}
                          className="w-10 rounded-lg border-blush-100 text-[10px] text-slate-700 px-1 py-1 border text-center" min={0} max={gridHeight - 1} />
                        <span className="text-[10px] text-slate-400">C:</span>
                        <input type="number" value={placeCol}
                          onChange={(e) => setPlaceCol(Math.max(0, Math.min(gridWidth - 1, Number(e.target.value))))}
                          className="w-10 rounded-lg border-blush-100 text-[10px] text-slate-700 px-1 py-1 border text-center" min={0} max={gridWidth - 1} />
                      </div>
                      <button onClick={handlePlaceText} disabled={!alphabetText.trim()}
                        className="rounded-lg bg-blush-500 hover:bg-blush-600 text-white text-[10px] font-bold px-3 py-1.5 disabled:opacity-50 transition-all">
                        <Type className="h-3 w-3 inline mr-1" /> Place
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {pendingClear === 'clear' && (
                <div className="w-full mb-4">
                  <ConfirmPanel
                    testId="confirm-clear"
                    title="Clear the whole grid?"
                    message="Every stitch on the canvas will be deleted. Undo cannot bring them back."
                    confirmLabel="Clear grid"
                    cancelLabel="Keep it"
                    onConfirm={confirmClearGrid}
                    onCancel={() => setPendingClear(null)}
                  />
                </div>
              )}

              <div
                ref={canvasRef}
                className="w-full p-6 bg-amber-50/20 rounded-2xl border-4 border-dashed border-blush-100 shadow-inner min-h-[360px] flex items-center justify-center overflow-auto"
                onMouseDownCapture={() => { undoPendingRef.current = true; }}
                onMouseDown={() => setIsMouseDown(true)}
                onMouseUp={() => { setIsMouseDown(false); }}
                // Touch drags (D0): the canvas reports a finger as pointer events, so
                // the gesture has to mark itself "down" here too - otherwise the hover
                // handler that commits a stroke bails out and a finger drag paints
                // nothing. Mouse pointers are ignored: that path is unchanged.
                onPointerDownCapture={(e) => { if (e.pointerType !== 'mouse') undoPendingRef.current = true; }}
                onPointerDown={(e) => { if (e.pointerType !== 'mouse') setIsMouseDown(true); }}
                onPointerUp={(e) => { if (e.pointerType !== 'mouse') setIsMouseDown(false); }}
                onPointerCancel={(e) => { if (e.pointerType !== 'mouse') setIsMouseDown(false); }}
                onMouseLeave={() => {
                  setIsMouseDown(false);
                  if (activeTool === 'rectangle' || activeTool === 'circle' || activeTool === 'line') {
                    setDrawStart(null);
                    setShapeEnd(null);
                  }
                }}
              >
                <div className="w-full">
                    <StitchGrid
                      data={stitchData}
                      zoom={zoom}
                      onCellClick={handleCellAction}
                      onCellPress={(row, col) => {
                        // Immediate brush feedback: paint/erase apply on press, not
                        // release (owner report 08-17: tools felt delayed/sloppy).
                        if (activeTool === 'paint' || activeTool === 'erase') {
                          handleCellAction(row, col);
                        }
                        // Shape tools: press starts the drag (owner report 08-17:
                        // square/circle/line 'didn't work the way they should').
                        if (activeTool === 'rectangle' || activeTool === 'circle' || activeTool === 'line') {
                          setDrawStart({ row, col });
                          setShapeEnd(null);
                        }
                      }}
                      activeTool={activeTool}
                      selectedColor={selectedColor}
                      selectedStitch={selectedStitch}
                      isMouseDown={isMouseDown}
                      onCellHover={handleCellHover}
                      onZoomChange={setZoom}
                      isFullscreen={isFullscreen}
                      onToggleFullscreen={() => setIsFullscreen(!isFullscreen)}
                      cellFractions={cellFractions}
                      shapeStart={drawStart}
                      shapeEnd={shapeEnd}
                      referenceImage={referenceImage}
                      showReference={showReference}
                      referenceOpacity={referenceOpacity}
                      guide={effectiveGuide}
                    />
                </div>
              </div>

              <div className="w-full mt-4 flex items-center justify-between p-3 bg-blush-50/50 border border-blush-100 rounded-xl">
                <div className="flex items-center gap-2">
                  <Square className="h-4 w-4 text-blush-500" />
                  <span className="text-xs font-bold text-slate-700">{gridWidth}×{gridHeight} Grid</span>
                </div>
                <span className="text-xs text-slate-500">
                  {stitchData.totalStitches} stitches
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
      ) : (
      /* ==================== PHONE SHELL (< lg) ====================
         52 px top bar → 44 px canvas toolbar → canvas stage (fills the rest) →
         60 px bottom bar → one sheet (closed by default). The page is exactly
         viewport height and only the sheet body scrolls, so the grid is on
         screen from the first paint instead of 2,700 px down. */
      <div className="relative z-10 h-full flex flex-col" data-testid="designer-phone-shell">
        <PhoneTopBar
          patternName={patternName}
          onPatternNameChange={setPatternName}
          onSave={handleSavePattern}
          isSaving={isSavingPattern}
          onMore={() => setMoreOpen((o) => !o)}
          moreOpen={moreOpen}
        />

        {/* More menu: Export PDF · Full screen · Clear grid · Load saved.
            (Desktop's separate "Reset" and "Clear Grid" are one action here.) */}
        {moreOpen && (
          <div
            className="absolute right-2 top-[54px] z-30 w-64 max-h-[60dvh] overflow-y-auto rounded-xl border border-blush-100 bg-white shadow-xl"
            data-testid="phone-more-menu"
          >
            <button
              type="button"
              onClick={() => { setMoreOpen(false); handleExportPdf(); }}
              className="w-full min-h-[44px] flex items-center gap-2 px-3 text-sm font-semibold text-slate-700 border-b border-blush-50"
            >
              <Download className="h-4 w-4 text-blush-500" /> Export PDF
            </button>
            <button
              type="button"
              onClick={() => { setMoreOpen(false); setIsFullscreen(!isFullscreen); }}
              className="w-full min-h-[44px] flex items-center gap-2 px-3 text-sm font-semibold text-slate-700 border-b border-blush-50"
            >
              <Maximize className="h-4 w-4 text-blush-500" /> {isFullscreen ? 'Exit full screen' : 'Full screen'}
            </button>
            <button
              type="button"
              onClick={() => { setMoreOpen(false); requestClearGrid('clear'); }}
              className="w-full min-h-[44px] flex items-center gap-2 px-3 text-sm font-semibold text-red-600"
            >
              <Trash2 className="h-4 w-4" /> Clear grid
            </button>
            <div className="border-t border-blush-50">
              <p className="px-3 py-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">Load saved pattern</p>
              {savedPatterns.length === 0 ? (
                <p className="px-3 pb-2 text-xs text-slate-400">No saved patterns yet</p>
              ) : (
                savedPatterns.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => { setMoreOpen(false); handleLoadPattern(p.id); }}
                    className="w-full min-h-[44px] flex items-center justify-between gap-2 px-3 text-sm text-slate-700 border-t border-blush-50"
                  >
                    <span className="truncate">{p.name}</span>
                    <span className="text-[11px] text-slate-400 shrink-0">{new Date(p.updatedAt).toLocaleDateString()}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        )}

        {/* Restored-draft banner (same decision as desktop: Keep or Clear) */}
        {restoredDraft && (
          <div className="shrink-0 border-b border-amber-200 bg-amber-50 px-2 py-1.5" data-testid="restored-draft-banner">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-xs font-bold text-amber-900">Restored draft</p>
                <p className="text-[11px] text-amber-800">
                  {Object.keys(restoredDraft.grid).filter((k) => restoredDraft.grid[k]).length} stitches
                  {` · ${restoredDraft.gridWidth}×${restoredDraft.gridHeight}`}
                </p>
              </div>
              <button type="button" onClick={handleKeepDraft} className="h-11 min-w-[64px] rounded-lg bg-blush-600 text-white text-xs font-bold">
                Keep
              </button>
              <button type="button" onClick={handleClearDraft} className="h-11 min-w-[64px] rounded-lg bg-white border border-amber-300 text-amber-800 text-xs font-bold">
                Clear
              </button>
            </div>
          </div>
        )}

        {patternSaveMsg && (
          <p
            className={`shrink-0 px-3 py-1.5 text-[11px] ${
              patternSaveMsg.startsWith('Save failed') || patternSaveMsg.startsWith('Load failed')
                ? 'bg-red-50 text-red-600'
                : 'bg-green-50 text-green-700'
            }`}
            data-testid="phone-save-message"
          >
            {patternSaveMsg}
          </p>
        )}

        {draftError && (
          <div
            role="alert"
            data-testid="phone-draft-save-error"
            className="shrink-0 border-b border-amber-200 bg-amber-50 px-2 py-1.5 flex items-start gap-2"
          >
            <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            <p className="flex-1 text-[11px] text-amber-800">{draftError}</p>
            <button
              type="button"
              onClick={() => setDraftError(null)}
              className="h-11 min-w-[64px] shrink-0 rounded-lg bg-white border border-amber-300 text-amber-800 text-xs font-bold"
            >
              Dismiss
            </button>
          </div>
        )}

        {pendingClear && (
          <div className="shrink-0 border-b border-amber-200 bg-amber-50 px-2 py-1.5" data-testid="phone-confirm-clear">
            <ConfirmPanel
              testId="confirm-clear"
              phone
              title="Clear the whole grid?"
              message="Every stitch on the canvas will be deleted. Undo cannot bring them back."
              confirmLabel="Clear grid"
              cancelLabel="Keep it"
              onConfirm={confirmClearGrid}
              onCancel={() => setPendingClear(null)}
            />
          </div>
        )}

        {pendingSaveConfirm && (
          <div className="shrink-0 border-b border-amber-200 bg-amber-50 px-2 py-1.5 space-y-1.5">
            <p className="text-[11px] font-bold text-amber-800">
              No source image — this saves your canvas as-is. Save anyway?
            </p>
            <div className="flex gap-2">
              <button type="button" onClick={confirmSaveWithoutSource} className="flex-1 h-11 rounded-lg bg-amber-500 text-white text-xs font-bold">
                Save anyway
              </button>
              <button type="button" onClick={() => setPendingSaveConfirm(false)} className="flex-1 h-11 rounded-lg bg-white border border-amber-200 text-amber-700 text-xs font-bold">
                Cancel
              </button>
            </div>
          </div>
        )}

        <CanvasToolbar
          zoom={zoom}
          onZoomOut={() => setZoom((z) => Math.max(z - 0.2, 0.2))}
          onZoomIn={() => setZoom((z) => Math.min(z + 0.2, 3))}
          onFit={fitCanvasToStage}
          onUndo={handleUndo}
          onRedo={handleRedo}
          canUndo={undoStack.length > 0}
          canRedo={redoStack.length > 0}
        />

        {/* Canvas stage — fills everything between the toolbar and the bar */}
        <div
          ref={canvasRef}
          className="flex-1 min-h-0 overflow-hidden p-1 bg-amber-50/20"
          data-testid="phone-canvas-stage"
          onMouseDownCapture={() => { undoPendingRef.current = true; }}
          onMouseDown={() => setIsMouseDown(true)}
          onMouseUp={() => { setIsMouseDown(false); }}
          onMouseLeave={() => {
            setIsMouseDown(false);
            if (activeTool === 'rectangle' || activeTool === 'circle' || activeTool === 'line') {
              setDrawStart(null);
              setShapeEnd(null);
            }
          }}
        >
          <StitchGrid
            data={stitchData}
            zoom={zoom}
            onCellClick={handleCellAction}
            onCellPress={(row, col) => {
              if (activeTool === 'paint' || activeTool === 'erase') {
                handleCellAction(row, col);
              }
              if (activeTool === 'rectangle' || activeTool === 'circle' || activeTool === 'line') {
                setDrawStart({ row, col });
                setShapeEnd(null);
              }
            }}
            activeTool={activeTool}
            selectedColor={selectedColor}
            selectedStitch={selectedStitch}
            isMouseDown={isMouseDown}
            onCellHover={handleCellHover}
            onZoomChange={setZoom}
            isFullscreen={isFullscreen}
            onToggleFullscreen={() => setIsFullscreen(!isFullscreen)}
            cellFractions={cellFractions}
            shapeStart={drawStart}
            shapeEnd={shapeEnd}
            referenceImage={referenceImage}
            showReference={showReference}
            referenceOpacity={referenceOpacity}
            guide={effectiveGuide}
            gridLines={phoneGridLines}
            onGridLinesChange={setPhoneGridLines}
            compact
            showToolbar={false}
          />
        </div>

        <BottomBar
          selectedColor={selectedColor}
          activeTool={activeTool}
          activeToolLabel={TOOLS.find((t) => t.id === activeTool)?.label ?? 'Tools'}
          openTab={phoneSheet === 'closed' ? null : phoneSheet}
          onOpenColour={() => setPhoneSheet((s) => (s === 'colour' ? 'closed' : 'colour'))}
          onPaint={() => { setActiveTool('paint'); setPhoneSheet('closed'); }}
          onErase={() => { setActiveTool('erase'); setPhoneSheet('closed'); }}
          onOpenTools={() => setPhoneSheet((s) => (s === 'tools' ? 'closed' : 'tools'))}
          onOpenAi={() => setPhoneSheet((s) => (s === 'ai' ? 'closed' : 'ai'))}
        />

        <BottomSheet
          open={phoneSheet !== 'closed'}
          tab={phoneSheet === 'closed' ? null : phoneSheet}
          tabs={[
            { id: 'colour', label: 'Colour' },
            { id: 'tools', label: 'Tools' },
            { id: 'canvas', label: 'Canvas' },
            { id: 'ai', label: 'Generate' },
            { id: 'file', label: 'File' },
          ]}
          onTabChange={(id) => setPhoneSheet(id as PhoneSheetTab)}
          onClose={() => setPhoneSheet('closed')}
          footer={
            phoneSheet === 'ai'
              ? <AiStatusFooter error={aiError} status={isGenerating ? pollingStatus : ''} />
              : undefined
          }
        >
          {phoneSheet === 'colour' && (
            <ThreadBoxPanel
              colors={COLORS}
              customColors={customColors}
              selectedColor={selectedColor}
              onSelectColor={setSelectedColor}
              onHexInput={handleHexInput}
              onAddCustomColor={addCustomColor}
            />
          )}

          {phoneSheet === 'tools' && (
            <div className="space-y-4">
              <StitchStylePicker
                styles={STITCH_STYLES}
                selectedStitch={selectedStitch}
                onSelectStitch={setSelectedStitch}
              />
              <div>
                <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">Tool</label>
                <ToolButtons tools={TOOLS} activeTool={activeTool} onSelectTool={handleSelectTool} />
              </div>
              {activeTool === 'mirror' && (
                <button
                  type="button"
                  onClick={() => setMirrorEnabled(!mirrorEnabled)}
                  className={`w-full h-11 rounded-lg text-sm font-bold ${
                    mirrorEnabled ? 'bg-blush-500 text-white' : 'bg-blush-50 text-slate-600 border border-blush-100'
                  }`}
                >
                  <FlipHorizontal className="h-4 w-4 inline mr-1.5" />
                  {mirrorEnabled ? 'Mirror ON' : 'Mirror OFF'}
                </button>
              )}
              {activeTool === 'clone' && cloneSource && (
                <p className="text-xs font-bold text-blush-600 bg-blush-50 px-3 py-2 rounded-lg">
                  Source: ({cloneSource.row},{cloneSource.col}) — tap a cell to paste
                </p>
              )}
              {activeTool === 'eyedropper' && (
                <p className="text-xs text-slate-500 italic">Tap a cell to pick its colour</p>
              )}
              {activeTool === 'paint' && (
                <p className="text-xs text-slate-500 italic">Tap &amp; drag to paint</p>
              )}
              {activeTool === 'erase' && (
                <p className="text-xs text-slate-500 italic">Tap or drag to erase</p>
              )}
              {activeTool === 'half' && (
                <p className="text-xs text-slate-500 italic">Tap to cycle: empty → ½ → full</p>
              )}
              {activeTool === 'alphabet' && (
                <div className="space-y-2">
                  <input
                    type="text"
                    value={alphabetText}
                    onChange={(e) => setAlphabetText(e.target.value.toUpperCase())}
                    placeholder="TYPE TEXT"
                    maxLength={12}
                    aria-label="Text to place"
                    className="w-full h-11 rounded-lg border border-blush-100 px-2 text-base font-mono font-bold text-slate-800 uppercase focus:border-blush-500 focus:ring-blush-500"
                  />
                  <select
                    value={selectedFontId}
                    onChange={(e) => setSelectedFontId(e.target.value)}
                    aria-label="Font"
                    className="w-full h-11 rounded-lg border border-blush-100 px-2 text-base font-bold text-slate-600 bg-white"
                  >
                    {FONTS.map((f) => (<option key={f.id} value={f.id}>{f.name}</option>))}
                  </select>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-slate-400">R:</span>
                    <input
                      type="number"
                      value={placeRow}
                      onChange={(e) => setPlaceRow(Math.max(0, Math.min(gridHeight - 1, Number(e.target.value))))}
                      aria-label="Row"
                      className="flex-1 h-11 rounded-lg border border-blush-100 px-2 text-base text-slate-700 text-center"
                      min={0}
                      max={gridHeight - 1}
                    />
                    <span className="text-xs text-slate-400">C:</span>
                    <input
                      type="number"
                      value={placeCol}
                      onChange={(e) => setPlaceCol(Math.max(0, Math.min(gridWidth - 1, Number(e.target.value))))}
                      aria-label="Column"
                      className="flex-1 h-11 rounded-lg border border-blush-100 px-2 text-base text-slate-700 text-center"
                      min={0}
                      max={gridWidth - 1}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handlePlaceText}
                    disabled={!alphabetText.trim()}
                    className="w-full h-11 rounded-lg bg-blush-500 text-white text-sm font-bold disabled:opacity-50"
                  >
                    <Type className="h-4 w-4 inline mr-1" /> Place text
                  </button>
                </div>
              )}
              {/* Clipart shapes — the desktop left column's Shape Browser. It
                  opens collapsed so it never buries the tools above it. */}
              <ShapePicker
                selectedShape={selectedShape}
                selectedColor={selectedColor}
                onSelectShape={(shape) => {
                  setSelectedShape(shape);
                  setActiveTool('paint');
                }}
                defaultExpanded={false}
                className="bg-white"
              />
            </div>
          )}

          {phoneSheet === 'canvas' && (
            <CanvasPanel
              presets={phonePresetRows}
              onSelectPreset={handlePhonePreset}
              pendingPreset={
                pendingPreset
                  ? { name: pendingPreset.preset.name, stitchW: pendingPreset.stitchW, stitchH: pendingPreset.stitchH }
                  : null
              }
              onConfirmPreset={() => {
                if (pendingPreset) {
                  startFreshPresetCanvas(pendingPreset.preset, pendingPreset.stitchW, pendingPreset.stitchH);
                }
              }}
              onCancelPreset={() => setPendingPreset(null)}
              gridWidth={gridWidth}
              gridHeight={gridHeight}
              onResize={(w, h) => { setActivePreset(null); requestResize(w, h); }}
              resizeWarning={showResizeWarning ? { w: pendingGridWidth, h: pendingGridHeight } : null}
              onConfirmResize={() => applyResize(pendingGridWidth, pendingGridHeight)}
              onCancelResize={() => setShowResizeWarning(false)}
              physicalNote={
                `Physical size on ${fabricCount}ct: ` +
                `${stitchesToInches(gridWidth, fabricCount).toFixed(1)}″ × ` +
                `${stitchesToInches(gridHeight, fabricCount).toFixed(1)}″` +
                (gridWidth !== gridHeight ? ' (non-square)' : '')
              }
              fabricCount={fabricCount}
              fabricCounts={FABRIC_COUNTS}
              onFabricChange={handlePhoneFabricChange}
              designSize={{
                widthInches: fabricEstimates.designWidthInches,
                widthCm: fabricEstimates.designWidthCm,
                heightInches: fabricEstimates.designHeightInches,
                heightCm: fabricEstimates.designHeightCm,
              }}
              fabricNeeded={{
                widthInches: fabricEstimates.fabricWidthInches,
                heightInches: fabricEstimates.fabricHeightInches,
              }}
              threadEstimates={colorThreadEstimates}
              totalThreadMeters={colorThreadEstimates.reduce((s, c) => s + c.meters, 0)}
              totalSkeins={fabricEstimates.totalSkeins}
              dmcPalette={stitchData?.dmcPalette ?? []}
              totalStitches={stitchData?.totalStitches ?? 0}
              showGridLines={phoneGridLines}
              onToggleGridLines={() => setPhoneGridLines((v) => !v)}
              isFullscreen={isFullscreen}
              onToggleFullscreen={() => setIsFullscreen((v) => !v)}
            />
          )}

          {phoneSheet === 'ai' && (
            <AiPanel
              createOwnMode={createOwnMode}
              onUseAiAgain={() => setCreateOwnMode(false)}
              basicOptions={basicOptions}
              basicHeading={activeMask ? basicOptionsHeading(activeMask) : ''}
              basicCostNote={BASIC_OPTIONS_COST_NOTE}
              onApplyBasicOption={(option) => applyBasicOption(option, setAiPrompt)}
              prompt={aiPrompt}
              onPromptChange={setAiPrompt}
              style={patternStyle}
              onSelectStyle={(key) => setPatternStyle((prev) => (prev === key ? null : key))}
              onGenerate={requestGenerate}
              pendingGenerate={pendingGenerate}
              onConfirmGenerate={confirmGenerate}
              onCancelGenerate={() => setPendingGenerate(false)}
              pendingMaskFloor={pendingMaskFloor}
              onConfirmMaskFloor={confirmMaskFloorSize}
              onCancelMaskFloor={() => setPendingMaskFloor(false)}
              isGenerating={isGenerating}
              generatingLabel={pollingStatus || 'Generating…'}
              canGenerate={Boolean(aiPrompt.trim()) && !generationNotice.blocked && !maskSteering.below}
              disabledReason={
                generationNotice.blocked
                  ? generationNotice.text
                  : maskSteering.below
                    ? maskSteering.title
                    : undefined
              }
              costText={generationNotice.text}
              costExhausted={generationNotice.state === 'exhausted'}
              maskSteering={maskSteering}
              onStartCreateOwn={startCreateOwn}
              onUseMaskFloorSize={requestMaskFloorSize}
              isStudioTier={isStudioTier}
              premiumModel={premiumModel}
              onTogglePremium={() => setPremiumModel((v) => !v)}
              aiStats={aiStats}
              aiArtworkUrl={aiArtworkUrl}
              shapes={phoneShapeRow}
              onSelectShape={handleDescribeShape}
            />
          )}

          {phoneSheet === 'file' && (
            <FilePanel
              patternName={patternName}
              onPatternNameChange={setPatternName}
              onSave={handleSavePattern}
              isSaving={isSavingPattern}
              patternError={patternError}
              onDismissError={() => setPatternError(null)}
              savedPatterns={savedPatterns}
              isLoadingPatterns={isLoadingPatterns}
              patternsLoadError={patternsLoadError}
              loadingPatternId={loadingPatternId}
              onLoadPattern={handleLoadPattern}
              onDeletePattern={handleDeletePattern}
              onRefreshPatterns={() => { void loadPatternList(); }}
              onExportPdf={handleExportPdf}
              fileInputId="phone-image-upload"
              onUploadImage={handleImageUpload}
              pendingUpload={pendingUpload}
              onConfirmUpload={confirmImageUpload}
              onCancelUpload={cancelImageUpload}
              isProcessingImage={isProcessingImage}
              imageError={imageError}
              onDismissImageError={() => setImageError(null)}
              numColors={numColors}
              onNumColorsChange={setNumColors}
              hasReferenceImage={Boolean(referenceImage)}
              showReference={showReference}
              onToggleReference={() => setShowReference((v) => !v)}
              referenceOpacity={referenceOpacity}
              onReferenceOpacityChange={setReferenceOpacity}
            />
          )}
        </BottomSheet>
      </div>
      )}
    </div>
  );
};