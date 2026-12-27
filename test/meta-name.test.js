// Slice #24: metatable __name parity with PUC Lua 5.4.4.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-name.lua
// into test/meta-name-golden-lua54.4.txt. Pointer text is normalised to
// 0xPTR on both sides.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'meta-name-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'N') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const BODY = {
  'tostring:name': 'local t = setmetatable({}, {__name = "Foo"}) return tostring(t)',
  'tostring:name-emptystr': 'local t = setmetatable({}, {__name = ""}) return tostring(t)',
  'tostring:name-nonstring': 'local t = setmetatable({}, {__name = 5}) return tostring(t)',
  'tostring:name-vs-tostring': 'local t = setmetatable({}, {__name = "Foo", __tostring = function() return "custom" end}) return tostring(t)',
  'tostring:no-name': 'local t = setmetatable({}, {}) return tostring(t):gsub("0x%x+", "0xPTR")',
  'err:index-name': 'local t = setmetatable({}, {__name = "Foo"}) return t.x.y',
  'err:arith-name': 'local t = setmetatable({}, {__name = "Foo"}) return t + 1',
  'err:concat-name': 'local t = setmetatable({}, {__name = "Foo"}) return t .. "x"',
  'err:compare-name': 'local t = setmetatable({}, {__name = "Foo"}) return t < t',
  'err:compare-two-name': 'local a = setmetatable({}, {__name = "Foo"}) local b = setmetatable({}, {__name = "Bar"}) return a < b',
  'err:call-name': 'local t = setmetatable({}, {__name = "Foo"}) return t()',
  'err:len-name': 'local t = setmetatable({}, {__name = "Foo"}) return #t',
  'err:name-inherited': 'local base = setmetatable({}, {__name = "Base"}) local t = setmetatable({}, {__index = base}) return t + 1',
  'err:name-nonstring-err': 'local t = setmetatable({}, {__name = 5}) return t + 1',
  'tostring:name-inherit': 'local base = setmetatable({}, {__name = "Base"}) local t = setmetatable({}, {__index = base}) return tostring(t)',
};

const norm = (s) => String(s).replace(/0x[0-9a-fA-F]+/g, '0xPTR').replace(/ \(line \d+\)$/, '').replace(/ at position \d+$/, '');

for (const c of cases) {
  test(`meta-name #${c.id} ${c.tag}`, () => {
    const body = BODY[c.tag];
    assert.ok(body, `missing body for ${c.tag}`);
    const vm = createVM(body);
    let ok = true;
    let err;
    try { vm.run(); } catch (e) { ok = false; err = e.message; }
    if (c.ok === 'ERR') {
      assert.equal(ok, false, `expected error, got ${JSON.stringify(vm.results)}`);
      const got = norm(err);
      const m = got.match(/\((.*)\)\s*$/);
      const core = (m ? m[1] : got).replace(/ \((local|field|upvalue|global|method) '[^']*'\)$/, '');
      assert.ok(core.startsWith(c.val.replace(/ \(.*\)$/, '')), `error mismatch: ${got} vs ${c.val}`);
    } else {
      assert.equal(ok, true, `unexpected error: ${err}`);
      const r = vm.results[0];
      let s;
      if (r === null || r === undefined) s = 'nil';
      else if (typeof r === 'string') s = `s:${norm(r)}`;
      else s = String(r);
      if (typeof r === 'string') assert.equal(s, `s:${norm(c.val.slice(2))}`);
      else assert.equal(String(s), c.val.slice(2));
    }
  });
}
