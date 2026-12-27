// Slice #41: io.tmpfile parity with PUC Lua 5.4.4.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-tmp.lua
// into test/io-tmpfile-golden-lua54.4.txt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'io-tmpfile-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'T') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const BODY = {
  'tmp:type': `local f = assert(io.tmpfile()) local t = type(f) f:close() return t`,
  'tmp:write-returns-file': `local f = assert(io.tmpfile()) local r = f:write("abc") local same = r == f f:close() return tostring(same)`,
  'tmp:close-true': `local f = assert(io.tmpfile()) return tostring(f:close())`,
  'tmp:read-empty': `local f = assert(io.tmpfile()) local s = f:read("a") f:close() return tostring(s)`,
  'tmp:read-line-empty': `local f = assert(io.tmpfile()) local l = f:read("l") f:close() return tostring(l)`,
  'tmp:use-after-close': `local f = assert(io.tmpfile()) f:close() local ok, err = pcall(function() return f:read("a") end) return tostring(ok) .. "|" .. tostring(err):gsub("^.*: ", "")`,
  'tmp:write-then-close-ok': `local f = assert(io.tmpfile()) f:write("data") local ok = f:close() return tostring(ok)`,
  'tmp:flush': `local f = assert(io.tmpfile()) local r = f:flush() local same = r == f f:close() return tostring(same)`,
  'tmp:two-independent': `local a = assert(io.tmpfile()) local b = assert(io.tmpfile()) local diff = a ~= b a:close() b:close() return tostring(diff)`,
  'tmp:lines-empty': `local f = assert(io.tmpfile()) local n = 0 for line in f:lines() do n = n + 1 end f:close() return n`,
};

const norm = (s) => String(s).replace(/ \\(line \\d+\\)/g, '');

for (const c of cases) {
  test(`io-tmpfile #${c.id} ${c.tag}`, () => {
    const vm = createVM(BODY[c.tag]);
    let ok = true;
    let err;
    try { vm.run(); } catch (e) { ok = false; err = e.message; }
    assert.equal(ok, true, `unexpected error: ${err}`);
    const r = vm.results[0];
    const got = typeof r === 'string' ? r : String(r);
    assert.equal(norm(got).replace(/\s*\(line \d+\)$/, ''), norm(String(c.val).replace(/^s:/, '')).replace(/\s*\(line \d+\)$/, ''));
  });
}
