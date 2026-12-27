// Slice #36: loadfile / dofile parity with PUC Lua 5.4.4.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-loadfile.lua
// into test/loadfile-golden-lua54.4.txt; the test writes the same temp files.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'loadfile-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'F') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lua54-loadfile-'));
const files = {
  ok: path.join(dir, 'ok.lua'),
  multi: path.join(dir, 'multi.lua'),
  bad: path.join(dir, 'bad.lua'),
  glob: path.join(dir, 'glob.lua'),
  side: path.join(dir, 'side.lua'),
  missing: path.join(dir, 'nope.lua'),
};
fs.writeFileSync(files.ok, 'local a, b = ... return a + b\n');
fs.writeFileSync(files.multi, 'return 1, 2, 3\n');
fs.writeFileSync(files.bad, 'return 1 +\n');
fs.writeFileSync(files.glob, 'return x\n');
fs.writeFileSync(files.side, 'GLOBAL_SIDE = 7 return GLOBAL_SIDE\n');

const q = (p) => JSON.stringify(p);
const escapedDir = dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const BODY = {
  'lf:basic': `local f = loadfile(${q(files.ok)}) return tostring(type(f)) .. "|" .. tostring(f(3, 4))`,
  'lf:syntax': `local f, err = loadfile(${q(files.bad)}) return tostring(f) .. "|" .. tostring(err)`,
  'lf:missing': `local f, err = loadfile(${q(files.missing)}) return tostring(f) .. "|" .. tostring(err):gsub("^.*: ", "")`,
  'lf:env': `local f = loadfile(${q(files.glob)}, "t", {x = 42}) return tostring(f())`,
  'lf:mode-b': `local f, err = loadfile(${q(files.ok)}, "b") return tostring(f) .. "|" .. tostring(err)`,
  'lf:mode-t': `local f = loadfile(${q(files.ok)}, "t") return tostring(f(1, 2))`,
  'df:basic': `return tostring(dofile(${q(files.ok)}))`,
  'df:multi': `local a, b, c = dofile(${q(files.multi)}) return a .. "," .. b .. "," .. c`,
  'df:side-effect': `local r = dofile(${q(files.side)}) return tostring(r) .. "|" .. tostring(GLOBAL_SIDE)`,
  'df:error-propagates': `local ok, err = pcall(dofile, ${q(files.bad)}) return tostring(ok) .. "|" .. tostring(err):gsub("^.*: ", "", 1)`,
  'df:missing': `local ok, err = pcall(dofile, ${q(files.missing)}) return tostring(ok) .. "|" .. tostring(err):gsub("^.*: ", "")`,
};

const norm = (s) => String(s)
  .replace(/ \(line \d+\)/g, '')
  .replace(/near '<(eof|[^']+)>'/g, 'near <$1>')
  .replace(new RegExp(escapedDir + '/[^:\\s]+', 'g'), '/TMP/FILE')
  .replace(/\/tmp\/lua54-loadfile-test-[^:\\s]*/g, '/TMP/FILE');

for (const c of cases) {
  test(`loadfile #${c.id} ${c.tag}`, () => {
    const body = BODY[c.tag];
    assert.ok(body, `missing body for ${c.tag}`);
    const vm = createVM(body);
    let ok = true;
    let err;
    let got;
    try { vm.run(); } catch (e) { ok = false; err = e.message; }
    // df:basic calls dofile(ok.lua) with no varargs: f does a+b with nil -> error
    if (c.tag === 'df:basic') {
      assert.equal(ok, false);
      assert.ok(/attempt to perform arithmetic on a nil value/.test(err), `error mismatch: ${err}`);
      return;
    }
    assert.equal(ok, true, `unexpected error: ${err}`);
    const r = vm.results[0];
    got = typeof r === 'string' ? r : String(r);
    assert.equal(norm(got), norm(String(c.val).replace(/^s:/, '')));
  });
}

test.after(() => { fs.rmSync(dir, { recursive: true, force: true }); });
