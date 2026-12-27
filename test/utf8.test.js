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

test('utf8.len counts characters, not bytes or code units', () => {
  assert.deepEqual(vals('return utf8.len("abc")'), [3n]);
  assert.deepEqual(vals('return utf8.len("héllo")'), [5n]);
  assert.deepEqual(vals('return utf8.len("")'), [0n]);
  assert.deepEqual(vals('return utf8.len("😀")'), [1n]);
});

test('utf8.len with ranges', () => {
  assert.deepEqual(vals('return utf8.len("héllo", 1, 3)'), [2n]);
  assert.deepEqual(vals('return utf8.len("héllo", -3)'), [3n]);
  assert.deepEqual(vals('return utf8.len("héllo", 4)'), [3n]);
});

test('utf8.len reports the position of an invalid byte', () => {
  assert.deepEqual(vals('return utf8.len("a\\u{D800}b")'), [null, 2n]);
  assert.deepEqual(vals('return utf8.len("\\u{DC00}")'), [null, 1n]);
});

test('utf8.char builds strings from codepoints', () => {
  assert.deepEqual(vals('return utf8.char(72, 233)'), ['Hé']);
  assert.deepEqual(vals('return utf8.char(0x1F600)'), ['😀']);
  assert.deepEqual(vals('return utf8.char()'), ['']);
  assert.deepEqual(vals('return utf8.char(0x110000)'), ['\xf4\x90\x80\x80']);
  assert.deepEqual(vals('return utf8.char(0xD800)'), ['\xed\xa0\x80']);
});

test('utf8.codepoint returns one or many codepoints', () => {
  assert.deepEqual(vals('return utf8.codepoint("héllo")'), [104n]);
  assert.deepEqual(vals('return utf8.codepoint("héllo", 1, 3)'), [104n, 233n]);
  assert.deepEqual(vals('return utf8.codepoint("😀")'), [128512n]);
  assert.deepEqual(vals('return utf8.codepoint("héllo", 2, 2)'), [233n]);
  assert.deepEqual(vals('return utf8.codepoint("abc", -1)'), [99n]);
});

test('utf8.codepoint raises on an invalid byte', () => {
  runErr('return utf8.codepoint("a\\u{D800}b", 1, 3)', /invalid UTF-8 code at position 2/);
});

test('utf8.codes iterates byte positions and codepoints', () => {
  assert.deepEqual(vals(`
    local out = {}
    for p, c in utf8.codes("hé") do out[#out + 1] = p .. ":" .. c end
    return table.concat(out, ",")
  `), ['1:104,2:233']);
  assert.deepEqual(vals(`
    local out = {}
    for p, c in utf8.codes("😀!") do out[#out + 1] = p .. ":" .. c end
    return table.concat(out, ",")
  `), ['1:128512,5:33']);
  assert.deepEqual(vals(`
    local n = 0
    for _ in utf8.codes("") do n = n + 1 end
    return n
  `), [0n]);
});

test('utf8.offset: forward, backward, relative', () => {
  assert.deepEqual(vals('return utf8.offset("héllo", 1)'), [1n]);
  assert.deepEqual(vals('return utf8.offset("héllo", 2)'), [2n]);
  assert.deepEqual(vals('return utf8.offset("héllo", 3)'), [4n]);
  assert.deepEqual(vals('return utf8.offset("héllo", -1)'), [6n]);
  assert.deepEqual(vals('return utf8.offset("héllo", -2)'), [5n]);
  assert.deepEqual(vals('return utf8.offset("héllo", 0, 3)'), [2n]);
  assert.deepEqual(vals('return utf8.offset("abc", 5)'), [null]);
  assert.deepEqual(vals('return utf8.offset("abc", 0)'), [1n]);
});

test('utf8 works with rewind', () => {
  const vm = createVM('local n = utf8.len("héllo")\nreturn n');
  vm.run();
  assert.equal(vm.result, 5n);
  assert.equal(vm.rewind(2), true);
  vm.run();
  assert.equal(vm.result, 5n);
});

test('os.time returns seconds; table form round-trips a date', () => {
  const r = vals('return os.time() > 1700000000, type(os.time())');
  assert.deepEqual(r, [true, 'number']);
  assert.deepEqual(vals(`
    local t = os.time({ year = 2026, month = 1, day = 1, hour = 0, min = 0, sec = 0 })
    return type(t), t > 1700000000
  `), ['number', true]);
  assert.deepEqual(vals(`
    local t = os.time({ year = 2026, month = 1, day = 1, hour = 0, min = 0, sec = 0 })
    local d = os.date("*t", t)
    return d.year, d.month, d.day, d.hour, d.min, d.sec
  `), [2026n, 1n, 1n, 0n, 0n, 0n]);
});

test('os.clock is a non-negative number', () => {
  assert.deepEqual(vals('return os.clock() >= 0, type(os.clock())'), [true, 'number']);
});

test('os.date formats the common specifiers', () => {
  const r = vals('local t = os.time({ year = 2026, month = 3, day = 7, hour = 9, min = 5, sec = 2 })\nreturn os.date("%Y-%m-%d %H:%M:%S", t)');
  assert.deepEqual(r, ['2026-03-07 09:05:02']);
  const r2 = vals('local t = os.time({ year = 2026, month = 3, day = 7, hour = 9, min = 5, sec = 2 })\nreturn os.date("%Y/%m/%d", t)');
  assert.deepEqual(r2, ['2026/03/07']);
  const r3 = vals('local t = os.time({ year = 2026, month = 3, day = 7, hour = 9, min = 5, sec = 2 })\nreturn os.date("!%Y", t)');
  assert.deepEqual(r3, ['2026']);
});

test('os.getenv and os.difftime', () => {
  assert.deepEqual(vals('return os.getenv("PATH") ~= nil, os.getenv("LUA54_TS_NOPE_XYZ")'), [true, null]);
  assert.deepEqual(vals('return os.difftime(100, 40), os.difftime(40, 100)'), [60, -60]);
});
