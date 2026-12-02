// js/engine/pdfdoc.js
//
// Small helpers around pdf-lib, the library that reads and writes PDF objects.
// A PDF is a web of objects (dictionaries, arrays, numbers, names, streams)
// that point at each other through references. These helpers follow the
// references for us and convert pdf-lib's objects into the same plain values
// the tokenizer produces, so the rest of the engine only handles one kind of
// value.

import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  decodePDFRawStream,
} from '../../vendor/pdf-lib/pdf-lib.esm.min.js';
import { dict, name, pdfString } from './tokenizer.js';

export { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream };

// Follows a reference to the object it points at.
export function resolve(context, value) {
  return value instanceof PDFRef ? context.lookup(value) : value;
}

// Reads `key` from a pdf-lib dictionary (or a stream's dictionary), resolved.
export function get(context, container, key) {
  const dictionary = container instanceof PDFStream ? container.dict : container;
  if (!(dictionary instanceof PDFDict)) return undefined;
  return resolve(context, dictionary.get(PDFName.of(key)));
}

export function getDict(context, container, key) {
  const value = get(context, container, key);
  if (value instanceof PDFDict) return value;
  if (value instanceof PDFStream) return value.dict;
  return undefined;
}

export function getNumber(context, container, key, fallback) {
  const value = get(context, container, key);
  return value instanceof PDFNumber ? value.asNumber() : fallback;
}

export function getName(context, container, key) {
  const value = get(context, container, key);
  return value instanceof PDFName ? value.decodeText() : undefined;
}

// Returns a JavaScript array of resolved items, or undefined.
export function getArray(context, container, key) {
  const value = get(context, container, key);
  return value instanceof PDFArray ? value.asArray().map((item) => resolve(context, item)) : undefined;
}

export function getNumbers(context, container, key, fallback) {
  const items = getArray(context, container, key);
  if (!items || !items.every((item) => item instanceof PDFNumber)) return fallback;
  return items.map((item) => item.asNumber());
}

// The decoded bytes of a stream (FlateDecode and the other general filters).
export function streamData(stream) {
  if (stream instanceof PDFRawStream) return decodePDFRawStream(stream).decode();
  if (typeof stream.getUnencodedContents === 'function') return stream.getUnencodedContents();
  return stream.getContents();
}

// Converts a pdf-lib object to a plain value (see tokenizer.js); streams
// become { type: 'stream', entries, stream } so their data can be read later.
export function toPlain(context, value, depth = 0) {
  const object = resolve(context, value);
  if (depth > 24 || object === undefined) return null;
  if (object instanceof PDFNumber) return object.asNumber();
  if (object instanceof PDFName) return name(object.decodeText());
  if (object instanceof PDFBool) return object.asBoolean();
  if (object instanceof PDFString || object instanceof PDFHexString) {
    return pdfString(object.asBytes(), object instanceof PDFHexString);
  }
  if (object instanceof PDFArray) return object.asArray().map((item) => toPlain(context, item, depth + 1));
  if (object instanceof PDFDict) return dict(plainEntries(context, object, depth));
  if (object instanceof PDFStream) {
    return { type: 'stream', entries: plainEntries(context, object.dict, depth), stream: object };
  }
  return null;
}

function plainEntries(context, dictionary, depth) {
  const entries = new Map();
  for (const [key, item] of dictionary.entries()) {
    // Parent links point back up the tree; they are never needed here.
    if (key.decodeText() === 'Parent') continue;
    entries.set(key.decodeText(), toPlain(context, item, depth + 1));
  }
  return entries;
}

// Builds pdf-lib objects from plain values (the reverse of toPlain).
export function fromPlain(context, value) {
  if (typeof value === 'number') return PDFNumber.of(value);
  if (typeof value === 'boolean') return value ? PDFBool.True : PDFBool.False;
  if (Array.isArray(value)) return context.obj(value.map((item) => fromPlain(context, item)));
  if (value?.type === 'name') return PDFName.of(value.value);
  if (value?.type === 'string') return PDFHexString.of(Array.from(value.bytes, (b) => b.toString(16).padStart(2, '0')).join(''));
  if (value?.type === 'dict') {
    const result = context.obj({});
    for (const [key, item] of value.entries) result.set(PDFName.of(key), fromPlain(context, item));
    return result;
  }
  return context.obj(null);
}

// ---------------------------------------------------------------- content

// The page's drawing instructions: all its content streams joined together.
export function pageContentBytes(context, pageNode) {
  const contents = resolve(context, pageNode.get(PDFName.of('Contents')));
  const streams = contents instanceof PDFArray
    ? contents.asArray().map((item) => resolve(context, item))
    : [contents];
  const parts = streams.filter((stream) => stream instanceof PDFStream).map((stream) => streamData(stream));
  const total = parts.reduce((sum, part) => sum + part.length + 1, 0);
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
    joined[offset] = 0x0a; // a line break keeps the last token of one stream apart from the next
    offset += 1;
  }
  return joined;
}

export function setPageContentBytes(context, pageNode, bytes) {
  const stream = context.flateStream(bytes);
  pageNode.set(PDFName.of('Contents'), context.register(stream));
}

// Replaces the data of an existing stream object (a form, a Type 3 glyph...)
// while keeping its dictionary, so every reference to it sees the new data.
export function replaceStreamData(context, ref, stream, bytes) {
  const replacement = context.flateStream(bytes);
  for (const [key, value] of stream.dict.entries()) {
    const text = key.decodeText();
    if (text === 'Filter' || text === 'DecodeParms' || text === 'Length' || text === 'DL') continue;
    replacement.dict.set(key, value);
  }
  context.assign(ref, replacement);
  return replacement;
}

// The page's resources dictionary (fonts, colour spaces, images...), following inheritance.
export function pageResources(context, pageNode) {
  const value = resolve(context, pageNode.getInheritableAttribute(PDFName.of('Resources')));
  return value instanceof PDFDict ? value : context.obj({});
}

// The visible area of a page in default user space: [x0, y0, x1, y1].
export function pageBox(context, pageNode) {
  const crop = resolve(context, pageNode.getInheritableAttribute(PDFName.of('CropBox')));
  const media = resolve(context, pageNode.getInheritableAttribute(PDFName.of('MediaBox')));
  const box = crop instanceof PDFArray ? crop : media;
  if (!(box instanceof PDFArray)) return [0, 0, 612, 792];
  const [x0, y0, x1, y1] = box.asArray().map((item) => resolve(context, item)?.asNumber?.() ?? 0);
  return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
}

// A short, stable label for an indirect object, used as a cache key.
export function refKey(ref) {
  return ref instanceof PDFRef ? `${ref.objectNumber} ${ref.generationNumber}` : null;
}
