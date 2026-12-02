// js/engine/config.js
//
// Every number the engine uses to make a decision lives here, so tuning the
// engine against real lessons means editing this one file. Sizes are in PDF
// points (1 pt = 1/72 inch); colour levels run from 0 (black) to 1 (white)
// unless a name says "darkness", where 0 is white and 1 is black.

// The user's settings (Settings panel, saved in localStorage as bwprint:settings).
export const DEFAULT_SETTINGS = Object.freeze({
  preset: 'photocopy', // 'photocopy' (Photocopy-safe) or 'greyscale' (Greyscale only)
  textDarkness: 0.7, // Greyscale only: text lighter than 60% black becomes this dark
  minLineWidth: 0.5, // thinnest line we let through, in points
  emphasis: 'bold', // how formerly coloured text stands out: 'bold', 'underline' or 'off'
  imageContrast: 0.3, // 0 = plain greyscale, 1 = strong S-curve (photos in digital pages)
  scanDarkness: 0.5, // scanned and photographed pages: 0 = lighter, 1 = darker ink ("Lighter <-> Darker")
  fallbackDpi: 300, // resolution of the raster fallback (M4)
});

export const PRESETS = Object.freeze(['photocopy', 'greyscale']);
export const EMPHASIS_MODES = Object.freeze(['bold', 'underline', 'off']);

// Colour tests.
export const COLOUR = Object.freeze({
  greyChroma: 0.04, // max(r,g,b) - min(r,g,b) at or below this counts as grey
  whiteLevel: 0.99, // a grey this light (or lighter) counts as white
  lightTextDarkness: 0.6, // text lighter than 60% black is "too light"...
  readableContrast: 0.5, // ...unless its background is at least this much darker
  invisibleAlpha: 0.02, // fills this transparent are ignored
});

// Role decisions (see roles.js for the order they are applied in).
export const ROLES = Object.freeze({
  lineMaxThickness: 2, // a shape thinner than this...
  lineMinAspect: 6, // ...and at least this many times longer is a line
  barMaxThickness: 6, // a thicker bar (an accent border, a progress bar)...
  barMinAspect: 10, // ...counts as a line when it is at least this many times longer
  highlightMinAspect: 1.5, // highlights are wider than tall (round badges are not highlights)
  headingSizeRatio: 1.15, // text at least this much larger than the body text is a heading
  boxTextAreaShare: 0.015, // a fill with text on it and more than 1.5% of the page is a box
  boxWideShare: 0.4, // a rectangle wider (or taller) than 40% of the page is a box
  boxAreaShare: 0.03, // a rectangle covering more than 3% of the page is a box
  markMaxArea: 150, // shapes smaller than this (pt²) are marks: icons, bullets, badges
  highlightMaxLineHeights: 2.2, // a highlight is at most this many text heights tall
  highlightMaxPadding: 12, // and hugs its text within this many points on each side
  stripeMinRows: 3, // table stripes: at least this many same-coloured rows...
  stripeAlignTolerance: 1.5, // ...with the same left and right edges (pt)
  stripeMaxHeight: 40, // ...and no taller than a table row
  swatchMinSide: 3, // legend swatches are small, nearly square fills
  swatchMaxSide: 24,
  swatchMaxAspect: 2.5,
});

// What the rules draw.
export const STYLE = Object.freeze({
  boxBorderWidth: 0.6, // border added round boxes, bands and gradients
  chartOutlineWidth: 0.5, // outline round chart fills
  markOutlineWidth: 0.5, // outline round marks that have text on them
  chartGreyLightest: 0.95, // until M3 adds patterns, chart fills become light greys
  chartGreyDarkest: 0.6, // in this range (0 = black, 1 = white)
  fauxBoldWidth: 0.3, // stroke added to emphasised text
  underlineWidth: 0.5,
});

// The audit of every output (js/check/audit.js).
export const AUDIT = Object.freeze({
  minLineWidth: 0.5,
  lineWidthTolerance: 0.01,
  darkAreaDarkness: 0.5, // a fill darker than 50% grey...
  darkAreaShare: 0.04, // ...covering more than 4% of the page is flagged
  lightTextDarkness: 0.6,
});
