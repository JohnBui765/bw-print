// js/engine/tokenizer.js
//
// A PDF page is drawn by a "content stream": a little program in which
// operands come first and the operator last, for example
//
//     1 0 0 rg  72 700 100 50 re  f      (set red, add a rectangle, fill it)
//
// `tokenize` turns the bytes of such a stream into a list of operations,
//     [{ op: 'rg', operands: [1, 0, 0] }, { op: 're', operands: [72, 700, 100, 50] }, { op: 'f', operands: [] }]
// and `serialize` turns a list of operations back into bytes. A round trip
// through both must draw exactly the same page; the tests check that.
//
// Operand values:
//   number            1, -0.5
//   boolean / null    true, false, null
//   name              { type: 'name', value: 'F1' }          (written /F1)
//   string            { type: 'string', bytes, hex }         (written (text) or <74657874>)
//   array             a JavaScript array of operands
//   dictionary        { type: 'dict', entries: Map }         (written << /Key value >>)
// Inline images become one operation: { op: 'BI', operands: [], dict: Map, data: Uint8Array }.

// ---------------------------------------------------------------- operands

export function name(value) {
  return { type: 'name', value };
}

export function isName(operand, value) {
  return operand?.type === 'name' && (value === undefined || operand.value === value);
}

export function pdfString(bytes, hex = false) {
  return { type: 'string', bytes, hex };
}


export function dict(entries = new Map()) {
  return { type: 'dict', entries };
}

export function operation(op, operands = []) {
  return { op, operands };
}

// ---------------------------------------------------------------- bytes

const WHITESPACE = new Uint8Array(256);
for (const code of [0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]) WHITESPACE[code] = 1;

const DELIMITER = new Uint8Array(256);
for (const character of '()<>[]{}/%') DELIMITER[character.charCodeAt(0)] = 1;

export function isWhitespace(code) {
  return WHITESPACE[code] === 1;
}

function isRegular(code) {
  return WHITESPACE[code] === 0 && DELIMITER[code] === 0;
}

// Bytes to a string with one character per byte ("latin1"), and back.
export function bytesToLatin1(bytes, start = 0, end = bytes.length) {
  let text = '';
  for (let index = start; index < end; index += 8192) {
    text += String.fromCharCode.apply(null, bytes.subarray(index, Math.min(end, index + 8192)));
  }
  return text;
}

export function latin1ToBytes(text) {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) bytes[index] = text.charCodeAt(index) & 0xff;
  return bytes;
}

const NUMBER_PATTERN = /^[+-]?(\d+\.?\d*|\.\d+)$/;

// Reads a number the way lenient PDF readers do: "--5" is -5 and junk after
// the digits is ignored.
function parseNumber(token) {
  if (NUMBER_PATTERN.test(token)) return Number(token);
  const cleaned = token.replace(/^[+-]+/, (signs) => (signs.includes('-') ? '-' : ''));
  const value = Number.parseFloat(cleaned);
  return Number.isFinite(value) ? value : 0;
}

function looksNumeric(token) {
  return /^[+\-.\d]+$/.test(token) && /\d/.test(token);
}

// ---------------------------------------------------------------- tokenizer

class Lexer {
  constructor(bytes) {
    this.bytes = bytes;
    this.position = 0;
  }

  skipWhitespaceAndComments() {
    const { bytes } = this;
    while (this.position < bytes.length) {
      const code = bytes[this.position];
      if (WHITESPACE[code]) {
        this.position += 1;
      } else if (code === 0x25 /* % */) {
        while (this.position < bytes.length && bytes[this.position] !== 0x0a && bytes[this.position] !== 0x0d) {
          this.position += 1;
        }
      } else {
        return;
      }
    }
  }

  // Returns the next token: { kind, value } or null at the end.
  // kind is 'value' (an operand), 'operator', 'arrayStart', 'arrayEnd', 'dictStart' or 'dictEnd'.
  next() {
    this.skipWhitespaceAndComments();
    const { bytes } = this;
    if (this.position >= bytes.length) return null;
    const code = bytes[this.position];

    if (code === 0x2f /* / */) return { kind: 'value', value: name(this.readName()) };
    if (code === 0x28 /* ( */) return { kind: 'value', value: pdfString(this.readLiteralString(), false) };
    if (code === 0x5b /* [ */) {
      this.position += 1;
      return { kind: 'arrayStart' };
    }
    if (code === 0x5d /* ] */) {
      this.position += 1;
      return { kind: 'arrayEnd' };
    }
    if (code === 0x3c /* < */) {
      if (bytes[this.position + 1] === 0x3c) {
        this.position += 2;
        return { kind: 'dictStart' };
      }
      return { kind: 'value', value: pdfString(this.readHexString(), true) };
    }
    if (code === 0x3e /* > */) {
      this.position += bytes[this.position + 1] === 0x3e ? 2 : 1;
      return { kind: 'dictEnd' };
    }
    if (code === 0x29 /* stray ) */ || code === 0x7b /* { */ || code === 0x7d /* } */) {
      this.position += 1;
      return { kind: 'operator', value: String.fromCharCode(code) };
    }

    const start = this.position;
    while (this.position < bytes.length && isRegular(bytes[this.position])) this.position += 1;
    const token = bytesToLatin1(bytes, start, this.position);
    if (token === 'true') return { kind: 'value', value: true };
    if (token === 'false') return { kind: 'value', value: false };
    if (token === 'null') return { kind: 'value', value: null };
    if (looksNumeric(token)) return { kind: 'value', value: parseNumber(token) };
    return { kind: 'operator', value: token };
  }

  readName() {
    const { bytes } = this;
    this.position += 1; // the slash
    let text = '';
    while (this.position < bytes.length && isRegular(bytes[this.position])) {
      const code = bytes[this.position];
      if (code === 0x23 /* # */ && isHexDigit(bytes[this.position + 1]) && isHexDigit(bytes[this.position + 2])) {
        text += String.fromCharCode(Number.parseInt(bytesToLatin1(bytes, this.position + 1, this.position + 3), 16));
        this.position += 3;
      } else {
        text += String.fromCharCode(code);
        this.position += 1;
      }
    }
    return text;
  }

  readLiteralString() {
    const { bytes } = this;
    const out = [];
    let depth = 1;
    this.position += 1; // the opening parenthesis
    while (this.position < bytes.length) {
      const code = bytes[this.position];
      this.position += 1;
      if (code === 0x28) {
        depth += 1;
        out.push(code);
      } else if (code === 0x29) {
        depth -= 1;
        if (depth === 0) break;
        out.push(code);
      } else if (code === 0x5c /* backslash */) {
        this.readEscape(out);
      } else if (code === 0x0d) {
        // An end of line inside a string always means a single line feed.
        if (bytes[this.position] === 0x0a) this.position += 1;
        out.push(0x0a);
      } else {
        out.push(code);
      }
    }
    return Uint8Array.from(out);
  }

  readEscape(out) {
    const { bytes } = this;
    if (this.position >= bytes.length) return;
    const code = bytes[this.position];
    this.position += 1;
    const simple = { 0x6e: 0x0a, 0x72: 0x0d, 0x74: 0x09, 0x62: 0x08, 0x66: 0x0c, 0x28: 0x28, 0x29: 0x29, 0x5c: 0x5c };
    if (code in simple) {
      out.push(simple[code]);
    } else if (code >= 0x30 && code <= 0x37) {
      // Up to three octal digits.
      let value = code - 0x30;
      for (let count = 0; count < 2 && bytes[this.position] >= 0x30 && bytes[this.position] <= 0x37; count += 1) {
        value = value * 8 + (bytes[this.position] - 0x30);
        this.position += 1;
      }
      out.push(value & 0xff);
    } else if (code === 0x0d) {
      // Backslash at the end of a line: the line continues, nothing is added.
      if (bytes[this.position] === 0x0a) this.position += 1;
    } else if (code !== 0x0a) {
      out.push(code); // an unknown escape keeps the character itself
    }
  }

  readHexString() {
    const { bytes } = this;
    this.position += 1; // the <
    const digits = [];
    while (this.position < bytes.length && bytes[this.position] !== 0x3e) {
      const code = bytes[this.position];
      if (isHexDigit(code)) digits.push(code);
      this.position += 1;
    }
    this.position += 1; // the >
    if (digits.length % 2 === 1) digits.push(0x30);
    const out = new Uint8Array(digits.length / 2);
    for (let index = 0; index < out.length; index += 1) {
      out[index] = Number.parseInt(String.fromCharCode(digits[2 * index], digits[2 * index + 1]), 16);
    }
    return out;
  }
}

function isHexDigit(code) {
  return (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66);
}

// Reads a whole operand (which may be an array or a dictionary) whose first
// token has already been read.
function readOperand(lexer, token) {
  if (token.kind === 'value') return token.value;
  if (token.kind === 'arrayStart') {
    const items = [];
    for (let next = lexer.next(); next && next.kind !== 'arrayEnd'; next = lexer.next()) {
      if (next.kind === 'operator' || next.kind === 'dictEnd') continue; // junk inside an array
      items.push(readOperand(lexer, next));
    }
    return items;
  }
  if (token.kind === 'dictStart') {
    const entries = new Map();
    let key = null;
    for (let next = lexer.next(); next && next.kind !== 'dictEnd'; next = lexer.next()) {
      if (next.kind === 'operator' || next.kind === 'arrayEnd') continue;
      const value = readOperand(lexer, next);
      if (key === null) {
        if (isName(value)) key = value.value;
      } else {
        entries.set(key, value);
        key = null;
      }
    }
    return dict(entries);
  }
  return null;
}

// Splits a content stream into operations.
export function tokenize(bytes) {
  const lexer = new Lexer(bytes);
  const operations = [];
  let operands = [];
  for (let token = lexer.next(); token; token = lexer.next()) {
    if (token.kind === 'operator') {
      if (token.value === 'BI') {
        operations.push(readInlineImage(lexer));
        operands = [];
        continue;
      }
      operations.push({ op: token.value, operands });
      operands = [];
    } else if (token.kind === 'arrayEnd' || token.kind === 'dictEnd') {
      // A stray closing bracket: ignore it, as PDF readers do.
    } else {
      operands.push(readOperand(lexer, token));
    }
  }
  // Operands with no operator at the very end are dropped; readers ignore them too.
  return operations;
}

// ---------------------------------------------------------------- inline images

// Short and long names for the inline-image keys we need.
const INLINE_KEYS = {
  W: 'Width', H: 'Height', BPC: 'BitsPerComponent', CS: 'ColorSpace',
  F: 'Filter', IM: 'ImageMask', L: 'Length', DP: 'DecodeParms', D: 'Decode', I: 'Interpolate',
};

export function inlineValue(dictionary, shortKey) {
  if (dictionary.has(shortKey)) return dictionary.get(shortKey);
  return dictionary.get(INLINE_KEYS[shortKey]);
}

function readInlineImage(lexer) {
  const entries = new Map();
  let key = null;
  for (let token = lexer.next(); token; token = lexer.next()) {
    if (token.kind === 'operator' && token.value === 'ID') break;
    if (token.kind === 'operator') continue;
    const value = readOperand(lexer, token);
    if (key === null) {
      if (isName(value)) key = value.value;
    } else {
      entries.set(key, value);
      key = null;
    }
  }
  // Exactly one whitespace byte follows ID; the image data starts after it.
  const { bytes } = lexer;
  if (isWhitespace(bytes[lexer.position])) lexer.position += 1;
  const start = lexer.position;
  const end = findInlineImageEnd(bytes, start, entries);
  const data = bytes.slice(start, end);
  lexer.position = end;
  // Step over whitespace and the EI operator itself.
  while (lexer.position < bytes.length && isWhitespace(bytes[lexer.position])) lexer.position += 1;
  if (bytes[lexer.position] === 0x45 && bytes[lexer.position + 1] === 0x49) lexer.position += 2;
  return { op: 'BI', operands: [], dict: entries, data };
}

function filterNames(entries) {
  const filter = inlineValue(entries, 'F');
  if (!filter) return [];
  const list = Array.isArray(filter) ? filter : [filter];
  return list.filter((item) => isName(item)).map((item) => item.value);
}

function componentCount(entries) {
  if (inlineValue(entries, 'IM') === true) return 1;
  const space = inlineValue(entries, 'CS');
  const value = Array.isArray(space) ? space[0]?.value : space?.value;
  if (value === 'G' || value === 'DeviceGray' || value === 'I' || value === 'Indexed' || value === 'CalGray') return 1;
  if (value === 'RGB' || value === 'DeviceRGB' || value === 'CalRGB') return 3;
  if (value === 'CMYK' || value === 'DeviceCMYK') return 4;
  return null; // a named colour space: unknown here
}

// Finds where the image data ends (the byte before "EI").
function findInlineImageEnd(bytes, start, entries) {
  const length = inlineValue(entries, 'L');
  if (typeof length === 'number' && length >= 0 && start + length <= bytes.length) return start + length;

  const filters = filterNames(entries);
  if (filters.length === 0) {
    const width = inlineValue(entries, 'W');
    const height = inlineValue(entries, 'H');
    const components = componentCount(entries);
    const bits = inlineValue(entries, 'IM') === true ? 1 : inlineValue(entries, 'BPC') ?? 8;
    if (typeof width === 'number' && typeof height === 'number' && components) {
      const size = height * Math.ceil((width * bits * components) / 8);
      if (start + size <= bytes.length) return start + size;
    }
  }

  const first = filters[0];
  if (first === 'DCTDecode' || first === 'DCT') {
    // A JPEG ends with the marker FF D9.
    for (let index = start; index < bytes.length - 1; index += 1) {
      if (bytes[index] === 0xff && bytes[index + 1] === 0xd9 && followedByEI(bytes, index + 2)) return index + 2;
    }
  }
  if (first === 'ASCIIHexDecode' || first === 'AHx') {
    const end = bytes.indexOf(0x3e, start);
    if (end !== -1) return end + 1;
  }
  if (first === 'ASCII85Decode' || first === 'A85') {
    for (let index = start; index < bytes.length - 1; index += 1) {
      if (bytes[index] === 0x7e && bytes[index + 1] === 0x3e) return index + 2;
    }
  }
  return scanForEI(bytes, start);
}

function followedByEI(bytes, position) {
  let index = position;
  while (index < bytes.length && isWhitespace(bytes[index])) index += 1;
  return bytes[index] === 0x45 && bytes[index + 1] === 0x49 && (index + 2 >= bytes.length || !isRegular(bytes[index + 2]));
}

// Looks for whitespace, "EI", whitespace, followed by something that looks
// like ordinary content-stream text rather than more binary data.
function scanForEI(bytes, start) {
  for (let index = start; index < bytes.length - 1; index += 1) {
    if (bytes[index] !== 0x45 || bytes[index + 1] !== 0x49) continue;
    if (index > start && !isWhitespace(bytes[index - 1])) continue;
    const after = index + 2;
    if (after < bytes.length && isRegular(bytes[after])) continue;
    if (!looksLikeText(bytes, after)) continue;
    return index > start && isWhitespace(bytes[index - 1]) ? index - 1 : index;
  }
  return bytes.length;
}

function looksLikeText(bytes, start) {
  const end = Math.min(bytes.length, start + 32);
  for (let index = start; index < end; index += 1) {
    const code = bytes[index];
    if (code > 0x7e || (code < 0x20 && !WHITESPACE[code])) return false;
  }
  return true;
}

// ---------------------------------------------------------------- serializer

// Collects output bytes in a growing buffer.
class ByteWriter {
  constructor(size = 65536) {
    this.buffer = new Uint8Array(size);
    this.length = 0;
  }

  ensure(extra) {
    if (this.length + extra <= this.buffer.length) return;
    let size = this.buffer.length * 2;
    while (size < this.length + extra) size *= 2;
    const bigger = new Uint8Array(size);
    bigger.set(this.buffer.subarray(0, this.length));
    this.buffer = bigger;
  }

  text(value) {
    this.ensure(value.length);
    for (let index = 0; index < value.length; index += 1) this.buffer[this.length++] = value.charCodeAt(index) & 0xff;
  }

  bytes(value) {
    this.ensure(value.length);
    this.buffer.set(value, this.length);
    this.length += value.length;
  }

  result() {
    return this.buffer.slice(0, this.length);
  }
}

// Formats a number without exponents and without losing precision.
export function formatNumber(value) {
  if (!Number.isFinite(value)) return '0';
  if (Object.is(value, -0)) return '0';
  if (Number.isInteger(value) && Math.abs(value) < 1e15) return String(value);
  const text = String(value);
  if (!text.includes('e')) return text;
  return value.toFixed(10).replace(/\.?0+$/, '') || '0';
}

const NAME_SAFE = new Uint8Array(256);
for (let code = 0x21; code <= 0x7e; code += 1) NAME_SAFE[code] = 1;
for (const character of '()<>[]{}/%#') NAME_SAFE[character.charCodeAt(0)] = 0;

function writeName(writer, value) {
  let text = '/';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index) & 0xff;
    text += NAME_SAFE[code] ? value[index] : `#${code.toString(16).padStart(2, '0').toUpperCase()}`;
  }
  writer.text(text);
}

function writeString(writer, operand) {
  const { bytes } = operand;
  if (operand.hex) {
    let text = '<';
    for (const byte of bytes) text += byte.toString(16).padStart(2, '0');
    writer.text(`${text}>`);
    return;
  }
  writer.text('(');
  const out = [];
  for (const byte of bytes) {
    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) out.push(0x5c, byte);
    else if (byte === 0x0d) out.push(0x5c, 0x72); // \r, so it isn't read back as a line feed
    else out.push(byte);
  }
  writer.bytes(Uint8Array.from(out));
  writer.text(')');
}

function writeOperand(writer, operand) {
  if (typeof operand === 'number') writer.text(formatNumber(operand));
  else if (operand === true) writer.text('true');
  else if (operand === false) writer.text('false');
  else if (operand === null || operand === undefined) writer.text('null');
  else if (Array.isArray(operand)) {
    writer.text('[');
    operand.forEach((item, index) => {
      if (index > 0) writer.text(' ');
      writeOperand(writer, item);
    });
    writer.text(']');
  } else if (operand.type === 'name') writeName(writer, operand.value);
  else if (operand.type === 'string') writeString(writer, operand);
  else if (operand.type === 'dict') writeDictionary(writer, operand.entries);
  else writer.text('null');
}

function writeDictionary(writer, entries) {
  writer.text('<<');
  for (const [key, value] of entries) {
    writeName(writer, key);
    writer.text(' ');
    writeOperand(writer, value);
    writer.text(' ');
  }
  writer.text('>>');
}

function writeInlineImage(writer, operation) {
  writer.text('BI\n');
  for (const [key, value] of operation.dict) {
    writeName(writer, key);
    writer.text(' ');
    writeOperand(writer, value);
    writer.text('\n');
  }
  writer.text('ID ');
  writer.bytes(operation.data);
  writer.text('\nEI\n');
}

// Turns a list of operations back into content-stream bytes, one operation per line.
export function serialize(operations) {
  const writer = new ByteWriter();
  for (const operation of operations) {
    if (operation.op === 'BI') {
      writeInlineImage(writer, operation);
      continue;
    }
    for (const operand of operation.operands) {
      writeOperand(writer, operand);
      writer.text(' ');
    }
    writer.text(operation.op);
    writer.text('\n');
  }
  return writer.result();
}
