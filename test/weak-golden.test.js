// Slice #29: weak tables (__mode) parity with PUC Lua 5.4.4.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-weak.lua
// into test/weak-golden-lua54.4.txt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'weak-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'W') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const BODY = {
  'v:cleared': 'local t = setmetatable({}, {__mode = "v"}) do local x = {} t[1] = x end collectgarbage("collect") return tostring(t[1])',
  'v:kept': 'local t = setmetatable({}, {__mode = "v"}) local x = {} t[1] = x collectgarbage("collect") return tostring(t[1] == x)',
  'v:primitive-kept': 'local t = setmetatable({}, {__mode = "v"}) t[1] = "hello" t[2] = 42 t[3] = true collectgarbage("collect") return tostring(t[1]) .. "|" .. tostring(t[2]) .. "|" .. tostring(t[3])',
  'k:cleared': 'local t = setmetatable({}, {__mode = "k"}) do local x = {} t[x] = "v" end collectgarbage("collect") local n = 0 for _ in pairs(t) do n = n + 1 end return n',
  'k:kept': 'local t = setmetatable({}, {__mode = "k"}) local x = {} t[x] = "v" collectgarbage("collect") return tostring(t[x])',
  'k:primitive-key-kept': 'local t = setmetatable({}, {__mode = "k"}) t["a"] = 1 t[1] = 2 collectgarbage("collect") return tostring(t["a"]) .. "|" .. tostring(t[1])',
  'kv:both': 'local t = setmetatable({}, {__mode = "kv"}) local k, v = {}, {} t[k] = v collectgarbage("collect") local n = 0 for _ in pairs(t) do n = n + 1 end return n',
  'kv:one-side-alive': 'local t = setmetatable({}, {__mode = "kv"}) local v = {} t["key"] = v collectgarbage("collect") return tostring(t["key"] == v)',
  'v:value-collected-after-last-ref': 'local t = setmetatable({}, {__mode = "v"}) do local x = {} t[1] = x end collectgarbage("collect") local n = 0 for _ in pairs(t) do n = n + 1 end return n',
  'v:mode-ignored-for-strong': 'local t = {1, 2} collectgarbage("collect") return t[1] .. "," .. t[2]',
  'v:mode-inherit': 'local t = setmetatable({}, {__mode = "v"}) local mt = getmetatable(t) return mt.__mode',
  'v:two-weak-tables-same-object': 'local a = setmetatable({}, {__mode = "v"}) local b = setmetatable({}, {__mode = "v"}) do local x = {} a[1] = x b[1] = x end collectgarbage("collect") return tostring(a[1]) .. "|" .. tostring(b[1])',
};

const norm = (s) => String(s).replace(/ \\(line \\d+\\)/g, '');

for (const c of cases) {
  test(`weak #${c.id} ${c.tag}`, () => {
    const body = BODY[c.tag];
    assert.ok(body, `missing body for ${c.tag}`);
    const vm = createVM(body);
    let ok = true;
    let err;
    try { vm.run(); } catch (e) { ok = false; err = e.message; }
    assert.equal(ok, true, `unexpected error: ${err}`);
    const r = vm.results[0];
    const got = typeof r === 'string' ? r : String(r);
    assert.equal(norm(got), norm(String(c.val).replace(/^s:/, '')));
  });
}
