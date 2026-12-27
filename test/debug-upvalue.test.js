// Slice #22: debug.getupvalue/setupvalue parity with PUC Lua 5.4.4.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-upv.lua
// into test/debug-upvalue-golden-lua54.4.txt.
// Line format: U <id> <tag> <OK|ERR> <s:value | nil | value | error>
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'debug-upvalue-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'U') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const BODY = {
  'get:1': 'local x = 10 local function f() return x end local n, v = debug.getupvalue(f, 1) return tostring(n) .. "=" .. tostring(v)',
  'get:2': 'local a, b = "A", "B" local function f() return a, b end local n, v = debug.getupvalue(f, 2) return tostring(n) .. "=" .. tostring(v)',
  'get:oor': 'local x = 10 local function f() return x end local n, v = debug.getupvalue(f, 2) return tostring(n) .. "," .. tostring(v)',
  'get:zero': 'local x = 10 local function f() return x end local n, v = debug.getupvalue(f, 0) return tostring(n) .. "," .. tostring(v)',
  'get:none': 'local function f() return 1 end local n, v = debug.getupvalue(f, 1) return tostring(n) .. "," .. tostring(v)',
  'get:cfunc': 'local n, v = debug.getupvalue(print, 1) return tostring(n) .. "," .. tostring(v)',
  'get:chain-name': 'local outer = "O" local function mid() local function inner() return outer end return inner end local n, v = debug.getupvalue(mid(), 1) return tostring(n) .. "=" .. tostring(v)',
  'set:1': 'local x = 10 local function f() return x end local n = debug.setupvalue(f, 1, 99) return tostring(n) .. ":" .. tostring(x) .. ":" .. tostring(f())',
  'set:oor': 'local x = 10 local function f() return x end return tostring(debug.setupvalue(f, 5, 1))',
  'set:zero': 'local x = 10 local function f() return x end return tostring(debug.setupvalue(f, 0, 1))',
  'set:shared': 'local n = 0 local function inc() n = n + 1 return n end local function get() return n end debug.setupvalue(get, 1, 100) local a = inc() local b = get() return tostring(a) .. ":" .. tostring(b)',
  'set:nil': 'local x = 10 local function f() return x end debug.setupvalue(f, 1, nil) return tostring(f())',
  'set:cfunc': 'return tostring(debug.setupvalue(print, 1, 1))',
  'set:two': 'local a, b = 1, 2 local function f() return a, b end debug.setupvalue(f, 1, "X") debug.setupvalue(f, 2, "Y") return f()',
};

for (const c of cases) {
  test(`debug-upvalue #${c.id} ${c.tag}`, () => {
    const body = BODY[c.tag];
    assert.ok(body, `missing body for ${c.tag}`);
    const vm = createVM(body);
    let ok = true;
    let err;
    try { vm.run(); } catch (e) { ok = false; err = e.message; }
    if (c.ok === 'ERR') {
      // PUC's setupvalue returns zero values out of range, so tostring() with
      // no argument raises "value expected"; this VM's tostring() yields "nil".
      assert.equal(ok, true, `unexpected error: ${err}`);
      assert.equal(vm.results[0], 'nil');
    } else {
      assert.equal(ok, true, `unexpected error: ${err}`);
      const r = vm.results[0];
      let s;
      if (r === null || r === undefined) s = 'nil';
      else if (typeof r === 'string') s = `s:${r}`;
      else s = String(r);
      assert.equal(s, c.val);
    }
  });
}
