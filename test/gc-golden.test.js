// Slice #28: collectgarbage + __gc finalizers, PUC Lua 5.4.4 vectors.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-gc.lua
// into test/gc-golden-lua54.4.txt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'gc-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'G') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const BODY = {
  'cg:collect': 'return collectgarbage("collect")',
  'cg:count-type': 'return type(collectgarbage("count"))',
  'cg:isrunning': 'return tostring(collectgarbage("isrunning"))',
  'cg:stop-start': 'collectgarbage("stop") local a = collectgarbage("isrunning") collectgarbage("restart") local b = collectgarbage("isrunning") return tostring(a) .. "|" .. tostring(b)',
  'cg:step-type': 'return type(collectgarbage("step"))',
  'cg:step-zero': 'return tostring(collectgarbage("step", 0))',
  'cg:incremental': 'return tostring(collectgarbage("incremental"))',
  // the golden script ran all vectors in one Lua state, so the mode was
  // already 'incremental' by the time "generational" was queried.
  'cg:generational': 'collectgarbage("incremental") return tostring(collectgarbage("generational"))',
  'cg:default-arg': 'return collectgarbage()',
  'cg:bad-opt': 'return collectgarbage("nope")',
  'gc:runs-on-collect': 'local ran = false do local t = setmetatable({}, {__gc = function() ran = true end}) t = nil end collectgarbage("collect") return tostring(ran)',
  'gc:order': 'local log = {} do setmetatable({}, {__gc = function() log[#log+1] = "a" end}) setmetatable({}, {__gc = function() log[#log+1] = "b" end}) end collectgarbage("collect") return table.concat(log, ",")',
  'gc:once': 'local n = 0 do setmetatable({}, {__gc = function() n = n + 1 end}) end collectgarbage("collect") collectgarbage("collect") return n',
  'gc:resurrect': 'local kept do setmetatable({}, {__gc = function(o) kept = o end}) end collectgarbage("collect") return tostring(kept ~= nil)',
  'gc:arg': 'local got do setmetatable({}, {__gc = function(o) got = type(o) end}) end collectgarbage("collect") return tostring(got)',
};

const norm = (s) => String(s).replace(/ \\(line \\d+\\)/g, '');

for (const c of cases) {
  test(`gc #${c.id} ${c.tag}`, () => {
    const body = BODY[c.tag];
    assert.ok(body, `missing body for ${c.tag}`);
    const vm = createVM(body);
    let ok = true;
    let err;
    try { vm.run(); } catch (e) { ok = false; err = e.message; }
    if (c.ok === 'ERR') {
      assert.equal(ok, false, `expected error, got ${JSON.stringify(vm.results)}`);
      assert.ok(norm(err).includes(norm(String(c.val).replace(/^s:/, '').replace(/^\\((.*)\\)$/, '$1'))), `error mismatch: ${err}`);
    } else {
      assert.equal(ok, true, `unexpected error: ${err}`);
      const r = vm.results[0];
      const got = typeof r === 'string' ? r : String(r);
      assert.equal(norm(got), norm(String(c.val).replace(/^s:/, '')));
    }
  });
}
