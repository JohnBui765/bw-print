// Tests for js/engine/tokenizer.js: reading content streams and writing them back.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, serialize, formatNumber, latin1ToBytes, bytesToLatin1 } from '../js/engine/tokenizer.js';

const bytes = (text) => latin1ToBytes(text);

test('reads numbers, names, operators', () => {
  const ops = tokenize(bytes('1 0 0 rg 72 700.5 -.5 +3 re f /F1 12 Tf'));
  assert.deepEqual(ops.map((o) => o.op), ['rg', 're', 'f', 'Tf']);
  assert.deepEqual(ops[1].operands, [72, 700.5, -0.5, 3]);
  assert.deepEqual(ops[3].operands[0], { type: 'name', value: 'F1' });
});

test('decodes # escapes in names and writes them back', () => {
  const [op] = tokenize(bytes('/A#20B#23 gs'));
  assert.equal(op.operands[0].value, 'A B#');
  assert.equal(bytesToLatin1(serialize([op])), '/A#20B#23 gs\n');
});

test('reads literal strings with nesting and escapes', () => {
  const [op] = tokenize(bytes('(a(b)c\\)\\n\\101\\\nd) Tj'));
  assert.equal(bytesToLatin1(op.operands[0].bytes), 'a(b)c)\nAd');
});

test('reads hex strings, arrays and dictionaries', () => {
  const ops = tokenize(bytes('[<48656C6C6F> -250 (x)] TJ /Span <</MCID 3 /Alt (hi)>> BDC EMC'));
  assert.equal(bytesToLatin1(ops[0].operands[0][0].bytes), 'Hello');
  assert.equal(ops[0].operands[0][1], -250);
  assert.equal(ops[1].op, 'BDC');
  assert.equal(ops[1].operands[1].entries.get('MCID'), 3);
});

test('skips comments', () => {
  const ops = tokenize(bytes('% a comment\n0 g % another\n1 G'));
  assert.deepEqual(ops.map((o) => o.op), ['g', 'G']);
});

test('reads an uncompressed inline image whose data contains "EI"', () => {
  // 3 x 1 RGB image: 9 bytes that include the letters E I and whitespace.
  const data = 'E I EI\nEI';
  const stream = `q BI /W 3 /H 1 /BPC 8 /CS /RGB ID ${data}\nEI Q`;
  const ops = tokenize(bytes(stream));
  assert.deepEqual(ops.map((o) => o.op), ['q', 'BI', 'Q']);
  assert.equal(bytesToLatin1(ops[1].data), data);
});

test('reads a JPEG inline image up to its end marker', () => {
  const jpeg = '\xff\xd8EI binary EI \xff\xd9';
  const ops = tokenize(bytes(`BI /W 2 /H 2 /CS /G /BPC 8 /F /DCT ID ${jpeg} EI 0 g`));
  assert.equal(bytesToLatin1(ops[0].data), jpeg);
  assert.equal(ops[1].op, 'g');
});

test('formats numbers without exponents', () => {
  assert.equal(formatNumber(1e-7), '0.0000001');
  assert.equal(formatNumber(-0), '0');
  assert.equal(formatNumber(0.1 + 0.2), '0.30000000000000004');
  assert.equal(formatNumber(12), '12');
});

test('round trip keeps every operation', () => {
  const stream = [
    'q 0.75 0 0 -0.75 0 792 cm',
    '/P0 gs /Pattern cs /P1 scn 10 10 m 20 20 l 30 10 25 5 15 5 c h f*',
    'BT /F1 9.5 Tf 1 0 0 -1 10 20 Tm [(Wo) 80 (rld\\()] TJ ET',
    '[3 1] 0 d 0.5 w 0 0 1 RG 0 0 m 100 0 l S',
    'BI /W 2 /H 1 /BPC 8 /CS /G ID \x00\xff\nEI',
    '/Im0 Do Q',
  ].join('\n');
  const first = tokenize(bytes(stream));
  const second = tokenize(serialize(first));
  assert.deepEqual(second, first);
});
