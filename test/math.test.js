import test from 'node:test';
import assert from 'node:assert/strict';
import { createVM } from '../src/index.js';
import { LuaRuntimeError } from '../src/values.js';

const vals = (src) => {
  const vm = createVM(src);
  vm.run();
  return vm.results;
};
const runErr = (src) => {
  const vm = createVM(src);
  assert.throws(() => vm.run(), (e) => e instanceof LuaRuntimeError);
};

test('math.abs keeps integer/float subtypes', () => {
  assert.deepEqual(vals('return math.abs(-7), math.abs(-2.5), math.abs(3)'), [7n, 2.5, 3n]);
  assert.deepEqual(vals('return math.type(math.abs(-7)), math.type(math.abs(-2.5))'), ['integer', 'float']);
});

test('math.floor/ceil return integers', () => {
  assert.deepEqual(vals('return math.floor(3.7), math.ceil(3.2), math.floor(-3.7), math.ceil(-3.2)'), [3n, 4n, -4n, -3n]);
  assert.deepEqual(vals('return math.floor(5), math.ceil(5), math.floor(5.0)'), [5n, 5n, 5n]);
  assert.deepEqual(vals('return math.type(math.floor(3.7))'), ['integer']);
});

test('math.max/min accept varargs and mixed number types', () => {
  assert.deepEqual(vals('return math.max(1, 9, 4), math.min(1, 9, 4), math.max(2.5, 2), math.min(-1, -2)'), [9n, 1n, 2.5, -2n]);
  assert.deepEqual(vals('return math.max(3)'), [3n]);
  runErr('return math.max()');
  runErr('return math.min()');
});

test('math.sqrt, fmod, modf', () => {
  assert.deepEqual(vals('return math.sqrt(9), math.sqrt(2) > 1.41'), [3, true]);
  assert.deepEqual(vals('return math.fmod(7, 3), math.fmod(-7, 3), math.fmod(7, -3)'), [1, -1, 1]);
  assert.deepEqual(vals('return math.fmod(7.5, 2)'), [1.5]);
  assert.deepEqual(vals('return math.modf(3.7)'), [3, 3.7 - 3]);
  assert.deepEqual(vals('return math.modf(-3.7)'), [-3, -3.7 + 3]);
});

test('math.tointeger/type and constants', () => {
  assert.deepEqual(vals('return math.tointeger(3.0), math.tointeger(3.5), math.tointeger("x")'), [3n, null, null]);
  assert.deepEqual(vals('return math.type(1), math.type(1.0), math.type("1")'), ['integer', 'float', null]);
  assert.deepEqual(vals('return math.pi > 3.14 and math.pi < 3.15, math.huge > 1e300'), [true, true]);
  assert.deepEqual(vals('return math.maxinteger, math.mininteger'), [2n ** 63n - 1n, -(2n ** 63n)]);
});

test('math.randomseed is deterministic; random ranges are inclusive', () => {
  const a = vals('math.randomseed(42)\nreturn math.random(), math.random(), math.random()');
  const b = vals('math.randomseed(42)\nreturn math.random(), math.random(), math.random()');
  assert.deepEqual(a, b);
  assert.ok(a.every((v) => typeof v === 'number' && v >= 0 && v < 1));
  const r = vals('math.randomseed(7)\nreturn math.random(1, 6), math.random(1, 6), math.random(1, 6), math.random(10)');
  assert.ok(r.slice(0, 3).every((v) => v >= 1n && v <= 6n));
  assert.ok(r[3] >= 1n && r[3] <= 10n);
  const c = vals('math.randomseed(7)\nreturn math.random(1, 6), math.random(1, 6), math.random(1, 6), math.random(10)');
  assert.deepEqual(c, r);
});

test('math.random argument errors', () => {
  // math.random(0) is legal in Lua 5.4 (full-range integer); empty ranges error.
  assert.equal(typeof vals('math.randomseed(1)\nreturn math.random(0)')[0], 'bigint');
  runErr('return math.random(5, 1)');
  runErr('return math.random(-1)');
});

test('math errors on non-numbers', () => {
  runErr('return math.abs("x")');
  runErr('return math.floor({})');
});

test('float formatting: integral floats keep a .0 suffix', () => {
  assert.deepEqual(vals('return tostring(3.0), tostring(3), tostring(3.5)'), ['3.0', '3', '3.5']);
  assert.deepEqual(vals('return tostring(1/2), tostring(2^10), tostring(-0.0)'), ['0.5', '1024.0', '-0.0']);
});

test('math library works under rewind', () => {
  const vm = createVM('local s = 0\nfor i = 1, 4 do s = s + math.floor(i / 2) end\nreturn s');
  vm.run();
  assert.equal(vm.result, 4n);
  assert.equal(vm.rewind(3), true);
  vm.run();
  assert.equal(vm.result, 4n);
});

test('tonumber with bases and tostring of numbers', () => {
  assert.deepEqual(vals('return tonumber("ff", 16), tonumber("101", 2), tonumber("z", 36), tonumber("-10", 8)'), [255n, 5n, 35n, -8n]);
  assert.deepEqual(vals('return tonumber("1e3"), tonumber("0x10"), tonumber(""), tonumber(" 12 ")'), [1000, 16n, null, 12n]);
  assert.deepEqual(vals('return tonumber("2", 2), tonumber("x", 16), tonumber("g", 16)'), [null, null, null]);
  const vm = createVM('return tonumber("10", 1)');
  assert.throws(() => vm.run(), (e) => e instanceof LuaRuntimeError && /base out of range/.test(e.message));
});

test('tostring on all value kinds', () => {
  assert.deepEqual(vals('return tostring(nil), tostring(true), tostring(1.25), tostring("x")'), ['nil', 'true', '1.25', 'x']);
  assert.deepEqual(vals('return tostring(math.huge), tostring(-math.huge)'), ['inf', '-inf']);
});

test('varargs errors: select on non-number, ... outside a vararg function', () => {
  const vm = createVM('local function f(...) return select("x", ...) end\nreturn f(1)');
  assert.throws(() => vm.run(), (e) => e instanceof LuaRuntimeError && /number expected/.test(e.message));
  assert.throws(() => createVM('local function f() return ... end\nreturn f(1)'), /outside a vararg function/);
  const ok = createVM('local function f() return select("#", 1) end\nreturn f()');
  ok.run();
  assert.deepEqual(ok.results, [1n]);
});
