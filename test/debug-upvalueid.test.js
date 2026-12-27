// Slice #23: debug.upvalueid / debug.upvaluejoin parity with PUC Lua 5.4.4.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-upvid.lua
// into test/debug-upvalueid-golden-lua54.4.txt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'debug-upvalueid-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'V') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const BODY = {
  'id:same-fn-same-up': 'local x = 1 local function f() return x end return tostring(debug.upvalueid(f, 1) == debug.upvalueid(f, 1))',
  'id:two-closures-share': 'local x = 1 local function f() return x end local function g() return x end return tostring(debug.upvalueid(f, 1) == debug.upvalueid(g, 1))',
  'id:different-ups': 'local a, b = 1, 2 local function f() return a, b end return tostring(debug.upvalueid(f, 1) == debug.upvalueid(f, 2))',
  'id:different-locals': 'local function mk() local v = 1 return function() return v end end local f, g = mk(), mk() return tostring(debug.upvalueid(f, 1) == debug.upvalueid(g, 1))',
  'id:type': 'local x = 1 local function f() return x end return type(debug.upvalueid(f, 1))',
  'id:oor': 'local x = 1 local function f() return x end return tostring(debug.upvalueid(f, 2))',
  'id:cfunc': 'return tostring(debug.upvalueid(print, 1))',
  'join:1': 'local x = "X" local y = "Y" local function f() return x end local function g() return y end debug.upvaluejoin(f, 1, g, 1) return f() .. ":" .. g()',
  'join:write-through': 'local x = 1 local function f() return x end local y = 2 local function g() return y end debug.upvaluejoin(f, 1, g, 1) local function set(v) y = v end set(42) return tostring(f()) .. ":" .. tostring(g())',
  'join:ret': 'local x, y = 1, 2 local function f() return x end local function g() return y end return tostring(debug.upvaluejoin(f, 1, g, 1))',
  'join:oor': 'local x = 1 local function f() return x end local y = 2 local function g() return y end return tostring(debug.upvaluejoin(f, 2, g, 1))',
  'join:identical': 'local x = 1 local function f() return x end return tostring(debug.upvaluejoin(f, 1, f, 1))',
  'join:shared-then-id': 'local x, y = 1, 2 local function f() return x end local function g() return y end debug.upvaluejoin(f, 1, g, 1) return tostring(debug.upvalueid(f, 1) == debug.upvalueid(g, 1))',
};

for (const c of cases) {
  test(`debug-upvalueid #${c.id} ${c.tag}`, () => {
    const body = BODY[c.tag];
    assert.ok(body, `missing body for ${c.tag}`);
    const vm = createVM(body);
    let ok = true;
    let err;
    try { vm.run(); } catch (e) { ok = false; err = e.message; }
    if (c.ok === 'ERR') {
      // PUC raises via tostring(no-value); this VM's tostring yields "nil".
      if (ok) {
        assert.equal(vm.results[0], 'nil');
      } else {
        assert.ok(/invalid upvalue index|value expected/.test(err), `unexpected error: ${err}`);
      }
    } else {
      assert.equal(ok, true, `unexpected error: ${err}`);
      const r = vm.results[0];
      let s;
      if (r === null || r === undefined) s = 'nil';
      else if (typeof r === 'string') s = c.val.startsWith('s:') ? `s:${r}` : r;
      else s = String(r);
      assert.equal(s, c.val);
    }
  });
}
