// Slice #15: utf8.* golden parity with PUC Lua 5.4.4.
// Vectors captured in node:24-bookworm + apt lua5.4 (PUC 5.4.4) from
// /tmp/gen-utf8c.lua into test/utf8-golden-lua54.4.txt.
// Line format: G <id> <tag> <OK|ERR> <value>   (tag encodes the call)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'utf8-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'G') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const luaLit = (s) => '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
// tag uses decimal escapes like \195\169 for non-alphanumeric bytes
const luaStr = (esc) => '"' + esc + '"';

const buildCall = (tag) => {
  const parts = tag.split(':');
  const kind = parts[0];
  if (kind === 'char') {
    if (parts[1] === 'multi') return 'utf8.char(65, 233, 8364, 128512)';
    if (parts[1] === 'pattern') return 'utf8.charpattern';
    return `utf8.char(${parts[1]})`;
  }
  // s=<esc>[:a[,b]]
  const rest = parts.slice(1);
  let sHex = rest[0].slice(2);
  let extra = null;
  if (rest.length > 1) extra = rest[1];
  const sLit = JSON.stringify(Buffer.from(sHex, 'hex').toString('utf8'));
  if (kind === 'len') return extra ? `utf8.len(${sLit}, ${extra})` : `utf8.len(${sLit})`;
  if (kind === 'cp') return extra ? `utf8.codepoint(${sLit}, ${extra})` : `utf8.codepoint(${sLit})`;
  if (kind === 'off') return `utf8.offset(${sLit}, ${extra})`;
  if (kind === 'offi') return `utf8.offset(${sLit}, ${extra}, 2)`;
  if (kind === 'codes') return `(function() local t = {} for p, c in utf8.codes(${sLit}) do t[#t+1] = p .. ":" .. c end return table.concat(t, " ") end)()`;
  throw new Error(`unknown tag ${tag}`);
};

const canon = (v) => {
  if (typeof v === 'string') return 'h:' + Buffer.from(v, 'utf8').toString('hex');
  return String(v);
};

for (const c of cases) {
  test(`utf8 #${c.id} ${c.tag}`, () => {
    const src = `
      local function __hex(h) local t = {} for i = 1, #h, 2 do t[#t+1] = string.char(tonumber(h:sub(i, i+1), 16)) end return table.concat(t) end
      local ok, r = pcall(function() return ${buildCall(c.tag)} end)
      if not ok then return false, tostring(r):gsub("^.*:%d+: ", ""):gsub("bad argument #%d+ to '[a-z0-9]+' ", "") end
      if type(r) == "string" then return true, "s:" .. r end
      return true, tostring(r)
    `;
    const vm = createVM(src);
    vm.run();
    const [ok, got] = vm.results;
    assert.equal(ok, c.ok === 'OK');
    let gotStr = ok ? String(got) : String(got).replace(/ \(line \d+\)$/, '');
    if (ok && typeof got === 'string' && gotStr.startsWith('s:')) {
      const enc = c.tag === 'char:pattern' ? 'latin1' : 'utf8';
      gotStr = 'h:' + Buffer.from(gotStr.slice(2), enc).toString('hex');
    }
    if (c.ok === 'OK') {
      assert.equal(gotStr, c.val);
    } else {
      const m = gotStr.match(/\((.*)\)\s*$/);
      const normGot = (m ? m[1] : gotStr).replace(/ at position \d+$/, '');
      const normWant = c.val.replace(/^\((.*)\)$/, '$1');
      assert.equal(normGot, normWant, `error mismatch: ${gotStr} vs ${c.val}`);
    }
  });
}
