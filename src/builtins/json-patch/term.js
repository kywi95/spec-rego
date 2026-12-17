// L064-json-patch: the term text OPA's json.patch errors carry (ast.Value String()) and the array-index
// reading of a path segment, both in OPA v1.23.0's words.

import { isInteger, toBigInt } from '../../core/number.js';
import { builtinError } from '../../core/operands.js';
import { isArray, isBoolean, isNumber, isSet, isString, typeName } from '../../core/value.js';

export const NAME = 'json.patch';
export const fail = (message) => { throw builtinError(NAME, message); };

// Strings are Go-quoted: the usual escapes, control characters as \xNN, printable unicode as itself.
function goQuote(s) {
  let out = '"';
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (cp < 0x20 || cp === 0x7f) out += `\\x${cp.toString(16).padStart(2, '0')}`;
    else if (cp === 0x2028 || cp === 0x2029) out += `\\u${cp.toString(16)}`;
    else out += ch;
  }
  return `${out}"`;
}

/** OPA's ast.Value String(): sets and objects in compare() order, the empty set as "set()". */
export function termText(v) {
  if (v === null) return 'null';
  if (isBoolean(v)) return v ? 'true' : 'false';
  if (isNumber(v)) return v.text;
  if (isString(v)) return goQuote(v);
  if (isArray(v)) return `[${v.map(termText).join(', ')}]`;
  if (isSet(v)) {
    const els = v.values();
    return els.length === 0 ? 'set()' : `{${els.map(termText).join(', ')}}`;
  }
  return `{${v.entries().map(([k, x]) => `${termText(k)}: ${termText(x)}`).join(', ')}}`;
}

/** A path segment as OPA's set errors write it: a string bare, anything else its term text. */
export const segText = (seg) => (isString(seg) ? seg : termText(seg));

const AST_TYPES = { number: 'ast.Number', string: 'ast.String', boolean: 'ast.Boolean', null: 'ast.Null' };

/** The failure of reaching into a scalar, with the segment named when the reach is an unfold. */
export function expectedComposite(value, seg) {
  const found = `found value: ${termText(value)} (type: ${AST_TYPES[typeName(value)]})`;
  fail(seg === undefined ? `expected composite type, ${found}` : `expected composite type for path ${termText(seg)}, ${found}`);
}

const INT64_MAX = 9223372036854775807n;
const INT64_MIN = -9223372036854775808n;

/** An array index from a segment: "-" reads as the live length; the caller bounds-checks the result. */
export function indexOf(seg, liveLength) {
  if (isString(seg)) {
    if (seg === '-') return liveLength;
    if (!/^[+-]?[0-9]+$/.test(seg)) fail('invalid string for indexing');
    const big = BigInt(seg);
    if (big > INT64_MAX || big < INT64_MIN) fail('invalid string for indexing');
    if (seg.length > 1 && seg[0] === '0') fail('leading zeros are not allowed in JSON paths');
    return Number(big);
  }
  if (isNumber(seg)) {
    const big = /[eE]/.test(seg.text) || !isInteger(seg) ? null : toBigInt(seg);
    if (big === null || big > INT64_MAX || big < INT64_MIN) fail('invalid number type for indexing');
    return Number(big);
  }
  return fail('invalid type for indexing');
}
