// Slice #25: to-be-closed variables (`<close>` / __close) parity with PUC 5.4.4.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-close.lua
// into test/meta-close-golden-lua54.4.txt. Position prefixes (/gen.lua:N:) are
// normalised away on both sides.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'meta-close-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'C') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const PRE = `
  local function mk(log, name)
    return setmetatable({}, {__close = function(o, err) log[#log+1] = name .. ":" .. tostring(err) end})
  end
`;

const BODY = {
  'basic': 'local log = {} do local x <close> = mk(log, "x") log[#log+1] = "body" end return table.concat(log, ",")',
  'order': 'local log = {} do local a <close> = mk(log, "a") local b <close> = mk(log, "b") log[#log+1] = "body" end return table.concat(log, ",")',
  'before-return': 'local log = {} local function f() local x <close> = mk(log, "x") return "ret" end local r = f() return r .. "|" .. table.concat(log, ",")',
  'on-error': 'local log = {} local ok, err = pcall(function() local x <close> = mk(log, "x") error("boom") end) return tostring(ok) .. "|" .. table.concat(log, ",")',
  'nested-scope': 'local log = {} do local a <close> = mk(log, "a") do local b <close> = mk(log, "b") log[#log+1] = "inner" end log[#log+1] = "outer" end return table.concat(log, ",")',
  'nil-value-ok': 'local log = {} do local x <close> = nil log[#log+1] = "body" end return table.concat(log, ",")',
  'false-value-ok': 'do local x <close> = false end return "ok"',
  'non-closable-error': 'local x <close> = 42',
  'two-values-close': 'local log = {} local function f() local a <close> = mk(log, "a") local b <close> = mk(log, "b") return 1, 2 end local r1, r2 = f() return r1 .. "," .. r2 .. "|" .. table.concat(log, ",")',
  'loop-each-iteration': 'local log = {} for i = 1, 3 do local x <close> = mk(log, "x" .. i) end return table.concat(log, ",")',
  'close-after-body-error-msg': 'local log = {} local ok, err = pcall(function() local x <close> = mk(log, "x") error("boom") end) return table.concat(log, ",")',
  'close-err-arg-on-normal': 'local got do local x <close> = setmetatable({}, {__close = function(o, e) got = tostring(e) end}) end return got',
  'close-err-arg-on-error': 'local got local ok = pcall(function() local x <close> = setmetatable({}, {__close = function(o, e) got = tostring(e) end}) error("boom", 0) end) return got',
  'close-missing-mm': 'local ok, err = pcall(function() local x <close> = setmetatable({}, {}) end) return tostring(ok) .. "|" .. tostring(err):gsub("^.*:%d+: ", ""):gsub("^.*: ", "", 1)',
};

const norm = (s) => String(s)
  .replace(/\/gen\.lua:\d+: /g, '')
  .replace(/ \(line \d+\)/g, '')
  .replace(/ at position \d+$/g, '');
const normFull = (s) => norm(s);

for (const c of cases) {
  test(`meta-close #${c.id} ${c.tag}`, () => {
    const body = BODY[c.tag];
    assert.ok(body, `missing body for ${c.tag}`);
    const vm = createVM(PRE + '\n' + body);
    let ok = true;
    let err;
    try { vm.run(); } catch (e) { ok = false; err = e.message; }
    if (c.ok === 'ERR') {
      assert.equal(ok, false, `expected error, got ${JSON.stringify(vm.results)}`);
      assert.ok(err.includes('non-closable'), `unexpected error: ${err}`);
    } else {
      assert.equal(ok, true, `unexpected error: ${err}`);
      const r = vm.results[0];
      const got = typeof r === 'string' ? r : String(r);
      const want = String(c.val).replace(/^s:/, '');
      const strip = (v) => normFull(norm(v)).replace(/\.? \(line \d+\)$/, '').replace(/\s*\(line \d+\)$/, '');
      assert.equal(strip(got), strip(want));
    }
  });
}
