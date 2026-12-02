// js/engine/paths.js
//
// A path is the outline a PDF fills or strokes: moves, straight lines,
// Bézier curves and closings. This module records a path as the content
// stream builds it, then describes its shape in page space, which the role
// rules need: is it a rectangle, a rounded rectangle, a pie wedge? How thick
// and how long is it?

import { addPoint, emptyBox, transformPoint } from './geometry.js';
import { operation } from './tokenizer.js';

export function newPath() {
  return { commands: [], current: null, start: null };
}

// Adds one path-construction operation (m, l, c, v, y, h, re) to `path`.
export function addToPath(path, op, operands) {
  const n = operands;
  switch (op) {
    case 'm':
      path.commands.push({ type: 'M', points: [[n[0], n[1]]] });
      path.current = [n[0], n[1]];
      path.start = [n[0], n[1]];
      break;
    case 'l':
      ensureStart(path);
      path.commands.push({ type: 'L', points: [[n[0], n[1]]] });
      path.current = [n[0], n[1]];
      break;
    case 'c':
      ensureStart(path);
      path.commands.push({ type: 'C', points: [[n[0], n[1]], [n[2], n[3]], [n[4], n[5]]] });
      path.current = [n[4], n[5]];
      break;
    case 'v': // first control point is the current point
      ensureStart(path);
      path.commands.push({ type: 'C', points: [[...path.current], [n[0], n[1]], [n[2], n[3]]] });
      path.current = [n[2], n[3]];
      break;
    case 'y': // second control point is the end point
      ensureStart(path);
      path.commands.push({ type: 'C', points: [[n[0], n[1]], [n[2], n[3]], [n[2], n[3]]] });
      path.current = [n[2], n[3]];
      break;
    case 'h':
      if (path.start) {
        path.commands.push({ type: 'Z', points: [] });
        path.current = [...path.start];
      }
      break;
    case 're': {
      const [x, y, width, height] = n;
      path.commands.push(
        { type: 'M', points: [[x, y]] },
        { type: 'L', points: [[x + width, y]] },
        { type: 'L', points: [[x + width, y + height]] },
        { type: 'L', points: [[x, y + height]] },
        { type: 'Z', points: [] },
      );
      path.current = [x, y];
      path.start = [x, y];
      break;
    }
    default:
      break;
  }
}

function ensureStart(path) {
  if (!path.current) {
    path.commands.push({ type: 'M', points: [[0, 0]] });
    path.current = [0, 0];
    path.start = [0, 0];
  }
}

export const PATH_OPERATORS = new Set(['m', 'l', 'c', 'v', 'y', 'h', 're']);

// ---------------------------------------------------------------- shape analysis

const TOLERANCE = 0.5; // points

function distance([x1, y1], [x2, y2]) {
  return Math.hypot(x2 - x1, y2 - y1);
}

// Splits page-space commands into subpaths of segments.
function subpathsOf(commands, matrix, closeAll) {
  const subpaths = [];
  let current = null;
  const toPage = ([x, y]) => transformPoint(matrix, x, y);
  for (const command of commands) {
    if (command.type === 'M') {
      current = { start: toPage(command.points[0]), last: toPage(command.points[0]), segments: [], closed: false };
      subpaths.push(current);
    } else if (command.type === 'L') {
      const end = toPage(command.points[0]);
      if (distance(current.last, end) > 1e-6) current.segments.push({ type: 'line', from: current.last, to: end });
      current.last = end;
    } else if (command.type === 'C') {
      const points = command.points.map(toPage);
      current.segments.push({ type: 'curve', from: current.last, to: points[2], controls: [points[0], points[1]] });
      current.last = points[2];
    } else if (command.type === 'Z' && current) {
      current.closed = true;
      closeSubpath(current);
    }
  }
  if (closeAll) {
    for (const subpath of subpaths) {
      subpath.closed = true;
      closeSubpath(subpath);
    }
  }
  return subpaths.filter((subpath) => subpath.segments.length > 0);
}

function closeSubpath(subpath) {
  if (subpath.closedSegmentAdded) return;
  subpath.closedSegmentAdded = true;
  if (distance(subpath.last, subpath.start) > 1e-6) {
    subpath.segments.push({ type: 'line', from: subpath.last, to: subpath.start, closing: true });
    subpath.last = subpath.start;
  }
}

// Describes the shape of a path in page space. `filled` paths are closed
// implicitly, as PDF fills always are.
export function analysePath(path, matrix, filled) {
  const box = emptyBox();
  const pagePoints = [];
  for (const command of path.commands) {
    for (const point of command.points) {
      const [x, y] = transformPoint(matrix, point[0], point[1]);
      addPoint(box, x, y);
    }
  }
  const subpaths = subpathsOf(path.commands, matrix, filled);
  let lines = 0;
  let curves = 0;
  for (const subpath of subpaths) {
    for (const segment of subpath.segments) {
      if (segment.type === 'line') lines += 1;
      else curves += 1;
    }
    pagePoints.push(subpath.start, ...subpath.segments.map((segment) => segment.to));
  }

  const width = Math.max(0, box[2] - box[0]);
  const height = Math.max(0, box[3] - box[1]);
  const shape = {
    box,
    subpaths: subpaths.length,
    lines,
    curves,
    closed: subpaths.length > 0 && subpaths.every((subpath) => subpath.closed),
    isRectangle: false,
    isRoundedRectangle: false,
    isWedge: false,
    thickness: Math.min(width, height),
    length: Math.max(width, height),
    vertices: subpaths.length === 1 ? pagePoints : [],
  };

  if (subpaths.length === 1) {
    const [subpath] = subpaths;
    const rectangle = rectangleSides(subpath);
    if (rectangle) {
      shape.isRectangle = true;
      shape.thickness = Math.min(...rectangle);
      shape.length = Math.max(...rectangle);
    } else if (isRoundedRectangle(subpath, box)) {
      shape.isRoundedRectangle = true;
    } else if (subpath.closed && curves >= 1 && lines >= 1 && lines <= 2) {
      shape.isWedge = true;
    }
  } else if (subpaths.length > 1 && subpaths.every((subpath) => rectangleSides(subpath))) {
    // Several rectangles in one fill (Chrome draws table rules this way): use the thinnest.
    const sides = subpaths.map((subpath) => rectangleSides(subpath));
    shape.isRectangle = true;
    shape.thickness = Math.min(...sides.map((pair) => Math.min(...pair)));
    shape.length = Math.max(...sides.map((pair) => Math.max(...pair)));
    shape.multipleRectangles = true;
  }
  return shape;
}

// Returns [side1, side2] if the subpath is a closed four-sided shape with right angles.
function rectangleSides(subpath) {
  if (!subpath.closed) return null;
  const segments = subpath.segments.filter((segment) => distance(segment.from, segment.to) > 1e-6);
  if (segments.length !== 4 || segments.some((segment) => segment.type !== 'line')) return null;
  for (let index = 0; index < 4; index += 1) {
    const a = segments[index];
    const b = segments[(index + 1) % 4];
    const ax = a.to[0] - a.from[0];
    const ay = a.to[1] - a.from[1];
    const bx = b.to[0] - b.from[0];
    const by = b.to[1] - b.from[1];
    const lengths = Math.hypot(ax, ay) * Math.hypot(bx, by);
    if (lengths === 0 || Math.abs(ax * bx + ay * by) / lengths > 0.02) return null;
  }
  return [distance(segments[0].from, segments[0].to), distance(segments[1].from, segments[1].to)];
}

// A rounded rectangle: curves at the corners, straight edges lying on the
// sides of its bounding box (on three or four sides, or on two opposite ones
// for a "pill").
function isRoundedRectangle(subpath, box) {
  const lines = subpath.segments.filter((segment) => segment.type === 'line');
  const curves = subpath.segments.length - lines.length;
  if (!subpath.closed || curves < 2 || curves > 8 || lines.length < 2) return false;
  const sides = new Set();
  for (const line of lines) {
    const side = boxSideOf(line, box);
    if (!side) return false;
    sides.add(side);
  }
  if (sides.size >= 3) return true;
  return sides.size === 2 && ((sides.has('top') && sides.has('bottom')) || (sides.has('left') && sides.has('right')));
}

function boxSideOf(line, box) {
  const near = (a, b) => Math.abs(a - b) <= TOLERANCE;
  const [x1, y1] = line.from;
  const [x2, y2] = line.to;
  if (near(y1, y2) && near(y1, box[1])) return 'bottom';
  if (near(y1, y2) && near(y1, box[3])) return 'top';
  if (near(x1, x2) && near(x1, box[0])) return 'left';
  if (near(x1, x2) && near(x1, box[2])) return 'right';
  return null;
}

// ---------------------------------------------------------------- writing paths

// Writes path commands as content-stream operations, mapping each point
// through `matrix` first (used to redraw a clipping path in a new user space).
export function pathToOperations(commands, matrix) {
  const map = ([x, y]) => transformPoint(matrix, x, y);
  const operations = [];
  for (const command of commands) {
    const points = command.points.map(map);
    if (command.type === 'M') operations.push(operation('m', points[0]));
    else if (command.type === 'L') operations.push(operation('l', points[0]));
    else if (command.type === 'C') operations.push(operation('c', points.flat()));
    else if (command.type === 'Z') operations.push(operation('h'));
  }
  return operations;
}

// Maps path commands through a matrix (for storing a clipping path in page space).
export function transformCommands(commands, matrix) {
  return commands.map((command) => ({
    type: command.type,
    points: command.points.map(([x, y]) => transformPoint(matrix, x, y)),
  }));
}
