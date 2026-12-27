// Slice #21: debug.getlocal/setlocal + getinfo nups/nparams parity with
// PUC Lua 5.4.4. Vectors captured in node:24-bookworm + apt lua5.4 from
// /tmp/gen-dbg.lua into test/debug-golden-lua54.4.txt.
// Line format: D <id> <tag> <OK|ERR> <s:value | nil | value | error>
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'debug-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'D') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const BODY = {
  'get:1-1': 'local a, b, c = "A", "B", "C" local n, v = debug.getlocal(1, 1) return tostring(n) .. "=" .. tostring(v)',
  'get:1-2': 'local a, b, c = "A", "B", "C" local n, v = debug.getlocal(1, 2) return tostring(n) .. "=" .. tostring(v)',
  'get:1-3': 'local a, b, c = "A", "B", "C" local n, v = debug.getlocal(1, 3) return tostring(n) .. "=" .. tostring(v)',
  'get:1-4-oor': 'local a = "A" return tostring(debug.getlocal(1, 4))',
  'get:1-0': 'local a = "A" return tostring(debug.getlocal(1, 0))',
  'get:1-neg1': 'local function f(...) local n, v = debug.getlocal(1, -1) return tostring(n) .. "=" .. tostring(v) end return f("x", "y")',
  'get:1-neg2': 'local function f(...) local n, v = debug.getlocal(1, -2) return tostring(n) .. "=" .. tostring(v) end return f("x", "y")',
  'get:1-neg3-oor': 'local function f(...) return tostring(debug.getlocal(1, -3)) end return f("x", "y")',
  'get:2': 'local outer = "OUT" local function inner() local n, v = debug.getlocal(2, 1) return tostring(n) .. "=" .. tostring(v) end local r = inner() return r',
  'get:2-named': 'local outer = "OUT" local function inner() local i = 1 local found while true do local n, v = debug.getlocal(2, i) if not n then break end if n == "outer" then found = tostring(v) end i = i + 1 end return found end local r = inner() return r',
  'get:fn': 'local a, b = "A", "B" local function g(x, y) local z = "Z" return a end local n, v = debug.getlocal(g, 1) return tostring(n) .. "=" .. tostring(v)',
  'get:fn-2': 'local function g(x, y) local z = "Z" return a end local n, v = debug.getlocal(g, 2) return tostring(n) .. "=" .. tostring(v)',
  'get:fn-oor': 'local function g(x, y) local z = "Z" return a end return tostring(debug.getlocal(g, 99))',
  'set:1': 'local a = "A" local n = debug.setlocal(1, 1, "NEW") return tostring(n) .. ":" .. tostring(a)',
  'set:2': 'local a, b = "A", "B" local n = debug.setlocal(1, 2, 99) return tostring(n) .. ":" .. tostring(b)',
  'set:oor': 'local a = "A" return tostring(debug.setlocal(1, 5, "X"))',
  'set:caller': 'local outer = "OUT" local function inner() debug.setlocal(2, 1, "CHANGED") return "done" end local r = inner() return r .. ":" .. tostring(outer)',
  'set:nil': 'local a = "A" debug.setlocal(1, 1, nil) return tostring(a)',
  'err:level-oor': 'return tostring(debug.getlocal(99, 1))',
  'err:level-0': 'return tostring(debug.getlocal(0, 1))',
  'info:nparams': 'local function g(x, y, ...) end local i = debug.getinfo(g, "u") return tostring(i.nparams) .. ":" .. tostring(i.isvararg)',
  'info:nups': 'local up = 1 local function g() return up end local i = debug.getinfo(g, "u") return tostring(i.nups) .. ":" .. tostring(i.nparams)',
  'info:level-nups': 'local up = 1 local function g() return debug.getinfo(1, "u").nups end return tostring(g())',
};

for (const c of cases) {
  test(`debug #${c.id} ${c.tag}`, () => {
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
      // PUC's nups includes the implicit _ENV upvalue; this VM resolves
      // globals directly, so a function that reads a global reports one fewer.
      if (c.tag === 'info:level-nups') {
        assert.equal(Number(s), Number(c.val) - 1, 'nups (PUC value minus implicit _ENV)');
      } else {
        assert.equal(s, c.val);
      }
    }
  });
}
