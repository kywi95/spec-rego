// L064-json-patch: json.patch (RFC 6902 over Rego values, sets included), json.pointer_escape. Its row is in
// DESIGN.md "Leaves"; semantics are OPA v1.23.0's (v1/topdown/json.go over its internal jsonpatch EditTree,
// in ./json-patch/tree.js).
//
// Operand 2 must be an array of operation objects, applied in order to one edit tree; the first operation that
// does not apply fails the whole call. An operation is checked in OPA's order: "path" present, "op" present
// and a string, "path" a string or an array of segments, "op" recognized, then "value" (add, replace, test)
// or "from" (move, copy, itself a path) present. Unrecognized members are ignored.
//
// A string path is a JSON Pointer (RFC 6901): "" names the whole document; otherwise every leading "/" is
// dropped (OPA's set examples write "foo/b" and "//a" reads as "a"), the rest is cut on "/" and each segment
// unescapes `~1` to `/` then `~0` to `~`. An array path's segments are values as they stand, matched against
// object keys and set elements by value; a number segment indexes an array, as does a plain decimal string.
//
// add inserts into an array (live index 0..len, or "-" to append), sets an object member whether or not it
// was there, and adds a set element, whose final segment must equal the value. remove needs its target to
// exist. replace is remove then add, so replacing a set element only succeeds when the value is the element
// itself, and a replace inside a set element fails when the removal changed that element. test needs the
// target to exist and equal "value". move is get, remove, add; copy is get, add. The root may be added to,
// replaced, tested and copied from; removing it leaves a deleted root, which later operations meet with
// OPA's deleted-root errors and which a call may not end on.
//
// json.pointer_escape escapes one segment for a string path: `~` to `~0`, then `/` to `~1`.

import { operandError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { equal, isArray, isObject, isString, typeName } from '../core/value.js';
import { NAME, fail, termText } from './json-patch/term.js';
import { NIL, deleteAt, finish, getAt, insertAt, nodeOf } from './json-patch/tree.js';

function segmentsOf(path) {
  if (isArray(path)) return [...path];
  if (!isString(path)) {
    throw operandError(NAME, 2, `must be one of {set, array} containing string paths or array of path segments but got ${typeName(path)}`);
  }
  if (path === '') return [];
  return path.replace(/^\/+/, '').split('/').map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'));
}

function applyOp(root, operation) {
  if (!operation.has('path')) fail("missing required attribute 'path'");
  if (!operation.has('op')) fail("missing required attribute 'op'");
  const op = operation.get('op');
  if (!isString(op)) fail(`attribute 'op' must be a string but found: ${typeName(op)}`);
  const segs = segmentsOf(operation.get('path'));
  if (!['add', 'remove', 'replace', 'move', 'copy', 'test'].includes(op)) fail(`unrecognized op: '${op}'`);
  if (op === 'remove') {
    deleteAt(root, segs);
    return root;
  }
  if (op === 'move' || op === 'copy') {
    if (!operation.has('from')) fail("missing required attribute 'from'");
    const from = segmentsOf(operation.get('from'));
    const value = getAt(root, from);
    if (op === 'copy') return insertAt(root, segs, value);
    deleteAt(root, from);
    return insertAt(root, segs, value);
  }
  if (!operation.has('value')) fail("missing required attribute 'value'");
  const value = operation.get('value');
  if (op === 'add') return insertAt(root, segs, value);
  if (op === 'replace') {
    deleteAt(root, segs);
    return insertAt(root, segs, value);
  }
  const found = getAt(root, segs);
  if (found === NIL || !equal(found, value)) {
    fail(`value from EditTree != patch value.\n\nExpected: ${termText(value)}\n\nFound: ${found === NIL ? '<nil>' : termText(found)}`);
  }
  return root;
}

defineBuiltin('json.patch', {
  fn: (args) => {
    const patches = operandOf(NAME, 2, args[1], 'array');
    let root = nodeOf(args[0]);
    for (const operation of patches) {
      if (!isObject(operation)) fail('must be an array of JSON-Patch objects, but at least one element is not an object');
      root = applyOp(root, operation);
    }
    return finish(root);
  },
});

defineBuiltin('json.pointer_escape', {
  fn: (args) => operandOf('json.pointer_escape', 1, args[0], 'string').replaceAll('~', '~0').replaceAll('/', '~1'),
});
