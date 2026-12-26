import test from 'node:test';
import assert from 'node:assert/strict';
import { createVM } from '../src/index.js';

const vals = (src) => {
  const vm = createVM(src);
  vm.run();
  return vm.results;
};

test('table.pack stores values and the n field', () => {
  assert.deepEqual(vals('local t = table.pack(10, nil, 30)\nreturn t.n, t[1], t[2], t[3]'), [3n, 10n, null, 30n]);
  assert.deepEqual(vals('local t = table.pack()\nreturn t.n, #t'), [0n, 0n]);
  assert.deepEqual(vals('local t = table.pack(1, 2)\nreturn #t, t.n'), [2n, 2n]);
});

test('table.pack + table.unpack round-trip incl. multiple returns', () => {
  assert.deepEqual(vals('local t = table.pack(1, 2, 3)\nreturn table.unpack(t)'), [1n, 2n, 3n]);
  assert.deepEqual(vals('local t = table.pack(7, 8, 9)\nreturn table.unpack(t, 1, t.n)'), [7n, 8n, 9n]);
  assert.deepEqual(vals('local t = {1, 2, 3}\nreturn table.unpack(t, -1, 2)'), [null, null, 1n, 2n]);
  assert.deepEqual(vals('return table.unpack({}, 1, 0)'), []);
});

test('table.move copies a range and returns the destination', () => {
  assert.deepEqual(vals(`
    local a = {1, 2, 3, 4, 5}
    local b = {}
    table.move(a, 2, 4, 1, b)
    return b[1], b[2], b[3]
  `), [2n, 3n, 4n]);
  assert.deepEqual(vals(`
    local a = {1, 2, 3}
    local b = table.move(a, 1, 3, 1)
    return b == a
  `), [true]);
});

test('table.move handles overlapping ranges in the same table', () => {
  assert.deepEqual(vals(`
    local a = {1, 2, 3, 4, 5}
    table.move(a, 1, 3, 3)  -- shift right, overlap
    return table.concat(a, ",")
  `), ['1,2,1,2,3']);
  assert.deepEqual(vals(`
    local a = {1, 2, 3, 4, 5}
    table.move(a, 3, 5, 1)  -- shift left, overlap
    return table.concat(a, ",")
  `), ['3,4,5,4,5']);
});

test('table.move with negative indices and empty ranges', () => {
  assert.deepEqual(vals(`
    local a = {1, 2, 3, 4, 5}
    table.move(a, -3, -1, 1)
    return table.concat(a, ",")
  `), ['3,4,5,4,5']);
  assert.deepEqual(vals(`
    local a = {1, 2, 3}
    table.move(a, 2, 1, 1)
    return table.concat(a, ",")
  `), ['1,2,3']);
});

test('table.move to a negative destination index', () => {
  assert.deepEqual(vals(`
    local a = {1, 2, 3}
    local b = {}
    table.move(a, 1, 3, -2, b)
    return b[-2], b[-1], b[0]
  `), [1n, 2n, 3n]);
});
