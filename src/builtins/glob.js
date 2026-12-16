// L079-glob: glob.match with delimiters (gobwas/glob semantics), glob.quote_meta.

import { builtinError, operandElementError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { isArray, isString } from '../core/value.js';

const NAME = 'glob.match';
const fail = (message) => { throw builtinError(NAME, message); };

// Parses a glob pattern into a node tree: seq, alt, text, single (?), any (*),
// super (**), and class ([...] / [!...]). Matching is a memoised walk over
// code points.
function parsePattern(pattern) {
  const chars = [...pattern];
  let pos = 0;

  function parseSeq(stops) {
    const nodes = [];
    while (pos < chars.length && !stops.includes(chars[pos])) nodes.push(parseTerm(stops));
    return { kind: 'seq', nodes };
  }

  function parseTerm(stops) {
    const ch = chars[pos];
    if (ch === '*') {
      let count = 0;
      while (chars[pos] === '*') { count += 1; pos += 1; }
      return { kind: count >= 2 ? 'super' : 'any' };
    }
    if (ch === '?') { pos += 1; return { kind: 'single' }; }
    if (ch === '[') return parseClass();
    if (ch === '{') return parseAlt();
    if (ch === '}') fail('unexpected } in glob pattern');
    return { kind: 'text', text: readLiteral(stops) };
  }

  function readLiteral(stops) {
    let text = '';
    while (pos < chars.length && !'*?[{'.includes(chars[pos]) && !stops.includes(chars[pos])) {
      if (chars[pos] === '\\') {
        pos += 1;
        if (pos >= chars.length) fail('trailing \\ in glob pattern');
      }
      text += chars[pos];
      pos += 1;
    }
    return text;
  }

  function readClassChar() {
    if (pos >= chars.length) fail('unclosed [ in glob pattern');
    if (chars[pos] === '\\') {
      pos += 1;
      if (pos >= chars.length) fail('unclosed [ in glob pattern');
    }
    const ch = chars[pos];
    pos += 1;
    return ch;
  }

  function parseClass() {
    pos += 1;
    let negated = false;
    if (chars[pos] === '!') { negated = true; pos += 1; }
    const ranges = [];
    while (pos < chars.length && chars[pos] !== ']') {
      const lo = readClassChar();
      if (chars[pos] === '-' && chars[pos + 1] !== undefined && chars[pos + 1] !== ']') {
        pos += 1;
        ranges.push([lo, readClassChar()]);
      } else {
        ranges.push([lo, lo]);
      }
    }
    if (pos >= chars.length) fail('unclosed [ in glob pattern');
    pos += 1;
    if (ranges.length === 0) fail('empty character class in glob pattern');
    return { kind: 'class', negated, ranges };
  }

  function parseAlt() {
    pos += 1;
    const options = [parseSeq([',', '}'])];
    while (chars[pos] === ',') {
      pos += 1;
      options.push(parseSeq([',', '}']));
    }
    if (chars[pos] !== '}') fail('unclosed { in glob pattern');
    pos += 1;
    return { kind: 'alt', options };
  }

  const root = parseSeq([]);
  if (pos < chars.length) fail('unexpected character in glob pattern');
  return root;
}

function matchPattern(root, text, separators) {
  const chars = [...text];

  function matchSeq(nodes, index, at) {
    if (index === nodes.length) return new Set([at]);
    return matchNode(nodes[index], at, (next) => matchSeq(nodes, index + 1, next));
  }

  function matchNode(node, at, rest) {
    if (node.kind === 'text') {
      const literal = [...node.text];
      const slice = chars.slice(at, at + literal.length).join('');
      return slice === node.text ? rest(at + literal.length) : new Set();
    }
    if (node.kind === 'single') {
      return at < chars.length && !separators.has(chars[at]) ? rest(at + 1) : new Set();
    }
    if (node.kind === 'class') {
      if (at >= chars.length) return new Set();
      const ch = chars[at];
      const inside = node.ranges.some(([lo, hi]) => lo <= ch && ch <= hi);
      return inside !== node.negated ? rest(at + 1) : new Set();
    }
    if (node.kind === 'any' || node.kind === 'super') {
      const out = new Set();
      let end = at;
      for (;;) {
        for (const next of rest(end)) out.add(next);
        if (end >= chars.length) break;
        if (node.kind === 'any' && separators.has(chars[end])) break;
        end += 1;
      }
      return out;
    }
    if (node.kind === 'alt') {
      const out = new Set();
      for (const option of node.options) {
        for (const mid of matchSeq(option.nodes, 0, at)) {
          for (const next of rest(mid)) out.add(next);
        }
      }
      return out;
    }
    return new Set();
  }

  return matchSeq(root.nodes, 0, 0).has(chars.length);
}

function separatorsOf(delimiters) {
  if (delimiters === null) return new Set();
  operandOf(NAME, 2, delimiters, 'null', 'array');
  if (delimiters.length === 0) return new Set(['.']);
  const separators = new Set();
  for (const delimiter of delimiters) {
    if (!isString(delimiter)) throw operandElementError(NAME, 2, delimiters, delimiter, 'string');
    if ([...delimiter].length !== 1) fail('delimiters must be single characters');
    separators.add(delimiter);
  }
  return separators;
}

defineBuiltin('glob.match', {
  fn: (args) => {
    const pattern = operandOf(NAME, 1, args[0], 'string');
    const separators = separatorsOf(args[1]);
    const text = operandOf(NAME, 3, args[2], 'string');
    return matchPattern(parsePattern(pattern), text, separators);
  },
});

defineBuiltin('glob.quote_meta', {
  fn: (args) => [...operandOf('glob.quote_meta', 1, args[0], 'string')]
    .map((ch) => ('*?[]{}\\'.includes(ch) ? `\\${ch}` : ch)).join(''),
});
