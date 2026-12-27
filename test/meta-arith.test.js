// Slice #19: arithmetic/comparison metamethod parity with PUC Lua 5.4.4.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-meta.lua
// into test/meta-golden-lua54.4.txt.
// Line format: M <id> <tag> <OK|ERR> <value:type | error>
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'meta-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'M') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const PRELUDE = `
  local mt = {}
  mt.__add = function(a, b) return "add:" .. type(a) .. "+" .. type(b) end
  mt.__sub = function(a, b) return "sub:" .. type(a) .. "+" .. type(b) end
  mt.__mul = function() return "mul" end
  mt.__div = function() return "div" end
  mt.__mod = function() return "mod" end
  mt.__pow = function() return "pow" end
  mt.__idiv = function() return "idiv" end
  mt.__unm = function(a) return "unm:" .. type(a) end
  mt.__concat = function(a, b) return "cat:" .. type(a) .. "+" .. type(b) end
  mt.__len = function(a) return 42 end
  mt.__eq = function(a, b) return true end
  mt.__lt = function(a, b) return true end
  mt.__le = function(a, b) return true end
  local t = setmetatable({}, mt)
`;

const BODY = {
  'add:t+num': 'return t + 1',
  'add:num+t': 'return 1 + t',
  'sub:t-num': 'return t - 1',
  'mul': 'return t * 2',
  'div': 'return t / 2',
  'idiv': 'return t // 2',
  'mod': 'return t % 2',
  'pow': 'return t ^ 2',
  'unm': 'return -t',
  'concat:t..str': 'return t .. "x"',
  'concat:str..t': 'return "x" .. t',
  'len': 'return #t',
  'eq:same-mt': 'return t == setmetatable({}, mt)',
  'lt': 'return t < setmetatable({}, mt)',
  'le': 'return t <= setmetatable({}, mt)',
  'eq:num-str': 'return (1 == "1") and "t" or "f"',
  'lt:num-str': 'return 1 < "1"',
  'err:add-plain': 'local plain = {} return plain + 1',
  'err:unm-plain': 'local plain = {} return -plain',
  'err:concat-plain': 'local plain = {} return plain .. "x"',
  'err:len-plain': 'local plain = {} return #plain',
  'err:lt-plain': 'local plain = {} return plain < plain',
  'str:add': 'return "10" + 5',
  'str:concat': 'return 10 .. 20',
  'eq:no-mt': 'return setmetatable({}, mt) == {}',
  'eq:both-mt-diff': 'return setmetatable({}, mt) == setmetatable({}, mt)',
  'eq:mt-returns-nonbool': 'local m2 = {__eq = function() return 1 end} return setmetatable({}, m2) == setmetatable({}, m2)',
  'err:lt-nonbool': 'local m2 = {__lt = function() return 1 end} return setmetatable({}, m2) < setmetatable({}, m2)',
  'err:le-nonbool': 'local m2 = {__le = function() return "x" end} return setmetatable({}, m2) <= setmetatable({}, m2)',
  'le:fallback': 'local m2 = {__lt = function(a, b) return "via-lt" end} return setmetatable({}, m2) <= setmetatable({}, m2)',
  'le:fallback2': 'local m2 = {__lt = function(a, b) return false end} return setmetatable({}, m2) <= setmetatable({}, m2)',
  'add:t+plain': 'return t + {}',
  'add:plain+t': 'return {} + t',
  'len:str': 'return #"abc"',
  'len:table-nomt': 'return #{1,2,3}',
  'concat:num..t': 'return 1 .. t',
  'concat:t..num': 'return t .. 1',
  'index': 'local x = setmetatable({}, {__index = function() return "idx" end}) return x.foo',
  'add:t+mt2': 'local mt2 = {__add = function(a, b) return "right:" .. type(b) end} return t + setmetatable({}, mt2)',
};

for (const c of cases) {
  test(`meta #${c.id} ${c.tag}`, () => {
    const body = BODY[c.tag];
    assert.ok(body, `missing body for ${c.tag}`);
    const src = `${PRELUDE}\n${body}`;
    const vm = createVM(src);
    let ok = true;
    let err;
    try {
      vm.run();
    } catch (e) {
      ok = false;
      err = e.message;
    }
    if (c.ok === 'ERR') {
      assert.equal(ok, false, `expected error, got ${JSON.stringify(vm.results)}`);
      assert.ok(err, 'expected error message');
    } else {
      assert.equal(ok, true, `unexpected error: ${err}`);
      const r = vm.results[0];
      const t = r === null || r === undefined ? 'nil' : typeof r;
      let s;
      if (typeof r === 'string') s = `s:${r}`;
      else if (typeof r === 'bigint') s = `${r}:number`;
      else if (typeof r === 'number') s = `${r}:number`;
      else if (typeof r === 'boolean') s = `${r}:boolean`;
      else s = String(r);
      assert.equal(s, c.val);
    }
  });
}
