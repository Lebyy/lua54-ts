// Slice #43: file:seek on the in-memory tmpfile handle, PUC Lua 5.4.4.
// Vectors captured in debian:bookworm + apt lua5.4 from /tmp/gen-seek.lua
// into test/io-seek-golden-lua54.4.txt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'io-seek-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'K') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const BODY = {
  'seek:default': `local f = assert(io.tmpfile()) f:write("hello") local p = f:seek() f:close() return tostring(p)`,
  'seek:set': `local f = assert(io.tmpfile()) f:write("hello") local p = f:seek("set", 2) local c = f:read(1) f:close() return tostring(p) .. "|" .. tostring(c)`,
  'seek:cur': `local f = assert(io.tmpfile()) f:write("hello") local p = f:seek("cur", -1) local c = f:read(1) f:close() return tostring(p) .. "|" .. tostring(c)`,
  'seek:end': `local f = assert(io.tmpfile()) f:write("hello") local p = f:seek("end") f:close() return tostring(p)`,
  'seek:end-off': `local f = assert(io.tmpfile()) f:write("hello") local p = f:seek("end", -2) local c = f:read(1) f:close() return tostring(p) .. "|" .. tostring(c)`,
  'seek:zero-len': `local f = assert(io.tmpfile()) local p = f:seek("end") f:close() return tostring(p)`,
  'seek:bad-whence': `local f = assert(io.tmpfile()) local ok, err = pcall(function() return f:seek("bogus") end) f:close() return tostring(ok) .. "|" .. tostring(err):gsub("^.*: ", "")`,
  'seek:bad-offset': `local f = assert(io.tmpfile()) local ok, err = pcall(function() return f:seek("set", "x") end) f:close() return tostring(ok) .. "|" .. tostring(err):gsub("^.*: ", "")`,
  'seek:closed': `local f = assert(io.tmpfile()) f:close() local ok, err = pcall(function() return f:seek("set", 0) end) return tostring(ok) .. "|" .. tostring(err):gsub("^.*: ", "")`,
  'seek:negative-set': `local f = assert(io.tmpfile()) f:write("hello") local p = f:seek("set", -3) f:close() return tostring(p)`,
};

const norm = (s) => String(s).replace(/ \\(line \\d+\\)/g, '');

for (const c of cases) {
  test(`io-seek #${c.id} ${c.tag}`, () => {
    const vm = createVM(BODY[c.tag]);
    let ok = true;
    let err;
    try { vm.run(); } catch (e) { ok = false; err = e.message; }
    assert.equal(ok, true, `unexpected error: ${err}`);
    const r = vm.results[0];
    const got = typeof r === 'string' ? r : String(r);
    const strip = (v) => norm(v).replace(/\s*\(line \d+\)$/, '');
    assert.equal(strip(got), strip(String(c.val).replace(/^s:/, '')));
  });
}
