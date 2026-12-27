// Slice #26: <const> assignment errors + __close error chaining, PUC 5.4.4.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-const2.lua
// into test/const-golden-lua54.4.txt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'const-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'K') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

// compile: cases load a chunk and report the compile error (or "loaded")
const LOAD = {
  'compile:assign': 'local x <const> = 42 x = 43',
  'compile:assign-multi': 'local a <const>, b = 1, 2 a = 3',
  'compile:assign-second': 'local a, b <const> = 1, 2 b = 3',
  'compile:compound': 'local x <const> = 1 x = x + 1',
  'compile:in-function': 'local x <const> = 1 local function f() x = 2 end',
  'compile:for-var': 'for i = 1, 3 do i = 2 end',
};

const BODY = {
  'const:read': 'local x <const> = 42 return x',
  'const:loop-read': 'local t = {} for i = 1, 2 do local x <const> = i t[#t+1] = x end return table.concat(t, ",")',
  'const:close-and-const': 'local x <close> = nil return "ok"',
  'close:chain-errors': 'local function mk(name) return setmetatable({}, {__close = function(_, e) error(name .. ":" .. tostring(e), 0) end}) end local ok, err = pcall(function() local a <close> = mk("a") local b <close> = mk("b") error("body", 0) end) return tostring(ok) .. "|" .. tostring(err)',
  'close:error-in-close-normal': 'local ok, err = pcall(function() local x <close> = setmetatable({}, {__close = function() error("closefail", 0) end}) end) return tostring(ok) .. "|" .. tostring(err)',
  'close:error-in-close-with-body-error': 'local ok, err = pcall(function() local x <close> = setmetatable({}, {__close = function() error("closefail", 0) end}) error("body", 0) end) return tostring(ok) .. "|" .. tostring(err)',
  'close:chain-three': 'local function mk(name) return setmetatable({}, {__close = function(_, e) error(name, 0) end}) end local ok, err = pcall(function() local a <close> = mk("a") local b <close> = mk("b") local c <close> = mk("c") end) return tostring(ok) .. "|" .. tostring(err)',
};

const norm = (s) => String(s).replace(/ \\(line \\d+\\)/g, '').replace(/ at position \\d+$/g, '');

for (const c of cases) {
  test(`const-close #${c.id} ${c.tag}`, () => {
    if (LOAD[c.tag] !== undefined) {
      let loaded = true;
      let err = '';
      try { createVM(LOAD[c.tag]); } catch (e) { loaded = false; err = norm(e.message); }
      const got = loaded ? 'loaded' : norm(err).replace(/\s*\(line \d+\)$/, '');
      assert.equal(got, String(c.val).replace(/^s:/, ''));
      return;
    }
    const body = BODY[c.tag];
    assert.ok(body, `missing body for ${c.tag}`);
    const vm = createVM(body);
    vm.run();
    const r = vm.results[0];
    const got = typeof r === 'string' ? r : String(r);
    assert.equal(norm(got).replace(/\s*\(line \d+\)$/, ''), norm(String(c.val).replace(/^s:/, '')).replace(/\s*\(line \d+\)$/, ''));
  });
}
