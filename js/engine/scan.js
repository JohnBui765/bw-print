// js/engine/scan.js
//
// Clean-up for scanned and photographed pages: pages that are one big
// picture of paper rather than real text. A phone photo has shadows, uneven
// light and off-white paper; a scan has grey ink. Printing them as they are
// gives grey, blotchy copies. This module does what a scanner app's "B&W"
// filter does:
//   1. estimate how bright the paper is in each small region of the page
//      (the paper is the brightest thing in any region that has text in it);
//   2. divide every pixel by that local paper brightness, so shadows and the
//      paper's tint disappear and the paper becomes pure white everywhere;
//   3. measure how dark this page's ink is (faint pencil and black print
//      differ), put the threshold between ink and paper, and make every
//      pixel darker than it black and the rest white (the Lighter <-> Darker
//      slider moves the threshold towards the ink or towards the paper);
//   4. remove lone specks, and work at 300 dpi or more so letters stay smooth.
// The result is a 1-bit image (each pixel black or white), which prints
// crisply on a laser printer and makes small files. The Greyscale filter
// does steps 1 and 2 too, then keeps greys (for pictures on the page) but
// darkens the ink and whitens the paper with a "levels" curve.

import { boxArea, boxHeight, boxWidth } from './geometry.js';

const SCAN = Object.freeze({
  minImageShare: 0.5, // the page's pictures cover at least half of it...
  maxTextShare: 0.02, // ...and visible real text covers less than 2%
  minPictureShare: 0.1, // only pictures covering 10% of the page or more are cleaned
  targetDpi: 300, // work at least at this resolution (smoother letters)...
  maxUpscale: 2, // ...but never enlarge more than twice
  maxDpi: 600, // above this, shrink (saves memory and time)
  maxPixels: 36e6, // never produce more pixels than this per picture
  regionInches: 0.12, // size of the regions whose paper brightness is measured
  minPaperShare: 0.5, // dark areas never count as darker paper than half the page's paper
  inkPercentile: 0.01, // the darkest 1% of a page is taken as its ink...
  maxInk: 0.6, // ...but ink is never assumed lighter than 60% of the paper
  thresholdLight: 0.3, // threshold position between ink (0) and paper (1) at "Lighter"...
  thresholdDark: 0.75, // ...and at "Darker"
  greyBlackLight: 0, // Greyscale: where black starts, between ink (0) and paper (1)...
  greyBlackDark: 0.2,
  greyWhiteLight: 0.92, // ...and where white starts, as a fraction of the paper
  greyWhiteDark: 0.85,
  cacheBudget: 200e6, // bytes of decoded pictures the app may keep for the slider
});

export { SCAN };

// ---------------------------------------------------------------- which pages

// A page is a scan when pictures cover most of it and it has almost no
// visible real text (an invisible OCR text layer doesn't count).
export function scanPictures(records, pageBox) {
  const pageArea = boxArea(pageBox) || 1;
  const pictures = records.filter((record) => record.kind === 'image' && !record.isMask && !record.inline);
  const pictureArea = pictures.reduce((sum, record) => sum + Math.min(record.area, pageArea), 0);
  const textArea = records
    .filter((record) => record.kind === 'text' && !record.invisibleText)
    .reduce((sum, record) => sum + record.area, 0);
  if (pictureArea < SCAN.minImageShare * pageArea || textArea > SCAN.maxTextShare * pageArea) return [];
  return pictures.filter((record) => record.area >= SCAN.minPictureShare * pageArea && record.ref);
}

// ---------------------------------------------------------------- the clean-up

const clamp01 = (value) => Math.min(1, Math.max(0, value));

// The threshold (as a fraction of the local paper brightness) for a page whose
// ink is `ink` (same scale) and a darkness setting from 0 (lighter) to 1 (darker).
export function thresholdFor(darkness, ink = 0.3) {
  const position = SCAN.thresholdLight + clamp01(darkness) * (SCAN.thresholdDark - SCAN.thresholdLight);
  return ink + (1 - ink) * position;
}

// How dark the page's ink is, relative to the paper: the darkest 1% of the
// pixels (measured on a sample of them, with a 256-step histogram).
export function inkLevel(image, paper) {
  const histogram = new Uint32Array(256);
  let count = 0;
  for (let y = 0; y < image.height; y += 3) {
    for (let x = 0; x < image.width; x += 3) {
      const relative = image.luma[y * image.width + x] / sampleGrid(paper, x, y);
      histogram[Math.min(255, Math.round(relative * 255))] += 1;
      count += 1;
    }
  }
  const wanted = SCAN.inkPercentile * count;
  let seen = 0;
  for (let level = 0; level < 256; level += 1) {
    seen += histogram[level];
    if (seen >= wanted) return Math.min(SCAN.maxInk, level / 255);
  }
  return SCAN.maxInk;
}

// How much to enlarge (or shrink) a picture shown at `dpi` dots per inch.
export function scaleFor(width, height, dpi) {
  let scale = 1;
  if (dpi < SCAN.targetDpi) scale = Math.min(SCAN.maxUpscale, SCAN.targetDpi / Math.max(dpi, 1));
  else if (dpi > SCAN.maxDpi) scale = SCAN.maxDpi / dpi;
  const pixels = width * height * scale * scale;
  if (pixels > SCAN.maxPixels) scale *= Math.sqrt(SCAN.maxPixels / pixels);
  return scale;
}

// Cleans one picture. `image` is { width, height, luma } from decode.js;
// `dpi` is its resolution on the page. Returns { width, height, bits } where
// `bits` holds one bit per pixel, rows padded to whole bytes, 1 = white.
export function cleanScan(image, dpi, darkness) {
  const scale = scaleFor(image.width, image.height, dpi);
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const paper = paperMap(image, dpi);
  const threshold = thresholdFor(darkness, inkLevel(image, paper));
  const black = new Uint8Array(width * height);

  for (let y = 0; y < height; y += 1) {
    const sourceY = (y + 0.5) / scale - 0.5;
    for (let x = 0; x < width; x += 1) {
      const sourceX = (x + 0.5) / scale - 0.5;
      const value = sample(image.luma, image.width, image.height, sourceX, sourceY);
      const local = sampleGrid(paper, sourceX, sourceY);
      if (value < threshold * local) black[y * width + x] = 1;
    }
  }
  removeSpecks(black, width, height);
  return { width, height, bits: packBits(black, width, height) };
}

// Greyscale clean-up: the same paper correction, then levels instead of a
// threshold. Works at the picture's own resolution. Returns { width, height,
// grey } with one byte per pixel (0 black, 255 white).
export function cleanScanGrey(image, dpi, darkness) {
  const { width, height, luma } = image;
  const paper = paperMap(image, dpi);
  const amount = clamp01(darkness);
  const ink = inkLevel(image, paper);
  // The page's ink (and a little more, towards "Darker") becomes black; the
  // paper (and light marks near it) becomes white; greys in between are kept.
  const black = ink + (1 - ink) * (SCAN.greyBlackLight + amount * (SCAN.greyBlackDark - SCAN.greyBlackLight));
  const white = SCAN.greyWhiteLight + amount * (SCAN.greyWhiteDark - SCAN.greyWhiteLight);
  const grey = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const relative = luma[y * width + x] / sampleGrid(paper, x, y);
      const level = Math.min(1, Math.max(0, (relative - black) / (white - black)));
      grey[y * width + x] = Math.round(level * 255);
    }
  }
  return { width, height, grey };
}

// Applies the PNG "Up" filter to every row (each byte minus the one above),
// which makes clean scans compress much better. The PDF says so with
// /DecodeParms << /Predictor 12 >>.
export function pngUpRows(grey, width, height) {
  const out = new Uint8Array(height * (width + 1));
  for (let y = 0; y < height; y += 1) {
    out[y * (width + 1)] = 2;
    for (let x = 0; x < width; x += 1) {
      const above = y > 0 ? grey[(y - 1) * width + x] : 0;
      out[y * (width + 1) + 1 + x] = (grey[y * width + x] - above) & 0xff;
    }
  }
  return out;
}

// The paper's brightness, measured in small square regions: a coarse grid
// with { columns, rows, size (pixels per region), values }.
export function paperMap(image, dpi) {
  const { width, height, luma } = image;
  const size = Math.max(6, Math.round(dpi * SCAN.regionInches));
  const columns = Math.ceil(width / size);
  const rows = Math.ceil(height / size);

  // 1. The brightest spot in each region (pairs of pixels are averaged so a
  //    single bright speck doesn't count).
  const brightest = new Float32Array(columns * rows);
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      let best = 0;
      const yEnd = Math.min(height, (row + 1) * size);
      const xEnd = Math.min(width, (column + 1) * size) - 1;
      for (let y = row * size; y < yEnd; y += 1) {
        const offset = y * width;
        for (let x = column * size; x < xEnd; x += 2) {
          const pair = (luma[offset + x] + luma[offset + x + 1]) / 2;
          if (pair > best) best = pair;
        }
      }
      brightest[row * columns + column] = best;
    }
  }

  // 2. A region full of ink (a dark photo, a thick black bar) has no paper in
  //    it: take the brightest of its neighbours instead, then smooth.
  const spread = neighbourhood(brightest, columns, rows, Math.max);
  const smooth = neighbourhood(spread, columns, rows, null);

  // 3. Big dark areas must not count as dim paper: keep at least half of the
  //    page's typical paper brightness.
  const typical = percentile(brightest, 0.9);
  const floor = Math.max(1, SCAN.minPaperShare * typical);
  for (let index = 0; index < smooth.length; index += 1) smooth[index] = Math.max(smooth[index], floor);
  return { columns, rows, size, values: smooth };
}

// Each cell becomes the maximum (combine = Math.max) or the average
// (combine = null) of itself and its eight neighbours.
function neighbourhood(values, columns, rows, combine) {
  const out = new Float32Array(values.length);
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      let result = 0;
      let count = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const r = row + dy;
          const c = column + dx;
          if (r < 0 || c < 0 || r >= rows || c >= columns) continue;
          const value = values[r * columns + c];
          result = combine ? combine(result, value) : result + value;
          count += 1;
        }
      }
      out[row * columns + column] = combine ? result : result / count;
    }
  }
  return out;
}

function percentile(values, fraction) {
  const sorted = Float32Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))] || 255;
}

// Brightness at a fractional pixel position (bilinear interpolation).
function sample(luma, width, height, x, y) {
  const x0 = Math.max(0, Math.min(width - 1, Math.floor(x)));
  const y0 = Math.max(0, Math.min(height - 1, Math.floor(y)));
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const fx = Math.max(0, Math.min(1, x - x0));
  const fy = Math.max(0, Math.min(1, y - y0));
  const top = luma[y0 * width + x0] * (1 - fx) + luma[y0 * width + x1] * fx;
  const bottom = luma[y1 * width + x0] * (1 - fx) + luma[y1 * width + x1] * fx;
  return top * (1 - fy) + bottom * fy;
}

// Paper brightness at a pixel position, interpolated between region centres.
function sampleGrid(grid, x, y) {
  const gx = Math.max(0, Math.min(grid.columns - 1, x / grid.size - 0.5));
  const gy = Math.max(0, Math.min(grid.rows - 1, y / grid.size - 0.5));
  const c0 = Math.floor(gx);
  const r0 = Math.floor(gy);
  const c1 = Math.min(grid.columns - 1, c0 + 1);
  const r1 = Math.min(grid.rows - 1, r0 + 1);
  const fx = gx - c0;
  const fy = gy - r0;
  const values = grid.values;
  const top = values[r0 * grid.columns + c0] * (1 - fx) + values[r0 * grid.columns + c1] * fx;
  const bottom = values[r1 * grid.columns + c0] * (1 - fx) + values[r1 * grid.columns + c1] * fx;
  return top * (1 - fy) + bottom * fy;
}

// A black pixel with no black neighbour is a speck of dust or noise.
function removeSpecks(black, width, height) {
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = y * width + x;
      if (!black[index]) continue;
      const neighbours = black[index - width - 1] + black[index - width] + black[index - width + 1]
        + black[index - 1] + black[index + 1]
        + black[index + width - 1] + black[index + width] + black[index + width + 1];
      if (neighbours === 0) black[index] = 0;
    }
  }
}

// Packs one byte per pixel (1 = black) into PDF's 1-bit rows (1 = white).
export function packBits(black, width, height) {
  const rowBytes = Math.ceil(width / 8);
  const bits = new Uint8Array(rowBytes * height).fill(0xff);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (black[y * width + x]) bits[y * rowBytes + (x >> 3)] &= ~(0x80 >> (x & 7));
    }
  }
  return bits;
}

// The resolution a picture is shown at on the page, in dots per inch. A
// picture drawn turned by 90 degrees has its sides swapped, so the side that
// matches the picture's shape is used. The lower of the two directions counts.
export function dpiOf(record, image) {
  const boxWidthInches = boxWidth(record.box) / 72;
  const boxHeightInches = boxHeight(record.box) / 72;
  if (boxWidthInches <= 0 || boxHeightInches <= 0) return 150;
  const pictureShape = image.width / image.height;
  const straight = Math.abs(Math.log(pictureShape / (boxWidthInches / boxHeightInches)));
  const turned = Math.abs(Math.log(pictureShape / (boxHeightInches / boxWidthInches)));
  const [across, down] = straight <= turned ? [boxWidthInches, boxHeightInches] : [boxHeightInches, boxWidthInches];
  return Math.min(image.width / across, image.height / down);
}
