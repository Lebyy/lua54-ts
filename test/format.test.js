import test from 'node:test';
import assert from 'node:assert/strict';
import { createVM } from '../src/index.js';
import { LuaRuntimeError } from '../src/values.js';

const vals = (src) => {
  const vm = createVM(src);
  vm.run();
  return vm.results;
};
const runErr = (src, re) => {
  const vm = createVM(src);
  assert.throws(() => vm.run(), (e) => e instanceof LuaRuntimeError && re.test(e.message));
};

test('format %d/%i: width, zero pad, sign flags, precision', () => {
  assert.deepEqual(vals('return string.format("%d|%5d|%-5d|%05d", 42, 42, 42, 42)'), ['42|   42|42   |00042']);
  assert.deepEqual(vals('return string.format("%+d %+d % d", 7, -7, 7)'), ['+7 -7  7']);
  assert.deepEqual(vals('return string.format("%.3d|%.0d", 7, 0)'), ['007|']);
  assert.deepEqual(vals('return string.format("%5.3d", -7)'), [' -007']);
});

test('format %u/%o/%x/%X: unsigned 64-bit and alternate form', () => {
  assert.deepEqual(vals('return string.format("%x|%X|%#x|%#X", 255, 255, 255, 255)'), ['ff|FF|0xff|0XFF']);
  assert.deepEqual(vals('return string.format("%o|%#o", 8, 8)'), ['10|010']);
  assert.deepEqual(vals('return string.format("%u", -1)'), ['18446744073709551615']);
  assert.deepEqual(vals('return string.format("%x", -1)'), ['ffffffffffffffff']);
});

test('format %f: precision, width, sign, alt form', () => {
  assert.deepEqual(vals('return string.format("%f|%.2f|%8.2f|%-8.2f|", 3.14159, 3.14159, 3.14159, 3.14159)'), ['3.141590|3.14|    3.14|3.14    |']);
  assert.deepEqual(vals('return string.format("%+.1f % .1f", 2.5, 2.5)'), ['+2.5  2.5']);
  assert.deepEqual(vals('return string.format("%#.0f|%05.1f", 3, 2.5)'), ['3.|002.5']);
});

test('format %e/%E: exponent form with two-digit exponent', () => {
  assert.deepEqual(vals('return string.format("%e|%E|%.2e", 1234.5, 1234.5, 0.00123)'), ['1.234500e+03|1.234500E+03|1.23e-03']);
  assert.deepEqual(vals('return string.format("%e", 0)'), ['0.000000e+00']);
});

test('format %g/%G: shortest form, trailing zeros trimmed', () => {
  assert.deepEqual(vals('return string.format("%g|%g|%g", 100000, 0.0001, 1.5)'), ['100000|0.0001|1.5']);
  assert.deepEqual(vals('return string.format("%g|%G", 1e20, 1e-7)'), ['1e+20|1E-07']);
  assert.deepEqual(vals('return string.format("%.3g|%#.3g", 1234, 1.5)'), ['1.23e+03|1.50']);
});

test('format %a/%A: hex float', () => {
  assert.deepEqual(vals('return string.format("%a", 1.0)'), ['0x1p+0']);
  assert.deepEqual(vals('return string.format("%a", 0.5)'), ['0x1p-1']);
  assert.deepEqual(vals('return string.format("%a", 0)'), ['0x0p+0']);
  assert.deepEqual(vals('return string.format("%A", 1.0)'), ['0X1P+0']);
  assert.deepEqual(vals('return string.format("%.2a", 1.5)'), ['0x1.80p+0']);
});

test('format %c/%s/%q and specials', () => {
  assert.deepEqual(vals('return string.format("%c%c", 65, 97)'), ['Aa']);
  assert.deepEqual(vals('return string.format("%s|%.3s|%5s", "hello", "hello", "hi")'), ['hello|hel|   hi']);
  assert.deepEqual(vals('return string.format("%q", "a\\nb\\t\\"c\\"")'), ['"a\\nb\\t\\"c\\""']);
  assert.deepEqual(vals('return string.format("%q %q %q", true, nil, 42)'), ['true nil 42']);
  assert.deepEqual(vals('return string.format("%s %s", 1.5, true)'), ['1.5 true']);
});

test('format infinity and nan', () => {
  assert.deepEqual(vals('return string.format("%f|%f|%g", math.huge, -math.huge, 0/0)'), ['inf|-inf|nan']);
  assert.deepEqual(vals('return string.format("%e", math.huge)'), ['inf']);
});

test('format errors: bad specifier, missing arg, non-integer for %d', () => {
  runErr('return string.format("%y", 1)', /invalid conversion/);
  runErr('return string.format("%d")', /number expected/);
  runErr('return string.format("%d", 3.9)', /no integer representation/);
  runErr('return string.format("%d", "x")', /number expected/);
});
