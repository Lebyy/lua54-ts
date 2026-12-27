// Slice #31: weak tables + coroutine frames, PUC Lua 5.4.4 vectors.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-cweak.lua
// into test/weak-coroutine-golden-lua54.4.txt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'weak-coroutine-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'W') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const BODY = {
  'cw:cleared-in-suspended': 'local wv = setmetatable({}, {__mode = "v"}) local co = coroutine.create(function() local x = {} wv[1] = x coroutine.yield() end) coroutine.resume(co) collectgarbage("collect") return tostring(wv[1])',
  'cw:kept-while-coroutine-alive': 'local wv = setmetatable({}, {__mode = "v"}) local co = coroutine.create(function() local x = {} wv[1] = x coroutine.yield() return wv[1] == x end) coroutine.resume(co) collectgarbage("collect") local before = tostring(wv[1] ~= nil) local ok, after = coroutine.resume(co) return before .. "|" .. tostring(ok) .. "|" .. tostring(after)',
  'cw:weak-key-in-coroutine': 'local wk = setmetatable({}, {__mode = "k"}) local co = coroutine.create(function() local k = {} wk[k] = "v" coroutine.yield() end) coroutine.resume(co) collectgarbage("collect") local n = 0 for _ in pairs(wk) do n = n + 1 end return n',
  'cw:weak-table-owned-by-coroutine': 'local co = coroutine.create(function() local wv = setmetatable({}, {__mode = "v"}) local x = {} wv[1] = x coroutine.yield(wv) return tostring(wv[1]) end) local ok, wv = coroutine.resume(co) collectgarbage("collect") local ok2, after = coroutine.resume(co) return tostring(ok2) .. "|" .. tostring(after)',
  'cw:closed-coroutine-weak': 'local wv = setmetatable({}, {__mode = "v"}) local co = coroutine.create(function() local x = {} wv[1] = x coroutine.yield() end) coroutine.resume(co) coroutine.close(co) collectgarbage("collect") return tostring(wv[1])',
};

const norm = (s) => String(s).replace(/0x[0-9a-fA-F]+/g, '0xPTR').replace(/ \\(line \\d+\\)/g, '');

for (const c of cases) {
  test(`weak-coroutine #${c.id} ${c.tag}`, () => {
    const vm = createVM(BODY[c.tag]);
    let ok = true;
    let err;
    try { vm.run(); } catch (e) { ok = false; err = e.message; }
    assert.equal(ok, true, `unexpected error: ${err}`);
    const r = vm.results[0];
    const got = typeof r === 'string' ? r : String(r);
    assert.equal(norm(got), norm(String(c.val).replace(/^s:/, '')));
  });
}
