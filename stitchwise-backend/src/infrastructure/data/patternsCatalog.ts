/**
 * Pattern Library catalog — one-off pattern purchases (no subscription required).
 *
 * The owner authors each pattern (PDF + image). The lead creates the Stripe
 * product + payment link per pattern and adds a CatalogPattern entry here.
 * Served publicly at GET /api/patterns (active entries only).
 */
export interface CatalogPattern {
  /** Stable slug/id, e.g. "sunflower-embroidery" */
  id: string;
  /** Pattern title shown on the card */
  title: string;
  /** One-line description */
  description: string;
  /** Display price, e.g. "$4.00" */
  priceLabel: string;
  /** Public URL of the preview image (square preferred) */
  imageUrl: string;
  /** Stripe hosted payment link created by the lead */
  paymentUrl: string;
  /** Optional small badge, e.g. "New" */
  badge?: string;
  /** Set false to hide without deleting */
  active: boolean;
}

export const PATTERNS_CATALOG: CatalogPattern[] = [
  {
    id: "rainbow-trout",
    title: "Rainbow Trout",
    description:
      "A lifelike rainbow trout in rich grays, tans and a salmon-rose belly. 100×100 stitches on 14ct fabric (~7.1×7.1 in), 13 DMC colors, ~9,950 stitches. Log in with your checkout email after purchase and the pattern appears in your Designer, ready to edit and export as a full pattern sheet with the DMC color key.",
    priceLabel: "$3.50",
    imageUrl: "/patterns/rainbow-trout-v2.png",
    paymentUrl: "https://buy.stripe.com/fZucN69DF3xih2K4B6ew800",
    badge: "New",
    active: true,
  },
  {
    id: "blank-stocking-template",
    title: "Blank Stocking Template",
    description:
      "A blank Christmas stocking outline ready for your own design — add names, initials or festive motifs. 112×112 stitches on 14ct fabric (~8.0×8.0 in), 7 DMC colors, ~12,540 stitches. Log in with your checkout email after purchase and the pattern appears in your Designer, ready to edit and export as a full pattern sheet with the DMC color key.",
    priceLabel: "$3.50",
    imageUrl: "/patterns/blank-stocking-template-v3.png",
    paymentUrl: "https://buy.stripe.com/eVq8wR2P33Wn4bxaFh9EI02",
    badge: "New",
    active: false,
  },
  {
    id: "rooster-collage",
    title: "Rooster",
    description:
      "A bold farmhouse rooster in rich reds, golds, teals and black — a collage quilting pattern. 94 cuttable pieces on a fabric base layer, ready to arrange, cut and assemble, with a numbered Piece Cutting Guide (6 per page) plus a full-page overview that exports as a PDF. Log in with your checkout email after purchase and the project appears in your Collage studio, ready to edit and cut. No subscription required.",
    priceLabel: "$4.50",
    imageUrl: "/patterns/rooster-collage.png",
    paymentUrl: "https://buy.stripe.com/eVq4gA1796JufYG9Vqew802",
    badge: "New",
    active: true,
  },
  {
    id: "cheshire-cat-collage",
    title: "Cheshire Cat Collage",
    description:
      "The Cheshire Cat as a collage quilting pattern — 26 cuttable pieces on a fabric base layer, ready to arrange, cut and assemble. Log in with your checkout email after purchase and the project appears in your Collage studio, ready to edit and cut. No subscription required.",
    priceLabel: "$4.50",
    imageUrl: "/patterns/cheshire-cat-collage.png",
    paymentUrl: "https://buy.stripe.com/28E9AU035gk45k27Niew805",
    badge: "New",
    active: true,
  },
  {
    id: "rainbow-trout-collage",
    title: "Rainbow Trout Collage",
    description:
      "The Rainbow Trout as a collage quilting pattern — 69 cuttable pieces on a fabric base layer, ready to arrange, cut and assemble. Log in with your checkout email after purchase and the project appears in your Collage studio, ready to edit and cut. No subscription required.",
    priceLabel: "$4.50",
    imageUrl: "/patterns/rainbow-trout-collage.png",
    paymentUrl: "https://buy.stripe.com/8x2eVe7vx0l65k2ffKew801",
    badge: "New",
    active: true,
  },
];
