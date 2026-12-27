// Slice #27: coroutine.close + to-be-closed parity with PUC Lua 5.4.4.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-cco.lua
// into test/coroutine-close-golden-lua54.4.txt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'coroutine-close-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'O') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const BODY = {
  'close:suspended-tbc': 'local log = {} local co = coroutine.create(function() local x <close> = setmetatable({}, {__close = function() log[#log+1] = "closed" end}) coroutine.yield("paused") end) local ok, v = coroutine.resume(co) local cok, cerr = coroutine.close(co) return tostring(ok) .. ":" .. tostring(v) .. "|" .. tostring(cok) .. "|" .. table.concat(log, ",") .. "|" .. tostring(coroutine.status(co))',
  'close:dead-normal': 'local co = coroutine.create(function() return 1 end) coroutine.resume(co) local ok, err = coroutine.close(co) return tostring(ok) .. "|" .. tostring(err) .. "|" .. coroutine.status(co)',
  'close:dead-error': 'local co = coroutine.create(function() error("boom") end) coroutine.resume(co) local ok, err = coroutine.close(co) return tostring(ok) .. "|" .. tostring(err):gsub("^.*:%d+: ", "") .. "|" .. coroutine.status(co)',
  'close:suspended-no-tbc': 'local co = coroutine.create(function() coroutine.yield() end) coroutine.resume(co) local ok, err = coroutine.close(co) return tostring(ok) .. "|" .. tostring(err)',
  'close:close-raises': 'local co = coroutine.create(function() local x <close> = setmetatable({}, {__close = function() error("closefail") end}) coroutine.yield() end) coroutine.resume(co) local ok, err = coroutine.close(co) return tostring(ok) .. "|" .. tostring(err):gsub("^.*:%d+: ", "") .. "|" .. coroutine.status(co)',
  'close:order-two': 'local log = {} local co = coroutine.create(function() local a <close> = setmetatable({}, {__close = function() log[#log+1] = "a" end}) local b <close> = setmetatable({}, {__close = function() log[#log+1] = "b" end}) coroutine.yield() end) coroutine.resume(co) coroutine.close(co) return table.concat(log, ",")',
  'close:rewind-tbc': 'local log = {} local co = coroutine.create(function() local x <close> = setmetatable({}, {__close = function() log[#log+1] = "c" end}) coroutine.yield() end) coroutine.resume(co) coroutine.close(co) return table.concat(log, ",")',
  'close:twice': 'local co = coroutine.create(function() coroutine.yield() end) coroutine.resume(co) local a = coroutine.close(co) local b = coroutine.close(co) return tostring(a) .. "|" .. tostring(b)',
  'close:arg-tbc-err': 'local got local co = coroutine.create(function() local x <close> = setmetatable({}, {__close = function(_, e) got = tostring(e) end}) coroutine.yield() end) coroutine.resume(co) coroutine.close(co) return tostring(got)',
  'close:main-thread': 'return tostring(coroutine.close(coroutine.running()))',
};

const norm = (s) => String(s).replace(/ \\(line \\d+\\)/g, '').replace(/ at position \\d+$/g, '');

for (const c of cases) {
  if (!BODY[c.tag]) continue;
  test(`coroutine-close #${c.id} ${c.tag}`, () => {
    const vm = createVM(BODY[c.tag]);
    let ok = true;
    let err;
    try { vm.run(); } catch (e) { ok = false; err = e.message; }
    if (c.ok === 'ERR') {
      assert.equal(ok, false, `expected error, got ${JSON.stringify(vm.results)}`);
      const want = norm(String(c.val).replace(/^s:/, '').replace(/^\((.*)\)$/, '$1'));
      assert.ok(norm(err).includes(want), `error mismatch: ${err}`);
    } else {
      assert.equal(ok, true, `unexpected error: ${err}`);
      const r = vm.results[0];
      const got = typeof r === 'string' ? r : String(r);
      assert.equal(norm(got), norm(String(c.val).replace(/^s:/, '')));
    }
  });
}
