// Slice #20: __index/__newindex parity with PUC Lua 5.4.4.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-midx.lua
// into test/meta-index-golden-lua54.4.txt.
// Line format: M <id> <tag> <OK|ERR> <s:value | nil | n:number | error>
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'meta-index-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'M') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const BODY = {
  'idx:table': 'local t = setmetatable({}, {__index = {foo = "bar"}}) return t.foo',
  'idx:table-missing': 'local t = setmetatable({}, {__index = {foo = "bar"}}) return t.baz',
  'idx:own-key-wins': 'local t = setmetatable({foo = "own"}, {__index = {foo = "mt"}}) return t.foo',
  'idx:false-own-key': 'local t = setmetatable({foo = false}, {__index = {foo = "mt"}}) return tostring(t.foo)',
  'idx:function': 'local t = setmetatable({}, {__index = function(t, k) return "fn:" .. k end}) return t.foo',
  'idx:function-args': 'local t = setmetatable({}, {__index = function(t, k) return k .. ":" .. tostring(t == _G) end}) return t.zz',
  'idx:chain': 'local base = {deep = "D"} local mid = setmetatable({}, {__index = base}) local top = setmetatable({}, {__index = mid}) return top.deep',
  'idx:chain-fn': 'local mid = setmetatable({}, {__index = function(t, k) return "mid:" .. k end}) local top = setmetatable({}, {__index = mid}) return top.deep',
  'idx:chain-missing': 'local top = setmetatable({}, {__index = setmetatable({}, {__index = {a = 1}})}) return top.zz',
  'idx:rawget': 'local t = setmetatable({}, {__index = {foo = "bar"}}) return tostring(rawget(t, "foo"))',
  'idx:rawget-own': 'local t = setmetatable({x = 1}, {__index = {foo = "bar"}}) return tostring(rawget(t, "x"))',
  'idx:rawset': 'local t = setmetatable({}, {__index = {foo = "bar"}, __newindex = function() error("nope") end}) rawset(t, "foo", "raw") return t.foo',
  'new:table': 'local store = {} local t = setmetatable({}, {__newindex = store}) t.x = 5 return tostring(t.x) .. ":" .. tostring(store.x)',
  'new:function': 'local log = {} local t = setmetatable({}, {__newindex = function(t, k, v) log[#log+1] = k .. "=" .. tostring(v); rawset(t, k, v) end}) t.x = 1 t.y = 2 return table.concat(log, ",")',
  'new:existing-key-bypasses': 'local called = false local t = setmetatable({x = 1}, {__newindex = function() called = true end}) t.x = 2 return tostring(t.x) .. ":" .. tostring(called)',
  'new:novalue-does-not-trigger': 'local t = setmetatable({}, {__newindex = function(t, k, v) rawset(t, k, v) end}) t.x = 1 return tostring(t.x)',
  'new:chain': 'local base = {} local mid = setmetatable({}, {__newindex = base}) local top = setmetatable({}, {__newindex = mid}) top.k = "v" return tostring(rawget(top, "k")) .. ":" .. tostring(base.k)',
  'new:rawset': 'local called = false local t = setmetatable({}, {__newindex = function() called = true end}) rawset(t, "a", 1) return tostring(t.a) .. ":" .. tostring(called)',
  'idx:mt-table-with-mt': 'local inner = setmetatable({}, {__index = function(t, k) return "inner:" .. k end}) local t = setmetatable({}, {__index = inner}) return t.k',
  'err:idx-number': 'local t = setmetatable({}, {__index = 5}) return t.foo',
  'err:idx-string': 'local t = setmetatable({}, {__index = "abc"}) return t.foo',
  'err:newindex-number': 'local t = setmetatable({}, {__newindex = 5}) t.x = 1 return "ok"',
  'err:idx-nil': 'local x = nil return x.foo',
  'err:idx-number-val': 'local x = 5 return x.foo',
  'idx:string-lib': 'return ("abc"):upper()',
  'idx:fn-nil': 'local t = setmetatable({}, {__index = function() return nil end}) return tostring(t.foo)',
  'idx:chain3': 'local a = {k = "A"} local b = setmetatable({}, {__index = a}) local c = setmetatable({}, {__index = b}) local d = setmetatable({}, {__index = c}) return d.k',
  'new:nil-value': 'local store = {} local t = setmetatable({}, {__newindex = store}) t.x = 1 t.x = nil return tostring(store.x) .. ":" .. tostring(rawget(t, "x"))',
};

for (const c of cases) {
  test(`meta-index #${c.id} ${c.tag}`, () => {
    const body = BODY[c.tag];
    assert.ok(body, `missing body for ${c.tag}`);
    const vm = createVM(body);
    let ok = true;
    let err;
    try { vm.run(); } catch (e) { ok = false; err = e.message; }
    if (c.ok === 'ERR') {
      assert.equal(ok, false, `expected error, got ${JSON.stringify(vm.results)}`);
      assert.ok(err);
    } else {
      assert.equal(ok, true, `unexpected error: ${err}`);
      const r = vm.results[0];
      let s;
      if (r === null || r === undefined) s = 'nil';
      else if (typeof r === 'string') s = `s:${r}`;
      else s = String(r);
      if (c.val.startsWith('s:')) assert.equal(s, c.val);
      else assert.equal(s, c.val);
    }
  });
}
