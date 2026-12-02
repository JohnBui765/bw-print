// js/engine/geometry.js
//
// Points, matrices and boxes. PDF positions everything with 2 x 3 matrices
// written [a b c d e f]: a point (x, y) moves to (a·x + c·y + e, b·x + d·y + f).
// A "box" here is [x0, y0, x1, y1] with x0 <= x1 and y0 <= y1, in page space
// (the page's default coordinate system, where 1 unit = 1 point).

export const IDENTITY = Object.freeze([1, 0, 0, 1, 0, 0]);

// The matrix that applies `first`, then `second`.
// PDF's "cm" operator does: CTM = multiply(newMatrix, CTM).
export function multiply(first, second) {
  const [a1, b1, c1, d1, e1, f1] = first;
  const [a2, b2, c2, d2, e2, f2] = second;
  return [
    a1 * a2 + b1 * c2,
    a1 * b2 + b1 * d2,
    c1 * a2 + d1 * c2,
    c1 * b2 + d1 * d2,
    e1 * a2 + f1 * c2 + e2,
    e1 * b2 + f1 * d2 + f2,
  ];
}

export function invert(matrix) {
  const [a, b, c, d, e, f] = matrix;
  const determinant = a * d - b * c;
  if (Math.abs(determinant) < 1e-12) return [...IDENTITY];
  return [
    d / determinant,
    -b / determinant,
    -c / determinant,
    a / determinant,
    (c * f - d * e) / determinant,
    (b * e - a * f) / determinant,
  ];
}

export function transformPoint(matrix, x, y) {
  return [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]];
}

// How much a matrix scales lengths on average: used to turn a line width in
// user space into points on the page.
export function scaleOf(matrix) {
  return Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2])) || 1;
}

export function emptyBox() {
  return [Infinity, Infinity, -Infinity, -Infinity];
}

export function isEmptyBox(box) {
  return !box || box[0] > box[2] || box[1] > box[3];
}

export function addPoint(box, x, y) {
  if (x < box[0]) box[0] = x;
  if (y < box[1]) box[1] = y;
  if (x > box[2]) box[2] = x;
  if (y > box[3]) box[3] = y;
  return box;
}

export function transformBox(matrix, box) {
  const result = emptyBox();
  for (const [x, y] of [[box[0], box[1]], [box[2], box[1]], [box[0], box[3]], [box[2], box[3]]]) {
    const [px, py] = transformPoint(matrix, x, y);
    addPoint(result, px, py);
  }
  return result;
}

export function unionBox(first, second) {
  if (isEmptyBox(first)) return second ? [...second] : emptyBox();
  if (isEmptyBox(second)) return [...first];
  return [
    Math.min(first[0], second[0]),
    Math.min(first[1], second[1]),
    Math.max(first[2], second[2]),
    Math.max(first[3], second[3]),
  ];
}

export function intersectBox(first, second) {
  if (!first) return second ? [...second] : null;
  if (!second) return [...first];
  return [
    Math.max(first[0], second[0]),
    Math.max(first[1], second[1]),
    Math.min(first[2], second[2]),
    Math.min(first[3], second[3]),
  ];
}

export const boxWidth = (box) => Math.max(0, box[2] - box[0]);
export const boxHeight = (box) => Math.max(0, box[3] - box[1]);
export const boxArea = (box) => (isEmptyBox(box) ? 0 : boxWidth(box) * boxHeight(box));

export function boxCentre(box) {
  return [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
}

export function boxContainsPoint(box, x, y, margin = 0) {
  return x >= box[0] - margin && x <= box[2] + margin && y >= box[1] - margin && y <= box[3] + margin;
}


