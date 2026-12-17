// L064-json-patch: OPA v1.23.0's internal jsonpatch EditTree, as json.patch drives it. Composites unfold
// lazily from their stored value and deleted children stay as tombstones: an object or set child deleted
// earlier in the call refuses to unfold, an array child deleted earlier is still found by its raw slot while
// the slot is within the live length, deleting an inserted array child pops it, and inserting into an array
// shifts inserted slot tops right (deleting settles them left). Deleting a node folds it back to its stored
// value. Errors name the stored term of the object or array they fail in, and the current term of a set.

import { arrayOf, equal, isArray, isObject, isSet, keyOf, objectOf, setOf } from '../../core/value.js';
import { expectedComposite, fail, indexOf, segText, termText } from './term.js';

export const NIL = Symbol('nil');
const NIL_VALUE = 'nil value encountered where composite value was expected';

export function nodeOf(value) {
  const kind = isObject(value) ? 'object' : isArray(value) ? 'array' : isSet(value) ? 'set' : 'scalar';
  return { kind, stored: value, deleted: false, isNew: false, dirty: false, map: null, slots: null, live: null, liveNodes: null, elements: null };
}

function fold(node) {
  node.map = null;
  node.slots = null;
  node.live = null;
  node.liveNodes = null;
  node.elements = null;
  node.dirty = false;
}

function objectMap(node) {
  if (node.map === null) {
    node.map = new Map();
    for (const [k, v] of node.stored.entries()) node.map.set(keyOf(k), { key: k, child: nodeOf(v) });
  }
  return node.map;
}

// An array node's slots: raw index -> stack of nodes (bottom first). The original element starts each stack;
// `live` is the value's elements and `liveNodes` the node of each, in value order.
function arrayParts(node) {
  if (node.slots === null) {
    node.slots = new Map();
    node.live = [...node.stored];
    node.liveNodes = node.stored.map((v, j) => {
      const child = nodeOf(v);
      node.slots.set(j, [child]);
      return child;
    });
  }
  return node;
}

function setElements(node) {
  if (node.elements === null) node.elements = node.stored.values().map(nodeOf);
  return node.elements;
}

const slotTop = (node, j) => node.slots.get(j)?.at(-1);
const maxSlot = (node) => Math.max(-1, ...node.slots.keys());

export function materialize(node) {
  if (node.kind === 'scalar') return node.stored;
  if (node.kind === 'object') {
    if (node.map === null) return node.stored;
    return objectOf([...node.map.values()].filter((e) => !e.child.deleted).map((e) => [e.key, materialize(e.child)]));
  }
  if (node.kind === 'set') {
    if (node.elements === null) return node.stored;
    return setOf(node.elements.filter((el) => !el.deleted).map(materialize));
  }
  if (node.slots === null) return node.stored;
  return arrayOf(node.live.map((v, j) => {
    const top = slotTop(node, j);
    return top?.dirty ? materialize(top) : v;
  }));
}

const deadKind = (node) => (node.kind === 'scalar' ? 'scalar' : 'composite');

// The child of `node` at `seg`, unfolded; every failure is OPA's.
function unfold(node, seg) {
  if (node.kind === 'scalar') expectedComposite(node.stored, seg);
  if (node.kind === 'object') {
    const entry = objectMap(node).get(keyOf(seg));
    if (!entry) fail(`path ${termText(seg)} does not exist in object term ${termText(node.stored)}`);
    if (entry.child.deleted) fail(`cannot unfold the already deleted ${deadKind(entry.child)} node for key ${termText(seg)}`);
    return entry.child;
  }
  if (node.kind === 'set') {
    const el = setElements(node).find((e) => !e.deleted && equal(materialize(e), seg));
    if (!el) fail(`path ${segText(seg)} does not exist in set term ${termText(materialize(node))}`);
    return el;
  }
  arrayParts(node);
  const i = indexOf(seg, node.live.length);
  const top = i >= 0 ? slotTop(node, i) : undefined;
  if (!top) fail(`path ${i} does not exist in array term ${termText(node.stored)}`);
  if (i >= node.live.length) fail('index for array delete out of bounds');
  top.dirty = true;
  return top;
}

// The node at `segs` (the root itself for none), with OPA's deleted-root failures.
function unfoldPath(root, segs, rootError) {
  if (root.deleted) fail(rootError);
  let node = root;
  for (const seg of segs) node = unfold(node, seg);
  return node;
}

export function getAt(root, segs) {
  if (segs.length === 0) return root.deleted ? NIL : materialize(root);
  return materialize(unfoldPath(root, segs, NIL_VALUE));
}

function deleteObject(parent, seg) {
  const entry = objectMap(parent).get(keyOf(seg));
  if (!entry) fail(`cannot delete child key ${termText(seg)} that does not exist`);
  if (entry.child.deleted) fail(`cannot delete the already deleted ${deadKind(entry.child)} node for key ${termText(seg)}`);
  entry.child.deleted = true;
  fold(entry.child);
}

function deleteSet(parent, seg) {
  const elements = setElements(parent);
  const live = elements.find((e) => !e.deleted && equal(materialize(e), seg));
  if (live) {
    live.deleted = true;
    fold(live);
    return;
  }
  const dead = elements.find((e) => e.deleted && equal(materialize(e), seg));
  if (dead) fail(`cannot delete the already deleted ${deadKind(dead)} node for key ${termText(seg)}`);
  fail(`cannot delete child key ${termText(seg)} that does not exist`);
}

function deleteArray(parent, seg, i) {
  const [target] = parent.liveNodes.splice(i, 1);
  parent.live.splice(i, 1);
  for (const [j, stack] of parent.slots) {
    const at = stack.indexOf(target);
    if (at < 0) continue;
    if (target.isNew) {
      stack.splice(at, 1);
      if (stack.length === 0) parent.slots.delete(j);
    } else {
      target.deleted = true;
      fold(target);
    }
    break;
  }
  // Inserted tops at or after the deleted index settle one slot left where the slot below holds none.
  for (let k = i; k <= maxSlot(parent); k += 1) {
    if (slotTop(parent, k)?.isNew) continue;
    const next = parent.slots.get(k + 1);
    if (!next?.at(-1)?.isNew) continue;
    const moved = next.pop();
    if (next.length === 0) parent.slots.delete(k + 1);
    if (!parent.slots.has(k)) parent.slots.set(k, []);
    parent.slots.get(k).push(moved);
  }
}

export function deleteAt(root, segs) {
  if (segs.length === 0) {
    if (root.deleted) fail('deleted node encountered during delete operation');
    root.deleted = true;
    fold(root);
    return;
  }
  const parent = unfoldPath(root, segs.slice(0, -1), segs.length === 1 ? 'deleted node encountered during delete operation' : NIL_VALUE);
  const seg = segs[segs.length - 1];
  if (parent.kind === 'scalar') expectedComposite(parent.stored);
  if (parent.kind === 'object') return deleteObject(parent, seg);
  if (parent.kind === 'set') return deleteSet(parent, seg);
  arrayParts(parent);
  const i = indexOf(seg, parent.live.length);
  if (i < 0 || i >= parent.live.length) fail('index for array delete out of bounds');
  return deleteArray(parent, seg, i);
}

function insertObject(parent, seg, value) {
  const map = objectMap(parent);
  const entry = map.get(keyOf(seg));
  if (entry) entry.child = nodeOf(value);
  else map.set(keyOf(seg), { key: seg, child: nodeOf(value) });
}

function insertSet(parent, seg, value) {
  if (!equal(seg, value)) fail(`set key ${termText(seg)} does not equal value to be inserted ${termText(value)}`);
  const elements = setElements(parent);
  if (!elements.some((e) => !e.deleted && equal(materialize(e), value))) elements.push(nodeOf(value));
}

function insertArray(parent, seg, value) {
  const i = indexOf(seg, parent.live.length);
  if (i < 0 || i > parent.live.length) fail('index for array insertion out of bounds');
  // Inserted tops at or after the index shift one slot right, highest first, before the new node lands.
  for (let k = maxSlot(parent); k >= i; k -= 1) {
    const stack = parent.slots.get(k);
    if (!stack?.at(-1)?.isNew) continue;
    const moved = stack.pop();
    if (stack.length === 0) parent.slots.delete(k);
    if (!parent.slots.has(k + 1)) parent.slots.set(k + 1, []);
    parent.slots.get(k + 1).push(moved);
  }
  const child = nodeOf(value);
  child.isNew = true;
  if (!parent.slots.has(i)) parent.slots.set(i, []);
  parent.slots.get(i).push(child);
  parent.live.splice(i, 0, value);
  parent.liveNodes.splice(i, 0, child);
}

/** The root after inserting `value` at `segs` (a fresh root when `segs` is empty). */
export function insertAt(root, segs, value) {
  if (value === NIL) fail('cannot insert nil value into EditTree');
  if (segs.length === 0) return nodeOf(value);
  const parent = unfoldPath(root, segs.slice(0, -1), segs.length === 1 ? 'deleted node encountered during insert operation' : NIL_VALUE);
  const seg = segs[segs.length - 1];
  if (parent.kind === 'scalar') expectedComposite(parent.stored);
  if (parent.kind === 'object') insertObject(parent, seg, value);
  else if (parent.kind === 'set') insertSet(parent, seg, value);
  else {
    arrayParts(parent);
    insertArray(parent, seg, value);
  }
  return root;
}

export function finish(root) {
  if (root.deleted) fail(NIL_VALUE);
  return materialize(root);
}
