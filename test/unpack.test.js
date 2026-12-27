// Slice #14: string.unpack parity with PUC Lua 5.4.4.
// Golden vectors were produced by /tmp/gen-unpack.lua under lua5.4 in
// node:24-bookworm (apt lua5.4 = PUC 5.4.4) and stored in
// test/unpack-golden-lua54.4.txt as:
//   U <id> <fmt> <data-hex> <pos|-> <OK|ERR> <comma-joined repr of returns>
// where strings are %q-quoted, floats are %.17g and integers use tostring.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'unpack-golden-lua54.4.txt'), 'utf8').split('\n');

const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'U') cases.push({ id: p[1], fmt: p[2], dataHex: p[3], pos: p[4], ok: p[5], rets: p[6] || '' });
}

for (const c of cases) {
  test(`unpack #${c.id} ${c.fmt} pos=${c.pos}`, () => {
    const posArg = c.pos === '-' ? '' : `, ${c.pos}`;
    const src = `
      local function __hex(h)
        local t = {}
        for i = 1, #h, 2 do t[#t+1] = string.char(tonumber(h:sub(i, i+1), 16)) end
        return table.concat(t)
      end
      local ok, r = pcall(function() return table.pack(string.unpack(${c.fmt}, __hex("${c.dataHex}")${posArg})) end)
      if not ok then return false, r end
      local out = {}
      for i = 1, r.n do
        local v = r[i]
        if type(v) == "string" then out[#out+1] = string.format("%q", v)
        elseif math.type(v) == "float" then out[#out+1] = string.format("%.17g", v)
        else out[#out+1] = tostring(v) end
      end
      return true, table.concat(out, ",")
    `;
    const vm = createVM(src);
    vm.run();
    const [ok, joined] = vm.results;
    assert.equal(ok, c.ok === 'OK' ? true : false);
    const want = c.ok === 'ERR' ? String(c.rets).replace(/^"|"$/g, '').replace(/ \(line \d+\)$/, '') : c.rets;
    assert.equal(String(joined).replace(/ \(line \d+\)$/, ''), want);
  });
}
