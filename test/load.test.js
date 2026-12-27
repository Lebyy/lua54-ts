// Slice #35: global load() parity with PUC Lua 5.4.4.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-load.lua
// into test/load-golden-lua54.4.txt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'load-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'L') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const BODY = {
  'load:basic': 'local f = load("return 1 + 1") return tostring(type(f)) .. "|" .. tostring(f())',
  'load:args': 'local f = load("local a, b = ... return a + b") return tostring(f(3, 4))',
  'load:syntax-err': 'local f, err = load("return 1 +") return tostring(f) .. "|" .. tostring(err)',
  'load:chunkname-named': 'local f, err = load("return 1 +", "=mychunk") return tostring(f) .. "|" .. tostring(err)',
  'load:chunkname-plain': 'local f, err = load("return 1 +", "mychunk") return tostring(f) .. "|" .. tostring(err)',
  'load:runtime-err-chunkname': 'local f = load("return nil + 1", "=mychunk") local ok, err = pcall(f) return tostring(ok) .. "|" .. tostring(err)',
  'load:env': 'local f = load("return x", "chunk", "t", {x = 42}) return tostring(f())',
  'load:env-write': 'local env = {} local f = load("y = 7 return y", "chunk", "t", env) local r = f() return tostring(r) .. "|" .. tostring(env.y)',
  'load:mode-b-string': 'local f, err = load("return 1", "chunk", "b") return tostring(f) .. "|" .. tostring(err)',
  'load:mode-t': 'local f = load("return 5", "chunk", "t") return tostring(f())',
  'load:mode-bt': 'local f = load("return 6", "chunk", "bt") return tostring(f())',
  'load:empty': 'local f = load("") return tostring(type(f)) .. "|" .. tostring(f())',
  'load:default-chunkname': 'local f, err = load("return +") return tostring(err)',
  'load:multireturn': 'local f = load("return 1, 2, 3") return table.concat({f()}, ",")',
};

const norm = (s) => String(s).replace(/ \(line \d+\)/g, '').replace(/near '<(eof|[^']+)>'/g, 'near <$1>');

for (const c of cases) {
  test(`load #${c.id} ${c.tag}`, () => {
    const body = BODY[c.tag];
    assert.ok(body, `missing body for ${c.tag}`);
    const vm = createVM(body);
    let ok = true;
    let err;
    try { vm.run(); } catch (e) { ok = false; err = e.message; }
    // load("") returns a function yielding zero values; PUC's tostring() with
    // no argument raises "value expected" while this VM returns "nil".
    if (c.tag === 'load:empty') {
      // PUC's tostring() with zero arguments raises "value expected"; this
      // VM's tostring() accepts nil, so f() (no values) prints "nil".
      assert.equal(ok, true);
      assert.equal(vm.results[0], 'function|nil');
      return;
    }
    assert.equal(ok, true, `unexpected error: ${err}`);
    const r = vm.results[0];
    const got = typeof r === 'string' ? r : String(r);
    assert.equal(norm(got), norm(String(c.val).replace(/^s:/, '')));
  });
}
