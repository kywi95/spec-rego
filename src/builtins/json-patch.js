// L064-json-patch: json.patch (RFC 6902 over Rego values, sets included), json.pointer_escape.

import { isInteger, toBigInt } from '../core/number.js';
import { builtinError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { arrayOf, equal, isArray, isNumber, isObject, isSet, isString, objectOf, setOf } from '../core/value.js';

const NAME = 'json.patch';
const fail = (message) => { throw builtinError(NAME, message); };

function parsePath(path) {
  if (isArray(path)) return [...path];
  if (!isString(path)) fail('path must be a string or an array');
  if (path === '') return [];
  const parts = path.split('/');
  if (parts[0] === '') parts.shift();
  return parts.map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'));
}

function arrayIndex(key, length, allowEnd) {
  let index = null;
  if (isString(key) && key === '-' && allowEnd) return length;
  if (isString(key) && /^(?:0|[1-9][0-9]*)$/.test(key)) index = Number(key);
  if (isNumber(key) && isInteger(key)) {
    const big = toBigInt(key);
    if (big !== null && big >= 0n && big <= BigInt(Number.MAX_SAFE_INTEGER)) index = Number(big);
  }
  const limit = allowEnd ? length : length - 1;
  if (index === null || index > limit) fail('path does not exist');
  return index;
}

function getAt(node, path) {
  let current = node;
  for (const key of path) {
    if (isObject(current)) {
      if (!current.has(key)) fail('path does not exist');
      current = current.get(key);
    } else if (isArray(current)) {
      current = current[arrayIndex(key, current.length, false)];
    } else if (isSet(current)) {
      if (!current.has(key)) fail('path does not exist');
      current = [...current.values()].find((value) => equal(value, key));
    } else {
      fail('path does not exist');
    }
  }
  return current;
}

function applyAt(node, path, op, value) {
  if (path.length === 0) {
    if (op === 'add' || op === 'replace') return value;
    if (op === 'test') {
      if (!equal(node, value)) fail('test operation failed');
      return node;
    }
    fail('path does not exist');
  }
  const [key, ...rest] = path;
  const last = rest.length === 0;
  if (isObject(node)) return applyObject(node, key, rest, op, value);
  if (isArray(node)) return applyArray(node, key, rest, op, value, last);
  if (isSet(node)) return applySet(node, key, rest, op, value, last);
  return fail('path does not exist');
}

function applyObject(node, key, rest, op, value) {
  const entries = [...node.entries()];
  const exists = node.has(key);
  if (rest.length > 0) {
    if (!exists) fail('path does not exist');
    const child = applyAt(node.get(key), rest, op, value);
    return objectOf(entries.map(([k, v]) => [k, equal(k, key) ? child : v]));
  }
  if (op === 'add') return objectOf([...entries.filter(([k]) => !equal(k, key)), [key, value]]);
  if (!exists) fail('path does not exist');
  if (op === 'remove') return objectOf(entries.filter(([k]) => !equal(k, key)));
  if (op === 'replace') return objectOf(entries.map(([k, v]) => [k, equal(k, key) ? value : v]));
  if (!equal(node.get(key), value)) fail('test operation failed');
  return node;
}

function applyArray(node, key, rest, op, value, last) {
  const items = [...node];
  if (!last) {
    const index = arrayIndex(key, items.length, false);
    items[index] = applyAt(items[index], rest, op, value);
    return arrayOf(items);
  }
  if (op === 'add') {
    items.splice(arrayIndex(key, items.length, true), 0, value);
    return arrayOf(items);
  }
  const index = arrayIndex(key, items.length, false);
  if (op === 'remove') items.splice(index, 1);
  else if (op === 'replace') items[index] = value;
  else if (!equal(items[index], value)) fail('test operation failed');
  return arrayOf(items);
}

function applySet(node, key, rest, op, value, last) {
  const items = [...node.values()];
  const exists = node.has(key);
  if (!last) {
    if (!exists) fail('path does not exist');
    const child = applyAt(items.find((item) => equal(item, key)), rest, op, value);
    return setOf([...items.filter((item) => !equal(item, key)), child]);
  }
  if (op === 'add') {
    if (!equal(key, value)) fail('path does not exist');
    return setOf([...items, value]);
  }
  if (!exists) fail('path does not exist');
  if (op === 'remove') return setOf(items.filter((item) => !equal(item, key)));
  if (op === 'replace') return setOf([...items.filter((item) => !equal(item, key)), value]);
  if (!equal(key, value)) fail('test operation failed');
  return node;
}

function patchFields(operation) {
  if (!isObject(operation)) fail('patch must be an object');
  const op = operation.get('op');
  if (!isString(op)) fail('missing or invalid op field');
  if (!operation.has('path')) fail('missing path field');
  return { op, path: parsePath(operation.get('path')), operation };
}

function requiredValue(operation) {
  if (!operation.has('value')) fail('missing value field');
  return operation.get('value');
}

function applyOperation(doc, operation) {
  const { op, path } = patchFields(operation);
  if (op === 'add' || op === 'replace' || op === 'test') {
    return applyAt(doc, path, op, requiredValue(operation));
  }
  if (op === 'remove') return applyAt(doc, path, op, null);
  if (op === 'copy' || op === 'move') {
    if (!operation.has('from')) fail('missing from field');
    const from = parsePath(operation.get('from'));
    const value = getAt(doc, from);
    if (op === 'copy') return applyAt(doc, path, 'add', value);
    if (from.length === path.length && from.every((key, i) => equal(key, path[i]))) return doc;
    if (path.length > from.length && from.every((key, i) => equal(key, path[i]))) {
      fail('cannot move a value into its own child');
    }
    return applyAt(applyAt(doc, from, 'remove', null), path, 'add', value);
  }
  return fail(`unknown patch operation: ${op}`);
}

defineBuiltin('json.patch', {
  fn: (args) => {
    const patches = operandOf(NAME, 2, args[1], 'array');
    let doc = args[0];
    for (const operation of patches) doc = applyOperation(doc, operation);
    return doc;
  },
});

defineBuiltin('json.pointer_escape', {
  fn: (args) => operandOf('json.pointer_escape', 1, args[0], 'string')
    .replaceAll('~', '~0').replaceAll('/', '~1'),
});
