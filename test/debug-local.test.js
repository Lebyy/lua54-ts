// Slice #33: deep debug.getlocal/setlocal edge parity with PUC Lua 5.4.4.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-dl2.lua
// into test/debug-local-golden-lua54.4.txt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'debug-local-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'D') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const BODY = {
  'main:get1': 'local a, b = "A", "B" local n, v = debug.getlocal(1, 1) return tostring(n) .. "=" .. tostring(v)',
  'main:get2': 'local a, b = "A", "B" local n, v = debug.getlocal(1, 2) return tostring(n) .. "=" .. tostring(v)',
  'main:set1': 'local a = "A" debug.setlocal(1, 1, "Z") return tostring(a)',
  'nested:level2': 'local outer = "O" local function mid() local function inner() local n, v = debug.getlocal(3, 1) return tostring(n) .. "=" .. tostring(v) end local r = inner() return r end local r = mid() return r',
  'nested:set-level2': 'local outer = "O" local function mid() debug.setlocal(2, 1, "CHANGED") end mid() return tostring(outer)',
  'vararg:neg1': 'local function f(...) local n, v = debug.getlocal(1, -1) return tostring(n) .. "=" .. tostring(v) end return f("p", "q")',
  'vararg:neg2': 'local function f(...) local n, v = debug.getlocal(1, -2) return tostring(n) .. "=" .. tostring(v) end return f("p", "q")',
  'vararg:named-params': 'local function f(x, y, ...) local n1, v1 = debug.getlocal(1, 1) local n2, v2 = debug.getlocal(1, 2) return tostring(n1) .. "=" .. tostring(v1) .. ";" .. tostring(n2) .. "=" .. tostring(v2) end return f("X", "Y", "Z")',
  'oor:index': 'local a = 1 return tostring(debug.getlocal(1, 99))',
  'oor:level': 'return tostring(debug.getlocal(99, 1))',
  'oor:level-neg': 'return tostring(debug.getlocal(-1, 1))',
  'const:setlocal': 'local x <const> = 42 local ok, err = pcall(function() debug.setlocal(1, 1, 99) end) return tostring(ok) .. "|" .. tostring(err):gsub("^.*:%d+: ", "") .. "|" .. tostring(x)',
  'tbc:setlocal': 'local log = {} local x <close> = setmetatable({}, {__close = function() log[#log+1] = "closed" end}) local ok, err = pcall(function() debug.setlocal(1, 1, nil) end) return tostring(ok) .. "|" .. tostring(x ~= nil)',
  'coro:closed-getlocal': 'local co = coroutine.create(function() local z = 1 coroutine.yield() end) coroutine.resume(co) coroutine.close(co) local ok, err = pcall(function() return debug.getlocal(co, 1) end) return tostring(ok) .. "|" .. tostring(err):gsub("^.*:%d+: ", ""):gsub("^.*: ", "", 1)',
  'coro:suspended-level': 'local co = coroutine.create(function() local z = 7 coroutine.yield() end) coroutine.resume(co) local n, v = debug.getlocal(co, 1) return tostring(n) .. "=" .. tostring(v)',
  'fn:params': 'local function g(x, y) local z = "Z" return x end local n1, v1 = debug.getlocal(g, 1) local n2, v2 = debug.getlocal(g, 2) return tostring(n1) .. "=" .. tostring(v1) .. ";" .. tostring(n2) .. "=" .. tostring(v2)',
  'set:returns-name': 'local a = "A" local n = debug.setlocal(1, 1, "B") return tostring(n) .. ":" .. tostring(a)',
  'set:vararg': 'local function f(...) local n = debug.setlocal(1, -1, "NEW") return tostring(n) .. "|" .. tostring(select(1, ...)) .. "|" .. tostring(select(2, ...)) end return f("p", "q")',
};

const norm = (s) => String(s).replace(/ \\(line \\d+\\)/g, '').replace(/ at position \\d+$/g, '');

for (const c of cases) {
  test(`debug-local #${c.id} ${c.tag}`, () => {
    const body = BODY[c.tag];
    assert.ok(body, `missing body for ${c.tag}`);
    const vm = createVM(body);
    let ok = true;
    let err;
    try { vm.run(); } catch (e) { ok = false; err = e.message; }
    if (c.ok === 'ERR') {
      assert.equal(ok, false, `expected error, got ${JSON.stringify(vm.results)}`);
      const want = norm(String(c.val).replace(/^s:/, '').replace(/^\\((.*)\\)$/, '$1'));
      const got = norm(err).replace(/^\\((.*)\\)$/, '$1');
      assert.ok(got.includes(want), `error mismatch: ${err}`);
    } else {
      assert.equal(ok, true, `unexpected error: ${err}`);
      const r = vm.results[0];
      const got = typeof r === 'string' ? r : String(r);
      assert.equal(norm(got).replace(/\s*\(line \d+\)$/, ''), norm(String(c.val).replace(/^s:/, '')).replace(/\s*\(line \d+\)$/, ''));
    }
  });
}
