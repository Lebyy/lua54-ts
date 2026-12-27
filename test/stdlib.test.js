import test from 'node:test';
import assert from 'node:assert/strict';
import { createVM } from '../src/index.js';
import { LuaRuntimeError } from '../src/values.js';

const vals = (src) => {
  const vm = createVM(src);
  vm.run();
  return vm.results;
};
const out = (src) => {
  const vm = createVM(src);
  vm.run();
  return vm.output.join('\n');
};

test('string.len/sub: code-unit lengths and 1-based, clamped, negative indices', () => {
  assert.deepEqual(vals('return string.len("hello"), string.len(""), string.len("héllo")'), [5n, 0n, 5n]);
  assert.deepEqual(vals('return string.sub("hello", 2, 4), string.sub("hello", -3), string.sub("hello", 2, -2)'), ['ell', 'llo', 'ell']);
  assert.deepEqual(vals('return string.sub("hello", 10), string.sub("hello", 0, 0), string.sub("hello", -99, 99)'), ['', '', 'hello']);
});

test('string.upper/lower/rep/reverse', () => {
  assert.deepEqual(vals('return string.upper("aBc"), string.lower("aBc")'), ['ABC', 'abc']);
  assert.deepEqual(vals('return string.rep("ab", 3), string.rep("x", 2, "-"), string.rep("x", 0), string.rep("x", -1)'), ['ababab', 'x-x', '', '']);
  assert.deepEqual(vals('return string.reverse("abc")'), ['cba']);
});

test('string.byte/char: multiple returns and round trip', () => {
  assert.deepEqual(vals('return string.byte("A")'), [65n]);
  assert.deepEqual(vals('return string.byte("abc", 1, 3)'), [97n, 98n, 99n]);
  assert.deepEqual(vals('return string.char(104, 105)'), ['hi']);
  assert.deepEqual(vals('return string.byte(string.char(0, 255), 1, 2)'), [0n, 255n]);
  assert.deepEqual(vals('return string.byte("")'), []);
});

test('string.format: integers, width, padding, %%, %s, %q', () => {
  assert.deepEqual(vals('return string.format("%d/%s/%05d", 7, "x", 42)'), ['7/x/00042']);
  assert.deepEqual(vals('return string.format("%x %X %#x %o", 255, 255, 255, 8)'), ['ff FF 0xff 10']);
  assert.deepEqual(vals('return string.format("%-4s|", "ab")'), ['ab  |']);
  assert.deepEqual(vals('return string.format("100%% %s", true)'), ['100% true']);
  assert.deepEqual(vals('return string.format("%q", "a\\"b\\nc")'), ['"a\\"b\\\nc"']);
  assert.deepEqual(vals('return string.format("%.2f %d", 3.14159, 3)'), ['3.14 3']);
  const vm = createVM('return string.format("%d", 3.9)');
  assert.throws(() => vm.run(), /number has no integer representation/);
});

test('string.find: plain substring, code-unit offsets, not found', () => {
  assert.deepEqual(vals('return string.find("hello", "ll")'), [3n, 4n]);
  assert.deepEqual(vals('return string.find("hello", "z")'), []);
  assert.deepEqual(vals('return string.find("hello", "l", 4)'), [4n, 4n]);
  assert.deepEqual(vals('return string.find("héllo", "l")'), [3n, 3n]);
});

test('table.insert/remove: sequence behaviour and bounds', () => {
  assert.deepEqual(vals(`
    local t = {1, 2, 3}
    table.insert(t, 4)
    table.insert(t, 2, 99)
    local r1 = table.remove(t)
    local r2 = table.remove(t, 2)
    return #t, t[1], t[2], t[3], r1, r2
  `), [3n, 1n, 2n, 3n, 4n, 99n]);
  assert.deepEqual(vals('local t = {1}\nreturn table.remove(t, 5)'), [null]);
  const vm = createVM('local t = {}\ntable.insert(t, 3, "x")');
  assert.throws(() => vm.run(), (e) => e instanceof LuaRuntimeError && /position out of bounds/.test(e.message));
});

test('table.concat with separators and type errors', () => {
  assert.deepEqual(vals('return table.concat({1, "a", 3.5}, "-")'), ['1-a-3.5']);
  assert.deepEqual(vals('return table.concat({"a", "b"}, ",", 2, 2)'), ['b']);
  const vm = createVM('return table.concat({1, {}})');
  assert.throws(() => vm.run(), (e) => e instanceof LuaRuntimeError && /invalid value/.test(e.message));
});

test('table.sort: default order and custom comparator', () => {
  assert.deepEqual(vals('local t = {3, 1, 2}\ntable.sort(t)\nreturn table.concat(t, ",")'), ['1,2,3']);
  assert.deepEqual(vals('local t = {"b", "c", "a"}\ntable.sort(t)\nreturn table.concat(t, ",")'), ['a,b,c']);
  assert.deepEqual(vals(`
    local t = {3, 1, 2}
    table.sort(t, function(a, b) return a > b end)
    return table.concat(t, ",")
  `), ['3,2,1']);
});

test('table.unpack returns all elements in range', () => {
  assert.deepEqual(vals('return table.unpack({10, 20, 30})'), [10n, 20n, 30n]);
  assert.deepEqual(vals('return table.unpack({10, 20, 30}, 2)'), [20n, 30n]);
  assert.deepEqual(vals('return table.unpack({10, 20, 30}, 2, 2)'), [20n]);
});

test('pairs/ipairs/next iterate tables; ipairs stops at nil', () => {
  assert.deepEqual(vals(`
    local t = {a = 1, b = 2}
    local sum = 0
    for k, v in pairs(t) do sum = sum + v end
    return sum
  `), [3n]);
  assert.deepEqual(vals(`
    local t = {10, 20, nil, 40}
    local sum = 0
    for i, v in ipairs(t) do sum = sum + v end
    return sum
  `), [30n]);
  assert.deepEqual(vals('return next({})'), []);
  assert.deepEqual(vals('local t = {x = 5}\nlocal k, v = next(t)\nreturn k, v'), ['x', 5n]);
});

test('string library works through the method-call syntax', () => {
  assert.deepEqual(vals('return ("hello"):upper(), ("abc"):sub(2, 3)'), ['HELLO', 'bc']);
});

test('stdlib calls are visible to rewind and replayed identically', () => {
  const vm = createVM(`
    local t = {3, 1, 2}
    table.sort(t)
    local s = table.concat(t, ",")
    return s
  `);
  vm.run();
  assert.equal(vm.result, '1,2,3');
  assert.equal(vm.rewind(2), true);
  vm.run();
  assert.equal(vm.result, '1,2,3');
});

test('print output from the demo-style script stays consistent', () => {
  assert.equal(out('print(string.format("%s=%d", "x", 4))'), 'x=4');
});
