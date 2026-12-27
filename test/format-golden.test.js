// Slice #17: string.format edge parity with PUC Lua 5.4.4.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-fmt.lua
// into test/format-golden-lua54.4.txt.
// Line format: G <id> <tag> <OK|ERR> <h:hex | error>
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'format-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'G') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const luaVal = (v) => {
  const map = {
    'inf': '(1/0)', '-inf': '(-1/0)', 'nan': '(0/0)',
    '9.007199254741e+15': '(2^53)', '9.2233720368548e+18': '(2^63)',
    '-9.2233720368548e+18': '(-2^63)', '1e+20': '1e20', '1e-20': '1e-20',
    '3.14159': '3.14159', '-0.0': '-0.0', '0.33333333333333': '(1/3)',
  };
  return map[v] !== undefined ? map[v] : v;
};

const build = (tag) => {
  const p = tag.split(':');
  if (p[0] === 'f') {
    const spec = p[1];
    const val = p[2];
    if (val === 'str') return `string.format(${JSON.stringify(spec)}, "abc")`;
    if (val === 'bool') return `string.format(${JSON.stringify(spec)}, true)`;
    if (val === 'nil') return `string.format(${JSON.stringify(spec)}, nil)`;
    return `string.format(${JSON.stringify(spec)}, ${luaVal(val)})`;
  }
  if (p[0] === 'q') {
    if (p[1] === 'num') return 'string.format("%q", 1.5)';
    if (p[1] === 'int') return 'string.format("%q", 42)';
    if (p[1] === 'nil') return 'string.format("%q", nil)';
    if (p[1] === 'true') return 'string.format("%q", true)';
    if (p[1] === 'inf') return 'string.format("%q", 1/0)';
    if (p[1] === 'nan') return 'string.format("%q", 0/0)';
    return `string.format("%q", __hex(${JSON.stringify(p[1])}))`;
  }
  if (p[0] === 'pct') return 'string.format("100%%")';
  if (p[0] === 'multi') return 'string.format("%s=%d (%.2f)", "x", 7, 1.234)';
  if (p[0] === 'err') {
    if (p[1] === 'missing') return 'string.format("%d")';
    if (p[1] === 'bad') return 'string.format("%y", 1)';
    if (p[1] === 'nonint') return 'string.format("%d", 1.5)';
    if (p[1] === 'nonint2') return 'string.format("%d", "abc")';
    if (p[1] === 'long') return 'string.format("%100q", "a")';
  }
  throw new Error(`unknown tag ${tag}`);
};

for (const c of cases) {
  test(`format #${c.id} ${c.tag}`, () => {
    const src = `
      local function __hex(h)
        local t = {}
        for i = 1, #h, 2 do t[#t+1] = string.char(tonumber(h:sub(i, i+1), 16)) end
        return table.concat(t)
      end
      local ok, r = pcall(function() return ${build(c.tag)} end)
      if not ok then return false, tostring(r) end
      local t = {}
      local i = 1
      while true do
        local b = string.byte(r, i)
        if b == nil then break end
        t[#t+1] = string.format("%02x", b)
        i = i + 1
      end
      return true, "h:" .. table.concat(t)
    `;
    const vm = createVM(src);
    vm.run();
    const [ok, got] = vm.results;
    assert.equal(ok, c.ok === 'OK');
    if (c.ok === 'OK') {
      assert.equal(String(got), c.val);
    } else {
      const base = String(got).replace(/ \(line \d+\)$/, '');
      assert.ok(base.endsWith(c.val), `${base} !~ ${c.val}`);
    }
  });
}
