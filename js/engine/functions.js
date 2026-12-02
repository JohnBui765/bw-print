// js/engine/functions.js
//
// PDF "functions" turn numbers into numbers. PDFs use them for spot colours
// (a Separation colour's tint 0..1 becomes, say, CMYK values) and for
// gradients (a position 0..1 becomes a colour). There are four kinds:
//   Type 0  a table of samples, interpolated
//   Type 2  an exponential curve between two colours
//   Type 3  several functions stitched end to end
//   Type 4  a tiny PostScript program
// makeFunction(plainValue) returns a JavaScript function (inputs) => outputs.
// Values come from pdfdoc.toPlain(), so dictionaries are { type: 'dict', entries }.

import { streamData } from './pdfdoc.js';
import { bytesToLatin1 } from './tokenizer.js';

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

function entry(plain, key) {
  return plain?.entries?.get(key);
}

function numbersOf(value, fallback) {
  return Array.isArray(value) && value.every((item) => typeof item === 'number') ? value : fallback;
}

// Clips each output to its [min, max] pair in `range` (if there is one).
function clipToRange(outputs, range) {
  if (!range) return outputs;
  return outputs.map((value, index) => (index * 2 + 1 < range.length ? clamp(value, range[2 * index], range[2 * index + 1]) : value));
}

export function makeFunction(plain) {
  // An array of one-output functions acts as one function with several outputs.
  if (Array.isArray(plain)) {
    const parts = plain.map((item) => makeFunction(item));
    return (inputs) => parts.flatMap((part) => part(inputs).slice(0, 1));
  }
  const type = entry(plain, 'FunctionType');
  if (type === 0) return makeSampled(plain);
  if (type === 2) return makeExponential(plain);
  if (type === 3) return makeStitching(plain);
  if (type === 4) return makePostScript(plain);
  throw new Error(`Unsupported function type ${type}`);
}

function makeExponential(plain) {
  const c0 = numbersOf(entry(plain, 'C0'), [0]);
  const c1 = numbersOf(entry(plain, 'C1'), [1]);
  const exponent = entry(plain, 'N') ?? 1;
  const domain = numbersOf(entry(plain, 'Domain'), [0, 1]);
  const range = numbersOf(entry(plain, 'Range'), null);
  return (inputs) => {
    const x = clamp(inputs[0] ?? 0, domain[0], domain[1]);
    const power = x ** exponent;
    return clipToRange(c0.map((start, index) => start + power * ((c1[index] ?? 1) - start)), range);
  };
}

function makeStitching(plain) {
  const domain = numbersOf(entry(plain, 'Domain'), [0, 1]);
  const bounds = numbersOf(entry(plain, 'Bounds'), []);
  const encode = numbersOf(entry(plain, 'Encode'), []);
  const range = numbersOf(entry(plain, 'Range'), null);
  const parts = (entry(plain, 'Functions') ?? []).map((item) => makeFunction(item));
  return (inputs) => {
    const x = clamp(inputs[0] ?? 0, domain[0], domain[1]);
    let index = 0;
    while (index < bounds.length && x >= bounds[index]) index += 1;
    const low = index === 0 ? domain[0] : bounds[index - 1];
    const high = index === bounds.length ? domain[1] : bounds[index];
    const e0 = encode[2 * index] ?? 0;
    const e1 = encode[2 * index + 1] ?? 1;
    const t = high === low ? e0 : e0 + ((x - low) / (high - low)) * (e1 - e0);
    return clipToRange(parts[index]?.([t]) ?? [0], range);
  };
}

function makeSampled(plain) {
  const domain = numbersOf(entry(plain, 'Domain'), [0, 1]);
  const range = numbersOf(entry(plain, 'Range'), [0, 1]);
  const size = numbersOf(entry(plain, 'Size'), [2]);
  const bits = entry(plain, 'BitsPerSample') ?? 8;
  const inputCount = domain.length / 2;
  const outputCount = range.length / 2;
  const encode = numbersOf(entry(plain, 'Encode'), size.flatMap((count) => [0, count - 1]));
  const decode = numbersOf(entry(plain, 'Decode'), range);
  const samples = readSamples(streamData(plain.stream), bits);
  const maxSample = 2 ** bits - 1;

  // The position of grid point `indices` in the flat sample list.
  const offsetOf = (indices) => {
    let offset = 0;
    let stride = 1;
    for (let dimension = 0; dimension < inputCount; dimension += 1) {
      offset += indices[dimension] * stride;
      stride *= size[dimension];
    }
    return offset * outputCount;
  };

  return (inputs) => {
    // Where each input falls in the grid, split into a whole index and a fraction.
    const lower = [];
    const fraction = [];
    for (let dimension = 0; dimension < inputCount; dimension += 1) {
      const x = clamp(inputs[dimension] ?? 0, domain[2 * dimension], domain[2 * dimension + 1]);
      const span = domain[2 * dimension + 1] - domain[2 * dimension] || 1;
      const e = encode[2 * dimension] + ((x - domain[2 * dimension]) / span) * (encode[2 * dimension + 1] - encode[2 * dimension]);
      const position = clamp(e, 0, size[dimension] - 1);
      const whole = Math.min(Math.floor(position), size[dimension] - 2);
      lower.push(Math.max(0, whole));
      fraction.push(size[dimension] > 1 ? position - Math.max(0, whole) : 0);
    }
    // Multilinear interpolation over the 2^n corners of the grid cell.
    const outputs = new Array(outputCount).fill(0);
    for (let corner = 0; corner < 2 ** inputCount; corner += 1) {
      let weight = 1;
      const indices = [];
      for (let dimension = 0; dimension < inputCount; dimension += 1) {
        const upper = (corner >> dimension) & 1;
        weight *= upper ? fraction[dimension] : 1 - fraction[dimension];
        indices.push(Math.min(size[dimension] - 1, lower[dimension] + upper));
      }
      if (weight === 0) continue;
      const offset = offsetOf(indices);
      for (let output = 0; output < outputCount; output += 1) outputs[output] += weight * (samples[offset + output] ?? 0);
    }
    return outputs.map((sample, output) => {
      const value = decode[2 * output] + (sample / maxSample) * (decode[2 * output + 1] - decode[2 * output]);
      return clamp(value, range[2 * output], range[2 * output + 1]);
    });
  };
}

function readSamples(bytes, bits) {
  const samples = [];
  if (bits === 8) return Array.from(bytes);
  let buffer = 0;
  let available = 0;
  for (const byte of bytes) {
    buffer = (buffer * 256 + byte) % 2 ** 48;
    available += 8;
    while (available >= bits) {
      available -= bits;
      samples.push(Math.floor(buffer / 2 ** available) % 2 ** bits);
    }
  }
  return samples;
}

// ---------------------------------------------------------------- Type 4

function parsePostScript(text) {
  const tokens = text.match(/[{}]|[^\s{}]+/g) ?? [];
  let position = 0;
  function block() {
    const items = [];
    while (position < tokens.length) {
      const token = tokens[position++];
      if (token === '{') items.push(block());
      else if (token === '}') return items;
      else if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(token)) items.push(Number(token));
      else items.push(token);
    }
    return items;
  }
  const program = block();
  return Array.isArray(program[0]) ? program[0] : program;
}

const degrees = (radians) => ((radians * 180) / Math.PI + 360) % 360;
const radians = (value) => (value * Math.PI) / 180;

function run(program, stack) {
  for (let index = 0; index < program.length; index += 1) {
    const item = program[index];
    if (typeof item === 'number' || Array.isArray(item)) {
      stack.push(item);
      continue;
    }
    const pop = () => stack.pop();
    switch (item) {
      case 'true': stack.push(true); break;
      case 'false': stack.push(false); break;
      case 'abs': stack.push(Math.abs(pop())); break;
      case 'add': { const b = pop(); stack.push(pop() + b); break; }
      case 'sub': { const b = pop(); stack.push(pop() - b); break; }
      case 'mul': { const b = pop(); stack.push(pop() * b); break; }
      case 'div': { const b = pop(); const a = pop(); stack.push(b === 0 ? 0 : a / b); break; }
      case 'idiv': { const b = pop(); const a = pop(); stack.push(b === 0 ? 0 : Math.trunc(a / b)); break; }
      case 'mod': { const b = pop(); const a = pop(); stack.push(b === 0 ? 0 : a % b); break; }
      case 'neg': stack.push(-pop()); break;
      case 'ceiling': stack.push(Math.ceil(pop())); break;
      case 'floor': stack.push(Math.floor(pop())); break;
      case 'round': stack.push(Math.round(pop())); break;
      case 'truncate': case 'cvi': stack.push(Math.trunc(pop())); break;
      case 'cvr': break;
      case 'sqrt': stack.push(Math.sqrt(Math.max(0, pop()))); break;
      case 'sin': stack.push(Math.sin(radians(pop()))); break;
      case 'cos': stack.push(Math.cos(radians(pop()))); break;
      case 'atan': { const b = pop(); const a = pop(); stack.push(degrees(Math.atan2(a, b))); break; }
      case 'exp': { const b = pop(); stack.push(pop() ** b); break; }
      case 'ln': stack.push(Math.log(pop())); break;
      case 'log': stack.push(Math.log10(pop())); break;
      case 'eq': { const b = pop(); stack.push(pop() === b); break; }
      case 'ne': { const b = pop(); stack.push(pop() !== b); break; }
      case 'gt': { const b = pop(); stack.push(pop() > b); break; }
      case 'ge': { const b = pop(); stack.push(pop() >= b); break; }
      case 'lt': { const b = pop(); stack.push(pop() < b); break; }
      case 'le': { const b = pop(); stack.push(pop() <= b); break; }
      case 'and': { const b = pop(); const a = pop(); stack.push(typeof a === 'boolean' ? a && b : a & b); break; }
      case 'or': { const b = pop(); const a = pop(); stack.push(typeof a === 'boolean' ? a || b : a | b); break; }
      case 'xor': { const b = pop(); const a = pop(); stack.push(typeof a === 'boolean' ? a !== b : a ^ b); break; }
      case 'not': { const a = pop(); stack.push(typeof a === 'boolean' ? !a : ~a); break; }
      case 'bitshift': { const shift = pop(); const a = pop(); stack.push(shift >= 0 ? a << shift : a >> -shift); break; }
      case 'dup': stack.push(stack[stack.length - 1]); break;
      case 'exch': { const b = pop(); const a = pop(); stack.push(b, a); break; }
      case 'pop': pop(); break;
      case 'copy': { const count = pop(); stack.push(...stack.slice(stack.length - count)); break; }
      case 'index': { const offset = pop(); stack.push(stack[stack.length - 1 - offset]); break; }
      case 'roll': {
        const shift = pop();
        const count = pop();
        if (count > 0) {
          const part = stack.splice(stack.length - count, count);
          const amount = ((shift % count) + count) % count;
          stack.push(...part.slice(count - amount), ...part.slice(0, count - amount));
        }
        break;
      }
      case 'if': { const body = pop(); if (pop()) run(body, stack); break; }
      case 'ifelse': { const otherwise = pop(); const body = pop(); run(pop() ? body : otherwise, stack); break; }
      default: break; // unknown operators are ignored
    }
  }
  return stack;
}

function makePostScript(plain) {
  const domain = numbersOf(entry(plain, 'Domain'), [0, 1]);
  const range = numbersOf(entry(plain, 'Range'), [0, 1]);
  const program = parsePostScript(bytesToLatin1(streamData(plain.stream)));
  const outputCount = range.length / 2;
  return (inputs) => {
    const stack = inputs.map((value, index) => clamp(value, domain[2 * index] ?? 0, domain[2 * index + 1] ?? 1));
    const result = run(program, stack).slice(-outputCount).map((value) => Number(value) || 0);
    return clipToRange(result, range);
  };
}
