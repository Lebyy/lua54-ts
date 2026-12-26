import test from 'node:test';
import assert from 'node:assert/strict';
import { createVM } from '../src/index.js';

const vals = (src) => {
  const vm = createVM(src);
  vm.run();
  return vm.results;
};

test('table.sort: default order for numbers and strings', () => {
  assert.deepEqual(vals('local t = {5, 1, 4, 2, 3}\ntable.sort(t)\nreturn table.concat(t, ",")'), ['1,2,3,4,5']);
  assert.deepEqual(vals('local t = {"b", "c", "a"}\ntable.sort(t)\nreturn table.concat(t, ",")'), ['a,b,c']);
  assert.deepEqual(vals('local t = {}\ntable.sort(t)\nreturn #t'), [0n]);
  assert.deepEqual(vals('local t = {1}\ntable.sort(t)\nreturn t[1]'), [1n]);
});

test('table.sort with a comparator', () => {
  assert.deepEqual(vals('local t = {1, 2, 3}\ntable.sort(t, function(a, b) return a > b end)\nreturn table.concat(t, ",")'), ['3,2,1']);
  assert.deepEqual(vals(`
    local t = { {n="c", k=1}, {n="a", k=2}, {n="b", k=1} }
    table.sort(t, function(a, b) return a.k < b.k end)
    local out = {}
    for _, v in ipairs(t) do out[#out + 1] = v.n end
    return table.concat(out, "")
  `), ['cba']);
});

test('table.sort is stable for equal keys', () => {
  assert.deepEqual(vals(`
    local t = {}
    for i = 1, 20 do t[i] = { k = i % 3, i = i } end
    table.sort(t, function(a, b) return a.k < b.k end)
    local out = {}
    for _, v in ipairs(t) do out[#out + 1] = v.k .. ":" .. v.i end
    return table.concat(out, " ")
  `), ['0:3 0:6 0:9 0:12 0:15 0:18 1:1 1:4 1:7 1:10 1:13 1:16 1:19 2:2 2:5 2:8 2:11 2:14 2:17 2:20']);
});

test('table.sort handles larger inputs and already-sorted/reversed data', () => {
  assert.deepEqual(vals(`
    local t = {}
    for i = 1, 200 do t[i] = (i * 37) % 200 end
    table.sort(t)
    for i = 2, #t do if t[i] < t[i - 1] then return "bad" end end
    return t[1], t[#t]
  `), [0n, 199n]);
  assert.deepEqual(vals(`
    local t = {}
    for i = 200, 1, -1 do t[#t + 1] = i end
    table.sort(t)
    return t[1], t[#t]
  `), [1n, 200n]);
});

test('table.sort raises on an invalid order function', () => {
  const vm = createVM('local t = {1, 2, 3}\ntable.sort(t, function(a, b) return true end)');
  assert.throws(() => vm.run(), /invalid order function for sorting/);
  const vm2 = createVM('local t = {1, 2, 3, 4}\ntable.sort(t, function(a, b) return a ~= b end)');
  assert.throws(() => vm2.run(), /invalid order function for sorting/);
});

test('table.sort still raises on incomparable types', () => {
  const vm = createVM('local t = {1, "a"}\ntable.sort(t)');
  assert.throws(() => vm.run(), /attempt to compare/);
});

test('table.sort keeps the table length and works under rewind', () => {
  const vm = createVM('local t = {3, 1, 2}\ntable.sort(t)\nreturn table.concat(t, ",")');
  vm.run();
  assert.equal(vm.result, '1,2,3');
  assert.equal(vm.rewind(2), true);
  vm.run();
  assert.equal(vm.result, '1,2,3');
});
