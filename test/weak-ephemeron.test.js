// Slice #30: ephemeron semantics for weak-key tables (PUC Lua 5.4.4).
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-eph.lua
// into test/weak-ephemeron-golden-lua54.4.txt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'weak-ephemeron-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'E') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const count = 'local n = 0 for _ in pairs(t) do n = n + 1 end return n';
const BODY = {
  'eph:value-keeps-key': 'local t = setmetatable({}, {__mode = "k"}) do local k = {} local v = "V" t[k] = v end collectgarbage("collect") ' + count,
  'eph:value-reachable-key-kept': 'local t = setmetatable({}, {__mode = "k"}) local k = {} local v = {} t[k] = v local keep = v collectgarbage("collect") return tostring(t[k] ~= nil) .. "|" .. tostring(keep ~= nil)',
  'eph:value-unreachable-key-cleared': 'local t = setmetatable({}, {__mode = "k"}) do local k = {} local v = {} t[k] = v end collectgarbage("collect") ' + count,
  'eph:cycle-cleared': 'local t = setmetatable({}, {__mode = "k"}) do local k = {} local v = {} t[k] = v t[v] = k end collectgarbage("collect") ' + count,
  'eph:root-keeps-key-when-value-primitive': 'local t = setmetatable({}, {__mode = "k"}) do local k = {} t[k] = 42 end collectgarbage("collect") ' + count,
  'eph:chain-depth-2': 'local t = setmetatable({}, {__mode = "k"}) local k = {} local mid = {} local v = {} t[k] = mid t[mid] = v local keep = v collectgarbage("collect") return tostring(t[k] ~= nil) .. "|" .. tostring(t[mid] ~= nil)',
  'eph:reachable-key-keeps-entry': 'local t = setmetatable({}, {__mode = "k"}) local k = {} t[k] = "data" collectgarbage("collect") return tostring(t[k])',
  'eph:alive-root-value-with-dead-key': 'local t = setmetatable({}, {__mode = "k"}) local k = {} local v = {} t[k] = v local strong = v collectgarbage("collect") return tostring(t[k] ~= nil)',
  'eph:kv-ephemeron': 'local t = setmetatable({}, {__mode = "kv"}) do local k = {} local v = {} t[k] = v t[v] = k end collectgarbage("collect") ' + count,
  'eph:two-tables-chained': 'local t1 = setmetatable({}, {__mode = "k"}) local t2 = setmetatable({}, {__mode = "k"}) local k = {} local v = {} t1[k] = v t2[v] = k local keep = v collectgarbage("collect") return tostring(t1[k] ~= nil) .. "|" .. tostring(t2[v] ~= nil)',
};

const norm = (s) => String(s).replace(/ \\(line \\d+\\)/g, '');

for (const c of cases) {
  test(`ephemeron #${c.id} ${c.tag}`, () => {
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
