// Slice #37: require / package parity with PUC Lua 5.4.4.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-req.lua
// into test/require-golden-lua54.4.txt; the test writes the same module files.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'require-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'R') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lua54-require-'));
const w = (name, content) => fs.writeFileSync(path.join(dir, name), content);
w('moda.lua', "return { name = 'a' }\n");
w('modb.lua', "local a = require('moda') return { name = 'b', a = a }\n");
w('modnil.lua', 'return nil\n');
w('modcount.lua', 'COUNT = (COUNT or 0) + 1 return { n = COUNT }\n');
w('modbad.lua', 'return 1 +\n');
w('moderr.lua', "error('module boom')\n");
w('cyc1.lua', "local c2 = require('cyc2') return { one = true, two = c2 }\n");
w('cyc2.lua', "local c1 = require('cyc1') return { two = true }\n");

const q = (s) => JSON.stringify(s);
const pathLit = `${q(dir + '/?.lua')} .. ';' .. package.path`;
const PRE = `package.path = ${pathLit}\n`;
const BODY = {
  'req:basic': `local m = require("moda") return type(m) .. "|" .. m.name`,
  'req:cache': `local a = require("modcount") local b = require("modcount") return tostring(a == b) .. "|" .. a.n`,
  'req:dependency': `local b = require("modb") return b.name .. "|" .. b.a.name`,
  'req:nil-returns-true': `local v = require("modnil") return tostring(v)`,
  'req:missing': `local ok, err = pcall(require, "modmissing") return tostring(ok) .. "|" .. tostring(err):gsub("^.*: ", "")`,
  'req:syntax-error': `local ok, err = pcall(require, "modbad") return tostring(ok) .. "|" .. tostring(err):gsub("^.*: ", "", 1)`,
  'req:runtime-error': `local ok, err = pcall(require, "moderr") return tostring(ok) .. "|" .. tostring(err):gsub("^.*: ", "", 1)`,
  'req:loaded-table': `return tostring(type(package.loaded)) .. "|" .. tostring(package.loaded.string == string)`,
  'req:searchers-type': `return tostring(type(package.searchers))`,
  'req:path-type': `return tostring(type(package.path))`,
  'req:preloaded': `package.preload["premod"] = function() return { pre = true } end local m = require("premod") return tostring(m.pre)`,
  'req:cyclic': `local ok, err = pcall(require, "cyc1") return tostring(ok) .. "|" .. tostring(err):gsub("^.*: ", "", 1)`,
};

const norm = (s) => String(s)
  .replace(/ \(line \d+\)/g, '')
  .replace(/near '<(eof|[^']+)>'/g, 'near <$1>')
  .replace(/\/tmp\/lua54-require-test-[^:\s]*/g, '/TMP/FILE')
  .replace(new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/[^:\s]*', 'g'), '/TMP/FILE');

for (const c of cases) {
  test(`require #${c.id} ${c.tag}`, () => {
    const body = BODY[c.tag];
    assert.ok(body, `missing body for ${c.tag}`);
    const vm = createVM(PRE + body);
    let ok = true;
    let err;
    let got;
    try { vm.run(); } catch (e) { ok = false; err = e.message; }
    // PUC's cyclic require ends in "C stack overflow":
    //   error loading module 'cyc1' from file '...':\n\tC stack overflow
    if (c.tag === 'req:cyclic') {
      assert.equal(ok, true, `outer chunk errored: ${err}`);
      const r = String(vm.results[0]);
      assert.ok(r.startsWith('false|'), `expected pcall(require) to fail, got: ${r}`);
      assert.ok(/C stack overflow/.test(r), `unexpected error: ${r}`);
      return;
    }
    // Missing-module message: PUC lists every searched file including system
    // dirs; assert the PUC prefix and that our search list names the file.
    if (c.tag === 'req:missing') {
      assert.equal(ok, true);
      const r = String(vm.results[0]);
      assert.ok(r.startsWith("false|module 'modmissing' not found:"), `got: ${r}`);
      assert.ok(r.includes("no field package.preload['modmissing']"), `got: ${r}`);
      assert.ok(r.includes('no file'), `got: ${r}`);
      return;
    }
    assert.equal(ok, true, `unexpected error: ${err}`);
    const r = vm.results[0];
    got = typeof r === 'string' ? r : String(r);
    assert.equal(norm(got), norm(String(c.val).replace(/^s:/, '')));
  });
}

test.after(() => { fs.rmSync(dir, { recursive: true, force: true }); });
