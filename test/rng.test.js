// math.random / math.randomseed parity with PUC Lua 5.4 (xoshiro256**).
//
// Reference vectors were captured from real Lua 5.4.4 (Debian lua5.4 package,
// `Lua 5.4.4  Copyright (C) 1994-2022 Lua.org, PUC-Rio`) running inside a
// container: for each seed a fresh interpreter prints math.random() x5,
// math.random(100) x5, math.random(1,6) x5 and math.random(0) x3 after
// math.randomseed(seed). The generator in src/stdlib.js follows
// lua-5.4.4/src/lmathlib.c: nextrand (xoshiro256**), setseed (state
// {n1, 0xff, n2, 0} then 16 discarded draws), I2d (top 53 bits) and project().
import test from 'node:test';
import assert from 'node:assert/strict';
import { createVM } from '../src/index.js';
import { LuaRuntimeError } from '../src/values.js';

const vals = (src) => {
  const vm = createVM(src);
  vm.run();
  return vm.results;
};

// seed -> { floats (%.17g), ints(100), ranges(1,6), full(0) }
const REF = {
  42: {
    floats: ['0.93081217803956817', '0.45178389935924312', '0.54688311243421495', '0.79358935263827257', '0.61731763595847267'],
    ints: [50n, 76n, 86n, 54n, 64n],
    ranges: [6n, 2n, 4n, 6n, 6n],
    full: [-1276290044721465627n, 8333941968102511665n, -8358531260401861301n],
  },
  1: {
    floats: ['0.81558781554723059', '0.98657750643457565', '0.079330719590026022', '0.49864849323368698', '0.59181018547898889'],
    ints: [30n, 34n, 45n, 87n, 94n],
    ranges: [6n, 2n, 5n, 6n, 1n],
    full: [-3401804370673955427n, -247601303632394777n, 1463393481460428193n],
  },
  0: {
    floats: ['0.2469118419609948', '0.23482927841848023', '0.069275939529084729', '0.58646399553479667', '0.47417539461322067'],
    ints: [66n, 9n, 44n, 22n, 48n],
    ranges: [2n, 1n, 4n, 6n, 5n],
    full: [4554719557422691265n, 4331835599999590920n, 1277915526958806955n],
  },
  12345: {
    floats: ['0.87460442174732167', '0.40364110609593384', '0.66623531969835881', '0.25568534734156134', '0.74194905034450687'],
    ints: [15n, 91n, 95n, 19n, 40n],
    ranges: [2n, 3n, 3n, 2n, 1n],
    full: [-2313140140001975191n, 7445864181780737398n, -6156871638367861746n],
  },
  7: {
    floats: ['0.77898184896708966', '0.38808095006412724', '0.74830981146053188', '0.36610929344954557', '0.016710592659205381'],
    ints: [64n, 88n, 27n, 58n, 58n],
    ranges: [3n, 2n, 2n, 6n, 6n],
    full: [-4077065267748579521n, 7158829965715012823n, -4642864493851272806n],
  },
};

for (const [seed, ref] of Object.entries(REF)) {
  test(`math.random() floats match PUC Lua 5.4 for seed ${seed}`, () => {
    const out = vals(`math.randomseed(${seed})\nreturn math.random(), math.random(), math.random(), math.random(), math.random()`);
    // %.17g round-trips binary64, so parse the Lua text and compare exactly.
    out.forEach((v, i) => assert.equal(v, Number(ref.floats[i]), `draw ${i + 1}`));
  });
  test(`math.random(100) matches PUC Lua 5.4 for seed ${seed}`, () => {
    const out = vals(`math.randomseed(${seed})\nreturn math.random(100), math.random(100), math.random(100), math.random(100), math.random(100)`);
    assert.deepEqual(out, ref.ints);
  });
  test(`math.random(1,6) matches PUC Lua 5.4 for seed ${seed}`, () => {
    const out = vals(`math.randomseed(${seed})\nreturn math.random(1,6), math.random(1,6), math.random(1,6), math.random(1,6), math.random(1,6)`);
    assert.deepEqual(out, ref.ranges);
  });
  test(`math.random(0) full-range integer matches PUC Lua 5.4 for seed ${seed}`, () => {
    const out = vals(`math.randomseed(${seed})\nreturn math.random(0), math.random(0), math.random(0)`);
    assert.deepEqual(out, ref.full);
    assert.ok(out.every((v) => typeof v === 'bigint'));
  });
}

test('math.randomseed returns the two seed parts and resets the stream', () => {
  const out = vals('math.randomseed(42)\nlocal first = math.random()\nlocal a, b = math.randomseed(12345)\nlocal x = math.random()\nlocal c, d = math.randomseed(42)\nlocal y = math.random()\nreturn a, b, c, d, x == y, y == first');
  assert.deepEqual(out, [12345n, 0n, 42n, 0n, false, true]);
});

test('math.randomseed(n1, n2) accepts a second seed part', () => {
  const one = vals('math.randomseed(42, 0)\nreturn math.random(), math.random()');
  const two = vals('math.randomseed(7, 99)\nreturn math.random(), math.random()');
  assert.notDeepEqual(one, []);
  assert.equal(one.length, 2);
  assert.notDeepEqual(one, two);
  assert.equal(two.length, 2);
});

test('math.random range forms: 1-arg, 2-arg, negative and wide intervals', () => {
  assert.deepEqual(vals('math.randomseed(42)\nreturn math.random(1)'), [1n]);
  const neg = vals('math.randomseed(42)\nlocal r = {}\nfor i = 1, 200 do r[i] = math.random(-5, 5) end\nreturn math.min(table.unpack(r)), math.max(table.unpack(r))');
  assert.deepEqual(neg, [-5n, 5n]);
  const wide = vals('math.randomseed(42)\nreturn math.random(-9007199254740992, 9007199254740993)');
  assert.equal(typeof wide[0], 'bigint');
  assert.ok(wide[0] >= -9007199254740992n && wide[0] <= 9007199254740993n);
  const big = vals('math.randomseed(42)\nreturn math.random(math.mininteger, math.maxinteger)');
  assert.equal(typeof big[0], 'bigint');
});

test('math.random rejects empty intervals and wrong arg counts', () => {
  for (const src of ['return math.random(5, 3)', 'return math.random(-1)', 'return math.random(1, 2, 3)']) {
    const vm = createVM(src);
    assert.throws(() => vm.run(), (e) => e instanceof LuaRuntimeError);
  }
  // math.random(0) is legal in 5.4 (full-range integer), not an error
  assert.equal(typeof vals('math.randomseed(1)\nreturn math.random(0)')[0], 'bigint');
  assert.equal(typeof vals('math.randomseed(1)\nreturn math.random()')[0], 'number');
  assert.equal(typeof vals('math.randomseed(1)\nreturn math.random(10)')[0], 'bigint');
});

test('projection is unbiased for power-of-two intervals', () => {
  const out = vals('math.randomseed(12345)\nlocal c = {}\nfor i = 1, 4000 do local v = math.random(0) & 3\nc[v] = (c[v] or 0) + 1 end\nreturn c[0], c[1], c[2], c[3]');
  for (const n of out) assert.ok(n > 850n && n < 1150n, `bucket ${n}`);
});

test('math.random works under rewind', () => {
  const vm = createVM('math.randomseed(42)\nlocal a = math.random(100)\nlocal b = math.random(100)\nreturn a, b');
  vm.run();
  const [a, b] = vm.results;
  assert.equal(vm.rewind(2), true);
  vm.run();
  assert.deepEqual(vm.results, [a, b]);
});
