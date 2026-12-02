import { describe, expect, it } from "@jest/globals";
import sharp from "sharp";
import { traceColoringPageIntoPieces } from "../infrastructure/services/coloringPageTracing";

async function makeLineArt(): Promise<Buffer> {
  const svg = Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
      <rect width="512" height="512" fill="white" />
      <rect x="80" y="90" width="150" height="180" rx="16" fill="white" stroke="black" stroke-width="8" />
      <circle cx="360" cy="250" r="100" fill="white" stroke="black" stroke-width="8" />
      <circle cx="360" cy="250" r="18" fill="white" stroke="black" stroke-width="8" />
    </svg>
  `);
  return sharp(svg).png().toBuffer();
}

/** A large outlined region with many impractical specks and one real eye-sized feature. */
async function makeSpeckFixture(): Promise<Buffer> {
  const specks: string[] = [];
  for (let row = 0; row < 12; row++) {
    for (let col = 0; col < 16; col++) {
      const cx = 60 + col * 25;
      const cy = 65 + row * 30;
      specks.push(`<circle cx="${cx}" cy="${cy}" r="3" fill="white" stroke="black" stroke-width="3" />`);
    }
  }
  const svg = Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
      <rect width="512" height="512" fill="white" />
      <rect x="32" y="32" width="448" height="448" fill="white" stroke="black" stroke-width="8" />
      ${specks.join("\n      ")}
      <circle cx="430" cy="430" r="16" fill="white" stroke="black" stroke-width="4" />
    </svg>
  `);
  return sharp(svg).png().toBuffer();
}

/**
 * One enormous open enclosed region: a ~464×464 white body inside a 512×512
 * page, with impractical specks inside it. A per-pixel recursive flood fill
 * runs about 200,000 frames deep on this shape and throws a stack overflow.
 */
async function makeHugeBodyFixture(): Promise<Buffer> {
  const specks: string[] = [];
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const cx = 70 + col * 50;
      const cy = 70 + row * 50;
      specks.push(`<circle cx="${cx}" cy="${cy}" r="3" fill="white" stroke="black" stroke-width="3" />`);
    }
  }
  const svg = Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
      <rect width="512" height="512" fill="white" />
      <rect x="24" y="24" width="464" height="464" fill="white" stroke="black" stroke-width="8" />
      ${specks.join("\n      ")}
      <circle cx="430" cy="430" r="16" fill="white" stroke="black" stroke-width="4" />
    </svg>
  `);
  return sharp(svg).png().toBuffer();
}

/**
 * A phone-style colouring page exported with a transparent background: the ink
 * is opaque black and everything else is fully transparent. A grayscale read of
 * this upload interleaves grey and alpha bytes, and the transparent area reads
 * as black, so it used to trace into thin strips instead of cut pieces.
 */
async function makeTransparentBackgroundFixture(): Promise<Buffer> {
  const svg = Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">
      <rect x="60" y="60" width="200" height="220" fill="none" stroke="black" stroke-width="6" />
      <circle cx="420" cy="300" r="110" fill="none" stroke="black" stroke-width="6" />
      <circle cx="420" cy="300" r="20" fill="none" stroke="black" stroke-width="6" />
    </svg>
  `);
  return sharp(svg).png().toBuffer();
}

/** 120 meaningful regions exercise the final cap without tiny-region merging. */
async function makePieceCapFixture(): Promise<Buffer> {
  const regions: string[] = [];
  for (let row = 0; row < 10; row++) {
    for (let col = 0; col < 12; col++) {
      const cx = 60 + col * 36;
      const cy = 70 + row * 40;
      regions.push(`<circle cx="${cx}" cy="${cy}" r="8" fill="white" stroke="black" stroke-width="3" />`);
    }
  }
  const svg = Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
      <rect width="512" height="512" fill="white" />
      <rect x="32" y="32" width="448" height="448" fill="white" stroke="black" stroke-width="8" />
      ${regions.join("\n      ")}
    </svg>
  `);
  return sharp(svg).png().toBuffer();
}

describe("coloring-page line tracing", () => {
  // The first trace in a worker pays for sharp/libvips start-up as well as the
  // work itself, which has always put this case near the 5 s default on a
  // loaded machine. Give it room rather than let a warm-up look like a failure.
  it("returns enclosed pieces, including an interior feature, without the border background", async () => {
    const result = await traceColoringPageIntoPieces(await makeLineArt());

    // Rectangle, circle interior, and the small enclosed circle are separate
    // white cells. The page background is reachable from the image border.
    expect(result.pieces).toHaveLength(3);
    expect(result.referenceImage).toMatch(/^data:image\/png;base64,/);
    for (const piece of result.pieces) {
      expect(piece.color).toBe("#f8f8f8");
      expect(piece.outline.length).toBeGreaterThanOrEqual(3);
      expect(piece.bounds.x).toBeGreaterThanOrEqual(0);
      expect(piece.bounds.y).toBeGreaterThanOrEqual(0);
      expect(piece.bounds.x + piece.bounds.width).toBeLessThanOrEqual(1);
      expect(piece.bounds.y + piece.bounds.height).toBeLessThanOrEqual(1);

      const png = Buffer.from(piece.image.split(",")[1], "base64");
      const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      let opaque = 0;
      for (let i = 0; i < info.width * info.height; i++) {
        if (data[i * 4 + 3] > 0) {
          opaque++;
          expect(data[i * 4]).toBe(255);
          expect(data[i * 4 + 1]).toBe(255);
          expect(data[i * 4 + 2]).toBe(255);
        }
      }
      expect(opaque).toBeGreaterThanOrEqual(3);
    }
  }, 30000);

  it("returns no pieces for a plain white page", async () => {
    const white = await sharp({
      create: { width: 128, height: 128, channels: 3, background: "white" },
    }).png().toBuffer();
    const result = await traceColoringPageIntoPieces(white);
    expect(result.pieces).toHaveLength(0);
  });

  it("returns no traced pieces for a full-color image so callers can use segmentation fallback", async () => {
    const color = await sharp({
      create: { width: 128, height: 128, channels: 3, background: { r: 230, g: 80, b: 40 } },
    }).png().toBuffer();
    const result = await traceColoringPageIntoPieces(color);
    expect(result.pieces).toHaveLength(0);
    expect(result.referenceImage).toMatch(/^data:image\/png;base64,/);
  });

  it("merges tiny enclosed specks into their surrounding shape but keeps a real eye-sized region", async () => {
    const result = await traceColoringPageIntoPieces(await makeSpeckFixture());

    // Before the merge floor this fixture produced 194 regions (one body,
    // 192 specks, and one eye). The cuttable floor reduces that to body + eye.
    expect(result.pieces).toHaveLength(2);
    const eye = result.pieces.find((piece) => piece.bounds.width < 0.1);
    expect(eye).toBeDefined();
    expect(eye!.bounds.width * eye!.bounds.height).toBeGreaterThan(0.001);
  });

  it("traces one huge open enclosed region instead of blowing the stack", async () => {
    const result = await traceColoringPageIntoPieces(await makeHugeBodyFixture());

    // Regression guard: a recursive flood fill over this ~464×464 body threw
    // "Maximum call stack size exceeded" before the walk became iterative.
    expect(result.pieces.length).toBeGreaterThan(0);
    const body = result.pieces.reduce((largest, piece) =>
      piece.bounds.width * piece.bounds.height > largest.bounds.width * largest.bounds.height
        ? piece
        : largest,
    );
    expect(body.bounds.width).toBeGreaterThan(0.8);
    expect(body.bounds.height).toBeGreaterThan(0.8);
  });

  it("caps patterns at 100 pieces by merging the smallest neighboring regions", async () => {
    const result = await traceColoringPageIntoPieces(await makePieceCapFixture());
    expect(result.pieces.length).toBeLessThanOrEqual(100);
  });

  it("traces a transparent-background upload into enclosed pieces, not thin strips", async () => {
    const result = await traceColoringPageIntoPieces(await makeTransparentBackgroundFixture());

    // Rectangle interior, circle interior, and the small enclosed circle. The
    // transparent page stays background because it is reachable from the edge.
    expect(result.pieces).toHaveLength(3);

    // Both bodies keep their real proportions; the interleaved grey/alpha read
    // used to break the page into full-height slivers instead.
    const chunky = result.pieces.filter(
      (piece) => piece.bounds.width > 0.3 && piece.bounds.height > 0.3,
    );
    expect(chunky).toHaveLength(2);
    for (const piece of result.pieces) {
      expect(piece.bounds.width).toBeLessThan(0.7);
      expect(piece.bounds.height).toBeLessThan(0.7);
    }

    // The rectangle sits in the top-left quadrant, the circle on the right.
    expect(result.pieces.some((piece) => piece.bounds.x < 0.2 && piece.bounds.y < 0.2)).toBe(true);
    expect(result.pieces.some((piece) => piece.bounds.x > 0.5)).toBe(true);
  });

  it("keeps art at the edge of a non-square upload instead of cropping it away", async () => {
    const wide = await sharp(
      Buffer.from(`
        <svg xmlns="http://www.w3.org/2000/svg" width="900" height="300" viewBox="0 0 900 300">
          <rect width="900" height="300" fill="white" />
          <circle cx="790" cy="150" r="70" fill="white" stroke="black" stroke-width="8" />
        </svg>
      `),
    ).png().toBuffer();

    const result = await traceColoringPageIntoPieces(wide);

    // A centred 512×512 cover crop dropped this circle entirely.
    expect(result.pieces).toHaveLength(1);
    expect(result.pieces[0].bounds.x).toBeGreaterThan(0.7);
  });
});
