// Slice #34: debug.sethook / debug.gethook, PUC Lua 5.4.4 vectors.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-hook.lua
// into test/debug-hook-golden-lua54.4.txt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'debug-hook-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'H') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const BODY = {
  'hook:set-call': 'local events = {} debug.sethook(function(ev, line) events[#events+1] = ev end, "c") local function f() return 1 end f() debug.sethook() return table.concat(events, ",")',
  'hook:set-return': 'local events = {} debug.sethook(function(ev) events[#events+1] = ev end, "r") local function f() return 1 end f() debug.sethook() return table.concat(events, ",")',
  'hook:set-line': 'local lines = {}\ndebug.sethook(function(ev, line) if ev == "line" then lines[#lines+1] = line end end, "l")\nlocal a = 1\nlocal b = 2\ndebug.sethook()\nreturn #lines >= 2 and "ok" or ("short:" .. #lines)',
  'hook:count': 'local n = 0 debug.sethook(function(ev) if ev == "count" then n = n + 1 end end, "", 5) local s = 0 for i = 1, 20 do s = s + i end debug.sethook() return tostring(n > 0)',
  'hook:get-hook-none': 'return tostring(debug.gethook())',
  'hook:get-hook-set': 'local function h() end debug.sethook(h, "c") local f, m, c = debug.gethook() debug.sethook() return tostring(f == h) .. "|" .. tostring(m) .. "|" .. tostring(c)',
  'hook:get-hook-line-mask': 'local function h() end debug.sethook(h, "l") local f, m, c = debug.gethook() debug.sethook() return tostring(f == h) .. "|" .. tostring(m) .. "|" .. tostring(c)',
  'hook:clear': 'debug.sethook(function() end, "c") debug.sethook() return tostring(debug.gethook())',
  'hook:args-event-name': 'local got debug.sethook(function(ev) if ev == "call" then got = ev end end, "c") local function f() return 1 end f() debug.sethook() return tostring(got)',
  'hook:not-in-hook': 'local n = 0 debug.sethook(function(ev) n = n + 1 end, "c") local function f() return 1 end f() debug.sethook() return tostring(n >= 1)',
  'hook:mask-string': 'local function h() end debug.sethook(h, "crl") local f, m = debug.gethook() debug.sethook() return tostring(m)',
};

const norm = (s) => String(s).replace(/ \\(line \\d+\\)/g, '');

for (const c of cases) {
  test(`debug-hook #${c.id} ${c.tag}`, () => {
    const body = BODY[c.tag];
    assert.ok(body, `missing body for ${c.tag}`);
    const vm = createVM(body);
    let ok = true;
    let err;
    try { vm.run(); } catch (e) { ok = false; err = e.message; }
    assert.equal(ok, true, `unexpected error: ${err}`);
    const r = vm.results[0];
    const got = typeof r === 'string' ? r : String(r);
    assert.equal(norm(got), norm(String(c.val).replace(/^s:/, '')));
  });
}
