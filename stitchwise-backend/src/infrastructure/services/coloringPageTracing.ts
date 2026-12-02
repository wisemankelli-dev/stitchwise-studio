/**
 * Convert black-and-white coloring-page line art into enclosed cuttable pieces.
 *
 * Unlike color segmentation, this intentionally follows the ink boundaries:
 * every white cell enclosed by an outline becomes one piece, while white cells
 * connected to the image edge remain the background fabric. This gives the
 * collage editor deterministic, non-overlapping shapes suitable for manual
 * coloring and cutting.
 */
import sharp from "sharp";
import type { CollagePiece } from "../../domain/ai/collageAI";
import { binarizeImage, invertIfDark } from "../../domain/stitch/lineArtConverter";

const WORK_SIZE = 512;
const INK_THRESHOLD = 120;
const WHITE = { r: 255, g: 255, b: 255, alpha: 1 };
/**
 * Ink is decided against the *local* page brightness (Sauvola), not a fixed
 * level. A phone photo of a page is unevenly lit — a shadowed corner can be
 * darker than a pencil line in the bright half — so any single global
 * threshold either erases the drawing in the light or floods the shadow.
 */
const CONTRAST_WINDOW = 25;
const CONTRAST_K = 0.2;
/** A pixel this dark is ink on its own, whatever its surroundings are doing. */
const ABSOLUTE_INK = 64;
/** Ink flecks smaller than this are paper texture / JPEG noise, not line art. */
const NOISE_PIXELS = 24;
/** Blank margin kept around the drawing when the upload is cropped to content. */
const CROP_MARGIN = 0.02;
/** A content box smaller than this is noise, not a drawing worth cropping to. */
const MIN_CROP_PIXELS = 32;
/**
 * A 512×512 analysis canvas has 262,144 pixels. Regions below 50 pixels are
 * typically anti-aliasing flecks or tiny decorative dots (under roughly 0.02%
 * of the canvas), not practical fabric pieces. They are merged into the
 * largest adjacent enclosed region instead of being silently discarded.
 */
const MIN_REGION_PIXELS = 50;
/** Keep the final pattern within a human-cuttable piece count. */
const MAX_PIECES = 100;
const MAX_OUTLINE_POINTS = 120;

export interface ColoringPageTracingResult {
  pieces: CollagePiece[];
  referenceImage: string;
}

/**
 * Trace enclosed white cells in line art into normalized collage pieces.
 *
 * The upload is cleaned before anything is measured, because a real upload is
 * a phone photo, not a flat scan:
 *  - EXIF rotation is applied and transparency is flattened onto white (a
 *    transparent PNG otherwise reads as solid black);
 *  - a predominantly dark upload is inverted (`invertIfDark`);
 *  - ink is separated from paper with a local-contrast threshold, so a shadow,
 *    a coloured page or a cream background cannot swallow the drawing;
 *  - ink flecks below `NOISE_PIXELS` are stripped as paper/JPEG noise;
 *  - the canvas is cropped to the drawing so the pattern fills the canvas
 *    instead of sitting in a sea of blank page.
 *
 * The original image is retained as the reference image, and every piece's
 * bounds are mapped back to the full upload's coordinate space, so the client
 * can show the source without losing its native detail.
 */
export async function traceColoringPageIntoPieces(
  imageBuffer: Buffer,
): Promise<ColoringPageTracingResult> {
  const canvas = await cleanUploadForTracing(imageBuffer);

  const pixels = canvas.pixels;
  const width = canvas.width;
  const height = canvas.height;
  const n = width * height;

  // Read luminance with the real channel stride. A grayscale read of an image
  // that still carries alpha interleaves grey and alpha bytes, which turned
  // every second line of the page into ink. The cleaning pass always hands back
  // 4-channel RGBA (`ensureAlpha`), so the stride is fixed at four.
  const stride = 4;
  const gray = new Uint8Array(n);
  for (let i = 0; i < n; i++) gray[i] = pixels[i * stride];

  const ink = new Uint8Array(n);
  for (let i = 0; i < n; i++) ink[i] = gray[i] < INK_THRESHOLD ? 1 : 0;

  // Flood-fill all non-ink pixels reachable from an edge. These are the page
  // background. The remaining non-ink cells are enclosed by line boundaries.
  const outside = new Uint8Array(n);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  const enqueueIfOpen = (index: number) => {
    if (index < 0 || index >= n || ink[index] || outside[index]) return;
    outside[index] = 1;
    queue[tail++] = index;
  };
  for (let x = 0; x < WORK_SIZE; x++) {
    enqueueIfOpen(x);
    enqueueIfOpen((WORK_SIZE - 1) * WORK_SIZE + x);
  }
  for (let y = 1; y < WORK_SIZE - 1; y++) {
    enqueueIfOpen(y * WORK_SIZE);
    enqueueIfOpen(y * WORK_SIZE + WORK_SIZE - 1);
  }
  while (head < tail) {
    const index = queue[head++];
    const row = Math.floor(index / WORK_SIZE);
    const col = index % WORK_SIZE;
    if (row > 0) enqueueIfOpen(index - WORK_SIZE);
    if (row + 1 < WORK_SIZE) enqueueIfOpen(index + WORK_SIZE);
    if (col > 0) enqueueIfOpen(index - 1);
    if (col + 1 < WORK_SIZE) enqueueIfOpen(index + 1);
  }

  const visited = new Uint8Array(n);
  const regions: number[][] = [];
  for (let start = 0; start < n; start++) {
    if (ink[start] || outside[start] || visited[start]) continue;
    const cells: number[] = [];
    head = 0;
    tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    while (head < tail) {
      const index = queue[head++];
      cells.push(index);
      const row = Math.floor(index / WORK_SIZE);
      const col = index % WORK_SIZE;
      const neighbors = [
        row > 0 ? index - WORK_SIZE : -1,
        row + 1 < WORK_SIZE ? index + WORK_SIZE : -1,
        col > 0 ? index - 1 : -1,
        col + 1 < WORK_SIZE ? index + 1 : -1,
      ];
      for (const neighbor of neighbors) {
        if (neighbor >= 0 && !ink[neighbor] && !outside[neighbor] && !visited[neighbor]) {
          visited[neighbor] = 1;
          queue[tail++] = neighbor;
        }
      }
    }
    // Keep every non-empty component for now. Small components must be merged
    // into a neighboring region so their pixels are not dropped and the final
    // pattern remains edge-complete.
    if (cells.length > 0) regions.push(cells);
  }

  // Stable ordering makes generated labels deterministic across runs.
  // The smallest cell index is found with a loop: `Math.min(...cells)` pushes
  // one argument per cell onto the stack and throws RangeError on a busy page,
  // where a single region can hold tens of thousands of pixels.
  regions.sort((a, b) => smallestCellIndex(a) - smallestCellIndex(b));

  // Merge impractical specks first, then enforce the overall human-cuttable
  // cap. Both passes merge into the largest neighboring region; no cells are
  // discarded and meaningful regions above the floor survive naturally.
  mergeSmallRegions(regions, ink, MIN_REGION_PIXELS);
  mergeSmallestRegionsToCap(regions, ink, MAX_PIECES);

  const pieces: CollagePiece[] = [];
  for (let i = 0; i < regions.length; i++) {
    const cells = regions[i];
    const mask = new Uint8Array(n);
    let minRow = WORK_SIZE;
    let minCol = WORK_SIZE;
    let maxRow = 0;
    let maxCol = 0;
    for (const index of cells) {
      mask[index] = 1;
      const row = Math.floor(index / WORK_SIZE);
      const col = index % WORK_SIZE;
      if (row < minRow) minRow = row;
      if (row > maxRow) maxRow = row;
      if (col < minCol) minCol = col;
      if (col > maxCol) maxCol = col;
    }
    const bounds = canvas.toUploadBounds({
      x: minCol / WORK_SIZE,
      y: minRow / WORK_SIZE,
      width: (maxCol - minCol + 1) / WORK_SIZE,
      height: (maxRow - minRow + 1) / WORK_SIZE,
    });
    pieces.push({
      id: `piece-${i + 1}`,
      label: `Piece ${i + 1}`,
      outline: traceBoundary(mask, minRow, maxRow, minCol, maxCol),
      bounds,
      color: "#f8f8f8",
      image: await makePieceImage(mask, minRow, maxRow, minCol, maxCol),
    });
  }

  return {
    pieces,
    referenceImage: await makeReferenceImage(imageBuffer),
  };
}

/** A cleaned analysis canvas plus the map back to the whole upload. */
interface CleanedCanvas {
  pixels: Uint8ClampedArray;
  width: number;
  height: number;
  /** Translate piece bounds from the analysis canvas back to the upload. */
  toUploadBounds(bounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  }): { x: number; y: number; width: number; height: number };
}

/**
 * Turn any upload into a 512×512 pure black-and-white ink map.
 *
 * Order matters. Rotation and alpha flattening come first because everything
 * downstream assumes an opaque, upright page. Ink is then separated from paper
 * against the *local* brightness, which survives the shadow and the coloured
 * paper a phone photo brings. Finally the page is despeckled and cropped to the
 * drawing, so the pattern fills the canvas instead of sitting in blank margin.
 */
async function cleanUploadForTracing(imageBuffer: Buffer): Promise<CleanedCanvas> {
  const canvas = await renderUploadCanvas(imageBuffer);
  extractInk(canvas.pixels, canvas.width, canvas.height);

  const content = contentRect(canvas.pixels, canvas.width, canvas.height);
  if (!content) {
    return { ...canvas, toUploadBounds: (bounds) => bounds };
  }

  const cropped = await cropToContent(canvas.pixels, canvas.width, content);
  binarizeImage(cropped.pixels, WORK_SIZE, WORK_SIZE);
  removeInkSpecks(cropped.pixels, WORK_SIZE, WORK_SIZE, NOISE_PIXELS);

  const { left, top, scale, padX, padY } = cropped;
  return {
    pixels: cropped.pixels,
    width: WORK_SIZE,
    height: WORK_SIZE,
    toUploadBounds: (bounds) => {
      const clamp = (value: number) => Math.max(0, Math.min(1, value));
      const x = clamp((left + (bounds.x * WORK_SIZE - padX) / scale) / WORK_SIZE);
      const y = clamp((top + (bounds.y * WORK_SIZE - padY) / scale) / WORK_SIZE);
      return {
        x,
        y,
        width: clamp(Math.min(bounds.width / scale, 1 - x)),
        height: clamp(Math.min(bounds.height / scale, 1 - y)),
      };
    },
  };
}

/** Decode the upload upright, opaque, scaled to fit inside the work canvas. */
async function renderUploadCanvas(
  imageBuffer: Buffer,
): Promise<{ pixels: Uint8ClampedArray; width: number; height: number }> {
  const { data, info } = await sharp(imageBuffer)
    // A phone photo carries its rotation in EXIF; without this a portrait page
    // is analysed on its side.
    .rotate()
    .resize(WORK_SIZE, WORK_SIZE, { fit: "contain", background: WHITE })
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    pixels: new Uint8ClampedArray(data),
    width: info.width,
    height: info.height,
  };
}

/** Clean the canvas in place down to pure ink on white. */
function extractInk(pixels: Uint8ClampedArray, width: number, height: number): void {
  invertIfDark(pixels, width, height);
  localContrastThreshold(pixels, width, height, CONTRAST_WINDOW, CONTRAST_K);
  // Collapse whatever the threshold left into two tones so anti-aliasing
  // cannot leave grey haloes that close off enclosed regions.
  binarizeImage(pixels, width, height);
  removeInkSpecks(pixels, width, height, NOISE_PIXELS);
}

/**
 * Sauvola-style local threshold: a pixel is ink when it is darker than its own
 * neighbourhood allows. Uniform areas — a shadow, a coloured fill, a hand — sit
 * at their own mean and stay paper; thin darker lines stand out and stay ink.
 * This is what makes a photographed page traceable when no single global
 * threshold can separate the drawing from the lighting.
 */
function localContrastThreshold(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  window: number,
  k: number,
): void {
  const n = width * height;
  const luminance = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const offset = i * 4;
    luminance[i] =
      0.299 * pixels[offset] + 0.587 * pixels[offset + 1] + 0.114 * pixels[offset + 2];
  }

  // Summed-area tables give the window mean and variance in constant time, so
  // a 25×25 window costs no more than a single pixel pass.
  const stride = width + 1;
  const sums = new Float64Array(stride * (height + 1));
  const squares = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    let rowSquare = 0;
    for (let x = 0; x < width; x++) {
      const value = luminance[y * width + x];
      rowSum += value;
      rowSquare += value * value;
      sums[(y + 1) * stride + (x + 1)] = sums[y * stride + (x + 1)] + rowSum;
      squares[(y + 1) * stride + (x + 1)] = squares[y * stride + (x + 1)] + rowSquare;
    }
  }

  const radius = Math.floor(window / 2);
  const dynamicRange = 128;
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      const area = (y1 - y0 + 1) * (x1 - x0 + 1);
      const sum =
        sums[(y1 + 1) * stride + (x1 + 1)] -
        sums[y0 * stride + (x1 + 1)] -
        sums[(y1 + 1) * stride + x0] +
        sums[y0 * stride + x0];
      const squareSum =
        squares[(y1 + 1) * stride + (x1 + 1)] -
        squares[y0 * stride + (x1 + 1)] -
        squares[(y1 + 1) * stride + x0] +
        squares[y0 * stride + x0];
      const mean = sum / area;
      const deviation = Math.sqrt(Math.max(0, squareSum / area - mean * mean));
      const threshold = mean * (1 + k * (deviation / dynamicRange - 1));
      // A pixel that is black in its own right is ink whatever the local mean
      // says. Without this, the inside of a thick stroke sits at its own mean
      // and turns white, drilling a hole through every heavy outline.
      const value = luminance[y * width + x] < threshold || luminance[y * width + x] < ABSOLUTE_INK
        ? 0
        : 255;
      const offset = (y * width + x) * 4;
      pixels[offset] = value;
      pixels[offset + 1] = value;
      pixels[offset + 2] = value;
    }
  }
}

/**
 * Strip ink components too small to be line art: paper texture, sensor grain
 * and JPEG ringing all survive the threshold as isolated flecks, and each one
 * would otherwise be traced as an outline.
 */
function removeInkSpecks(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  minPixels: number,
): void {
  const n = width * height;
  const visited = new Uint8Array(n);
  const stack = new Int32Array(n);
  for (let start = 0; start < n; start++) {
    if (visited[start] || pixels[start * 4] >= INK_THRESHOLD) continue;
    const cells: number[] = [];
    let top = 0;
    stack[top++] = start;
    visited[start] = 1;
    while (top > 0) {
      const index = stack[--top];
      cells.push(index);
      const row = Math.floor(index / width);
      const col = index % width;
      const neighbours = [
        row > 0 ? index - width : -1,
        row + 1 < height ? index + width : -1,
        col > 0 ? index - 1 : -1,
        col + 1 < width ? index + 1 : -1,
      ];
      for (const neighbour of neighbours) {
        if (neighbour < 0 || visited[neighbour] || pixels[neighbour * 4] >= INK_THRESHOLD) continue;
        visited[neighbour] = 1;
        stack[top++] = neighbour;
      }
    }
    if (cells.length >= minPixels) continue;
    for (const index of cells) {
      pixels[index * 4] = 255;
      pixels[index * 4 + 1] = 255;
      pixels[index * 4 + 2] = 255;
    }
  }
}

/**
 * Bounding box of the drawing, with a small margin. Null when the page is
 * blank (nothing to crop to) or when the drawing already fills the canvas.
 */
function contentRect(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): { left: number; top: number; width: number; height: number } | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (pixels[(y * width + x) * 4] >= INK_THRESHOLD) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;

  const marginX = Math.round((maxX - minX + 1) * CROP_MARGIN);
  const marginY = Math.round((maxY - minY + 1) * CROP_MARGIN);
  const left = Math.max(0, minX - marginX);
  const top = Math.max(0, minY - marginY);
  const right = Math.min(width - 1, maxX + marginX);
  const bottom = Math.min(height - 1, maxY + marginY);
  const cropWidth = right - left + 1;
  const cropHeight = bottom - top + 1;

  // A drawing that already spans the canvas gains nothing from a crop, and a
  // handful of pixels is noise rather than content.
  if (cropWidth > width * 0.98 && cropHeight > height * 0.98) return null;
  if (cropWidth < MIN_CROP_PIXELS || cropHeight < MIN_CROP_PIXELS) return null;
  return { left, top, width: cropWidth, height: cropHeight };
}

/** Cut the drawing out of the canvas and scale it up to fill the work canvas. */
async function cropToContent(
  pixels: Uint8ClampedArray,
  canvasWidth: number,
  content: { left: number; top: number; width: number; height: number },
): Promise<{
  pixels: Uint8ClampedArray;
  left: number;
  top: number;
  scale: number;
  padX: number;
  padY: number;
}> {
  const { left, top, width, height } = content;
  const crop = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const source = ((top + y) * canvasWidth + (left + x)) * 4;
      const target = (y * width + x) * 4;
      crop[target] = pixels[source];
      crop[target + 1] = pixels[source + 1];
      crop[target + 2] = pixels[source + 2];
      crop[target + 3] = 255;
    }
  }
  const { data } = await sharp(crop, { raw: { width, height, channels: 4 } })
    .resize(WORK_SIZE, WORK_SIZE, {
      fit: "contain",
      kernel: sharp.kernel.nearest,
      background: WHITE,
    })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const scale = Math.min(WORK_SIZE / width, WORK_SIZE / height);
  return {
    pixels: new Uint8ClampedArray(data),
    left,
    top,
    scale,
    padX: (WORK_SIZE - width * scale) / 2,
    padY: (WORK_SIZE - height * scale) / 2,
  };
}

/**
 * Merge every region below the practical cuttable floor into its largest
 * neighboring region. Components are separated by ink lines, so "neighbor"
 * means the closest enclosed region reached by walking through the separating
 * ink. This correctly maps a tiny dot inside a larger outlined shape back to
 * the shape around it, rather than merging it with an unrelated nearby piece.
 */
function mergeSmallRegions(regions: number[][], ink: Uint8Array, minimum: number): void {
  while (regions.length > 1) {
    let smallest = -1;
    let smallestSize = minimum;
    for (let i = 0; i < regions.length; i++) {
      if (regions[i].length < smallestSize) {
        smallest = i;
        smallestSize = regions[i].length;
      }
    }
    if (smallest < 0) break;
    if (!mergeRegionIntoLargestNeighbor(regions, smallest, ink)) break;
  }
}

/** Merge the smallest regions until the output is within the human-cuttable cap. */
function mergeSmallestRegionsToCap(regions: number[][], ink: Uint8Array, cap: number): void {
  while (regions.length > cap) {
    let smallest = 0;
    for (let i = 1; i < regions.length; i++) {
      if (regions[i].length < regions[smallest].length) smallest = i;
    }
    if (!mergeRegionIntoLargestNeighbor(regions, smallest, ink)) break;
  }
}

/** Merge one region into its largest closest neighbor without dropping pixels. */
function mergeRegionIntoLargestNeighbor(
  regions: number[][],
  sourceIndex: number,
  ink: Uint8Array,
): boolean {
  if (regions.length < 2) return false;
  const regionMap = buildRegionMap(regions);
  let targetIndex = findLargestNeighbor(regions, sourceIndex, regionMap, ink);
  if (targetIndex < 0) {
    // Every enclosed region should have a surrounding region, but retain a
    // lossless fallback for malformed/open artwork rather than dropping cells.
    targetIndex = findLargestOtherRegion(regions, sourceIndex);
  }
  if (targetIndex < 0) return false;
  // Append cell by cell. `push(...cells)` spreads the whole region onto the
  // stack and throws RangeError once a merged region gets large; the loop
  // appends in the same order, so the merged region is identical.
  const target = regions[targetIndex];
  for (const cell of regions[sourceIndex]) target.push(cell);
  regions.splice(sourceIndex, 1);
  return true;
}

/** Lowest cell index in a region, scanned iteratively (never spread). */
function smallestCellIndex(cells: number[]): number {
  let smallest = Infinity;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] < smallest) smallest = cells[i];
  }
  return smallest;
}

function buildRegionMap(regions: number[][]): Int32Array {
  const map = new Int32Array(WORK_SIZE * WORK_SIZE).fill(-1);
  for (let regionIndex = 0; regionIndex < regions.length; regionIndex++) {
    for (const cell of regions[regionIndex]) map[cell] = regionIndex;
  }
  return map;
}

/**
 * Find candidates at the smallest ink-crossing distance, then choose the
 * largest candidate. Eight-connectivity lets this work with anti-aliased and
 * diagonal line boundaries while retaining the existing four-connected white
 * component extraction.
 */
function findLargestNeighbor(
  regions: number[][],
  sourceIndex: number,
  regionMap: Int32Array,
  ink: Uint8Array,
): number {
  const source = regions[sourceIndex];
  const n = WORK_SIZE * WORK_SIZE;
  const seen = new Uint8Array(n);
  const queue = new Int32Array(n);
  const distance = new Int32Array(n);
  let head = 0;
  let tail = 0;
  let nearestDistance = Infinity;
  const candidates = new Set<number>();
  const directions: Array<[number, number]> = [
    [-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1],
    [1, -1], [1, 0], [1, 1],
  ];
  const inspect = (cell: number, nextDistance: number) => {
    const row = Math.floor(cell / WORK_SIZE);
    const col = cell % WORK_SIZE;
    for (const [dr, dc] of directions) {
      const nr = row + dr;
      const nc = col + dc;
      if (nr < 0 || nr >= WORK_SIZE || nc < 0 || nc >= WORK_SIZE) continue;
      const neighbor = nr * WORK_SIZE + nc;
      const neighborRegion = regionMap[neighbor];
      if (neighborRegion >= 0 && neighborRegion !== sourceIndex) {
        if (nextDistance < nearestDistance) {
          nearestDistance = nextDistance;
          candidates.clear();
        }
        if (nextDistance === nearestDistance) candidates.add(neighborRegion);
      } else if (neighborRegion < 0 && ink[neighbor] && !seen[neighbor]) {
        seen[neighbor] = 1;
        queue[tail] = neighbor;
        distance[tail] = nextDistance;
        tail++;
      }
    }
  };
  for (const cell of source) inspect(cell, 0);
  while (head < tail) {
    const cell = queue[head];
    const cellDistance = distance[head];
    head++;
    if (cellDistance > nearestDistance) break;
    inspect(cell, cellDistance + 1);
  }
  let largest = -1;
  for (const candidate of candidates) {
    if (candidate >= 0 && (largest < 0 || regions[candidate].length > regions[largest].length)) {
      largest = candidate;
    }
  }
  return largest;
}

function findLargestOtherRegion(regions: number[][], sourceIndex: number): number {
  let largest = -1;
  for (let i = 0; i < regions.length; i++) {
    if (i !== sourceIndex && (largest < 0 || regions[i].length > regions[largest].length)) largest = i;
  }
  return largest;
}

/** Render a white filled, transparent-outside crop for the piece tray. */
async function makePieceImage(
  mask: Uint8Array,
  minRow: number,
  maxRow: number,
  minCol: number,
  maxCol: number,
): Promise<string> {
  const width = Math.max(1, maxCol - minCol + 1);
  const height = Math.max(1, maxRow - minRow + 1);
  const rgba = new Uint8Array(width * height * 4);
  for (let row = minRow; row <= maxRow; row++) {
    for (let col = minCol; col <= maxCol; col++) {
      if (!mask[row * WORK_SIZE + col]) continue;
      const offset = ((row - minRow) * width + (col - minCol)) * 4;
      rgba[offset] = 255;
      rgba[offset + 1] = 255;
      rgba[offset + 2] = 255;
      rgba[offset + 3] = 255;
    }
  }
  const png = await sharp(Buffer.from(rgba), {
    raw: { width, height, channels: 4 },
  }).png().toBuffer();
  return `data:image/png;base64,${png.toString("base64")}`;
}

async function makeReferenceImage(imageBuffer: Buffer): Promise<string> {
  const png = await sharp(imageBuffer).png().toBuffer();
  return `data:image/png;base64,${png.toString("base64")}`;
}

/**
 * Moore-neighbor boundary tracing, normalized to the piece's local bounding box.
 * Enclosed components are 4-connected, so one outer contour is sufficient for
 * the editor while preserving concave outlines.
 */
function traceBoundary(
  mask: Uint8Array,
  minRow: number,
  maxRow: number,
  minCol: number,
  maxCol: number,
): Array<[number, number]> {
  let startRow = -1;
  let startCol = -1;
  for (let row = minRow; row <= maxRow && startRow < 0; row++) {
    for (let col = minCol; col <= maxCol; col++) {
      const index = row * WORK_SIZE + col;
      if (!mask[index]) continue;
      if (
        row === 0 || row === WORK_SIZE - 1 || col === 0 || col === WORK_SIZE - 1 ||
        !mask[index - WORK_SIZE] || !mask[index + WORK_SIZE] ||
        !mask[index - 1] || !mask[index + 1]
      ) {
        startRow = row;
        startCol = col;
        break;
      }
    }
  }
  if (startRow < 0) return [[0, 0], [1, 0], [1, 1], [0, 1]];

  const dirs: Array<[number, number]> = [
    [0, -1], [-1, -1], [-1, 0], [-1, 1],
    [0, 1], [1, 1], [1, 0], [1, -1],
  ];
  const inRegion = (row: number, col: number) =>
    row >= 0 && row < WORK_SIZE && col >= 0 && col < WORK_SIZE && mask[row * WORK_SIZE + col] === 1;
  const contour: Array<[number, number]> = [];
  let row = startRow;
  let col = startCol;
  let backRow = startRow;
  let backCol = startCol - 1;
  const maxSteps = (maxRow - minRow + 1) * (maxCol - minCol + 1) * 8 + 1024;
  for (let step = 0; step < maxSteps; step++) {
    contour.push([col, row]);
    let backDir = dirs.findIndex(([dr, dc]) => row + dr === backRow && col + dc === backCol);
    if (backDir < 0) backDir = 0;
    let found = false;
    for (let offset = 1; offset <= 8; offset++) {
      const dir = (backDir + offset) % 8;
      const nextRow = row + dirs[dir][0];
      const nextCol = col + dirs[dir][1];
      if (inRegion(nextRow, nextCol)) {
        backRow = row;
        backCol = col;
        row = nextRow;
        col = nextCol;
        found = true;
        break;
      }
    }
    if (!found || (row === startRow && col === startCol)) break;
  }
  if (contour.length < 3) return [[0, 0], [1, 0], [1, 1], [0, 1]];

  // Remove consecutive duplicate points and cap payload size without smoothing
  // (not smoothing guarantees the polygon never includes pixels outside mask).
  const deduped = contour.filter((point, index) => {
    const previous = contour[(index - 1 + contour.length) % contour.length];
    return point[0] !== previous[0] || point[1] !== previous[1];
  });
  const step = Math.max(1, Math.ceil(deduped.length / MAX_OUTLINE_POINTS));
  const sampled = deduped.filter((_, index) => index % step === 0);
  const width = Math.max(1, maxCol - minCol + 1);
  const height = Math.max(1, maxRow - minRow + 1);
  const result = sampled.map(([x, y]) => [
    Math.max(0, Math.min(1, (x - minCol) / width)),
    Math.max(0, Math.min(1, (y - minRow) / height)),
  ] as [number, number]);
  return result.length >= 3 ? result : [[0, 0], [1, 0], [1, 1], [0, 1]];
}
