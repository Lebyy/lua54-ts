// Slice #16: string.gsub / string.gmatch golden parity with PUC Lua 5.4.4.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-gsub2.lua
// into test/gsub-golden-lua54.4.txt.
// Line format: G <id> <tag> <OK|ERR> <h:hex,count | error>
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'gsub-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'G') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const lit = (esc) => {
  // decimal escapes in tags denote raw bytes; build via string.char helper
  if (!/\\\d{3}/.test(esc)) return '"' + esc + '"';
  const raw = esc.replace(/\\(\d{3})/g, (_, d) => String.fromCharCode(Number(d) & 0xff));
  const hex = Buffer.from(raw, 'latin1').toString('hex');
  return `__hex("${hex}")`;
};

const helpers = `
  local function mkfn(kind)
    if kind == "upper" then return function(x) return x:upper() end end
    if kind == "nilf" then return function(x) return nil end end
    if kind == "falsef" then return function(x) return false end end
    if kind == "posarg" then return function(x, p) return p .. ":" .. x end end
  end
  local function mktbl(kind)
    if kind == "t1" then return {a = "A", b = "1", c = false} end
    if kind == "t2" then return {ab = "AB"} end
    if kind == "t3" then return {l = "LL"} end
    if kind == "t4" then return {a = "A", ["1"] = "one", b = "B"} end
  end
  local function gm(s, p)
    local t = {}
    for a, b in string.gmatch(s, p) do
      t[#t+1] = (a == nil and "nil" or tostring(a)) .. (b and (":" .. tostring(b)) or "")
    end
    return table.concat(t, ",")
  end
  local function __hex(h)
    local t = {}
    for i = 1, #h, 2 do t[#t+1] = string.char(tonumber(h:sub(i, i+1), 16)) end
    return table.concat(t)
  end
  local function hex(s)
    local t = {}
    local i = 1
    while true do
      local b = string.byte(s, i)
      if b == nil then break end
      t[#t+1] = string.format("%02x", b)
      i = i + 1
    end
    return table.concat(t)
  end
`;

const build = (tag) => {
  const p = tag.split(':');
  const kind = p[0];
  if (kind === 'gsubn') return `string.gsub(${lit(p[1])}, ${lit(p[2])}, "-", ${p[3]})`;
  if (kind === 'gsub' || kind === 'sp') return `string.gsub(${lit(p[1])}, ${lit(p[2])}, ${lit(p[3])})`;
  if (kind === 'fn') return `string.gsub(${lit(p[1])}, ${lit(p[2])}, mkfn(${JSON.stringify(p[3])}))`;
  if (kind === 'tbl') return `string.gsub(${lit(p[1])}, ${lit(p[2])}, mktbl(${JSON.stringify(p[3])}))`;
  if (kind === 'gmatch') return `gm(${lit(p[1])}, ${lit(p[2])}), 0`;
  if (kind === 'err') {
    if (p[1] === 'unbalanced') return 'string.gsub("abc", "(", "x")';
    if (p[1] === 'bad-repl') return 'string.gsub("abc", "%w", true)';
    if (p[1] === 'bad-src') return 'string.gsub(nil, "%w", "x")';
    if (p[1] === 'gmatch-bad') return '(function() for x in string.gmatch("abc", "(") do end end)()';
  }
  throw new Error(`unknown tag ${tag}`);
};

for (const c of cases) {
  test(`gsub #${c.id} ${c.tag}`, () => {
    const src = `
      ${helpers}
      local ok, r = pcall(function() return table.pack(${build(c.tag)}) end)
      if not ok then return false, tostring(r) end
      local a, b = r[1], r[2]
      if type(a) == "string" then return true, "h:" .. hex(a) .. "," .. tostring(b) end
      return true, tostring(a)
    `;
    const vm = createVM(src);
    vm.run();
    const [ok, got] = vm.results;
    assert.equal(ok, c.ok === 'OK');
    if (c.ok === 'OK') {
      assert.equal(String(got), c.val);
    } else {
      const m = String(got).replace(/ \(line \d+\)$/, '').match(/\((.*)\)\s*$/);
      const base = String(got).replace(/ \(line \d+\)$/, '');
      const m2 = base.match(/\((.*)\)\s*$/);
      const normGot = (m2 ? m2[1] : base).replace(/ at position \d+$/, '').replace(/ \(local '[^']+'\)$/, '');
      const normWant = c.val.replace(/^\((.*)\)$/, '$1').replace(/ \(local '[^']+'\)$/, '');
      assert.equal(normGot, normWant, `error mismatch: ${got} vs ${c.val}`);
    }
  });
}
