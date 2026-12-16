/**
 * The "your pattern is ready" note (fulfillment v3).
 *
 * Sent once per fulfilled PatternPurchase, after the pattern has actually landed
 * in the buyer's account, so the link always opens something real. The copy is
 * kept here rather than inline in the grant path so it can be read, corrected
 * and tested on its own.
 *
 * Rules this copy follows:
 *  - no "AI" anywhere in customer-facing copy (owner rule since b173);
 *  - the link is the live shop's Pattern Library, on www — the bare domain does
 *    not resolve;
 *  - what the buyer makes is theirs; the pattern file is not (matches /terms).
 */

/** Where a buyer's purchased patterns are listed. Always www. */
export const PATTERN_LIBRARY_URL = "https://www.stitchwisestudio.com/app/#/patterns";

export interface PatternReadyEmail {
  subject: string;
  text: string;
}

/**
 * Build the subject and plain-text body for one purchase.
 *
 * `patternName` is the name of the pattern that was granted (for example
 * "Rainbow Trout Collage"). An empty name falls back to a neutral phrase so the
 * message never reads `"your pattern" is ready` with a blank hole in it.
 */
export function patternReadyEmail(input: {
  patternName: string;
  email: string;
  libraryUrl?: string;
}): PatternReadyEmail {
  const name = input.patternName.trim() || "your pattern";
  const url = input.libraryUrl ?? PATTERN_LIBRARY_URL;

  return {
    subject: `Your pattern is ready: ${name}`,
    text: [
      "Hi,",
      "",
      `Thank you for your purchase. "${name}" is now in your StitchWise Studio account.`,
      "",
      "Open it here:",
      url,
      "",
      `Sign in with this email address (${input.email}) and the pattern will be waiting for you — on your phone, tablet or computer.`,
      "",
      "Save it to your account, open it in the Designer, and take it to your machine. If you get stuck, reply to this message and we will help.",
      "",
      "What you make with it is yours.",
      "",
      "Stitch by stitch,",
      "StitchWise Studio",
    ].join("\n"),
  };
}
