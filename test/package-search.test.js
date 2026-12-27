// Slice #38: package.searchpath and extensible package.searchers, PUC 5.4.4.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-search.lua
// into test/package-search-golden-lua54.4.txt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'package-search-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'S') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
  else if (cases.length) cases[cases.length - 1].val += '\n' + line;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lua54-search-'));
fs.writeFileSync(path.join(dir, 'hit.lua'), 'return { ok = true }\n');
fs.writeFileSync(path.join(dir, 'a-b.lua'), 'return { dashed = true }\n');
const q = (s) => JSON.stringify(s);
const pathExpr = `${q(dir + '/?.lua')} .. ';' .. ${q(dir + '/?/init.lua')}`;
const PRE = `local PATH = ${pathExpr}\n`;

const BODY = {
  'sp:hit': `return package.searchpath("hit", PATH)`,
  'sp:sep-dash': `return package.searchpath("a.b", PATH, ".", "-")`,
  'sp:missing': `local a, b = package.searchpath("nope", PATH) return tostring(a) .. "|" .. tostring(b)`,
  'sp:sep-miss': `return package.searchpath("a-b", PATH, ".", "-")`,
  'sp:sep-hit': `return package.searchpath("a.b", PATH, ".", "-")`,
  'sp:empty-path': `local a, b = package.searchpath("x", "") return tostring(a) .. "|" .. tostring(b)`,
  'sp:bad-arg': `return package.searchpath(nil, PATH)`,
  'sr:type': `return type(package.searchers) .. "|" .. tostring(#package.searchers >= 2)`,
  'sr:custom': `table.insert(package.searchers, function(name) if name == "virtual" then return function() return { v = 1 } end, ":virtual:" end return "\\n\\tno virtual module '" .. name .. "'" end) local m = require("virtual") return tostring(m.v)`,
  'sr:custom-loader-data': `table.insert(package.searchers, function(name) if name == "withdata" then return function(modname, data) return { name = modname, data = data } end, ":DATA:" end return "\\n\\tno data module '" .. name .. "'" end) local m = require("withdata") return tostring(m.name) .. "|" .. tostring(m.data)`,
  'sr:error-strings-collected': `table.insert(package.searchers, function(name) return "\\n\\tno custom '" .. name .. "'" end) local ok, err = pcall(require, "nope2") return tostring(ok) .. "|" .. tostring(err):match("no custom 'nope2'") ~= nil`,
  'sr:reenter': `package.path = PATH .. ";" .. package.path table.insert(package.searchers, function(name) if name == "outer" then return function() local inner = require("hit") return { outer = true, inner = inner } end, ":outer:" end return "\\n\\tno outer '" .. name .. "'" end) local m = require("outer") return tostring(m.outer) .. "|" .. tostring(m.inner.ok)`,
  'sr:searcher-raises': `table.insert(package.searchers, function(name) if name == "boom" then error("searcher exploded") end return "\\n\\tno boom '" .. name .. "'" end) local ok, err = pcall(require, "boom") return tostring(ok) .. "|" .. tostring(err):match("searcher exploded") ~= nil`,
};

const norm = (s) => String(s)
  .replace(/ \(line \d+\)/g, '')
  .replace(/near '<(eof|[^']+)>'/g, 'near <$1>')
  .replace(new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/', 'g'), '/TMP/')
  .replace(/\/tmp\/lua54-search-test-/g, '/TMP/');

for (const c of cases) {
  test(`package-search #${c.id} ${c.tag}`, () => {
    const body = BODY[c.tag];
    assert.ok(body, `missing body for ${c.tag}`);
    const vm = createVM(PRE + body);
    let ok = true;
    let err;
    try { vm.run(); } catch (e) { ok = false; err = e.message; }
    if (c.ok === 'ERR') {
      assert.equal(ok, false, `expected error, got ${JSON.stringify(vm.results)}`);
      assert.ok(norm(err).includes(norm(String(c.val).replace(/^s:/, '').replace(/^\\((.*)\\)$/, '$1'))), `error mismatch: ${err}`);
      return;
    }
    assert.equal(ok, true, `unexpected error: ${err}`);
    const r = vm.results[0];
    const got = typeof r === 'string' ? r : String(r);
    assert.equal(norm(got), norm(String(c.val).replace(/^s:/, '')));
  });
}

test.after(() => { fs.rmSync(dir, { recursive: true, force: true }); });
