import test from 'node:test';
import assert from 'node:assert/strict';
import { createVM } from '../src/index.js';
import { LuaTable, LuaRuntimeError, LuaNative } from '../src/values.js';

const run = (src, opts = {}) => {
  const vm = createVM(src, opts);
  vm.run();
  return vm;
};
const vals = (src) => run(src).results;

test('numbers: Lua 5.4 integer and float subtypes', () => {
  assert.deepEqual(vals('return 7 // 2, 7 / 2, 7 % 3, 2 ^ 10'), [3n, 3.5, 1n, 1024]);
  assert.deepEqual(vals('return -7 // 2, -7 % 2, 7 // -2, 7 % -2'), [-4n, 1n, -4n, -1n]);
  assert.equal(typeof vals('return 1 + 1')[0], 'bigint');
  assert.equal(typeof vals('return 1 + 1.0')[0], 'number');
  assert.equal(vals('return 3.0')[0], 3);
  assert.deepEqual(vals('return 5 // 2.0'), [2]);
});

test('integers wrap at 64 bits like Lua', () => {
  assert.deepEqual(vals('return 9223372036854775807 + 1'), [-9223372036854775808n]);
  assert.deepEqual(vals('return -9223372036854775807 - 2'), [9223372036854775807n]);
  assert.deepEqual(vals('return 3037000500 * 3037000500'), [BigInt.asIntN(64, 3037000500n * 3037000500n)]);
});

test('comparisons, equality across int/float, and mixed-type errors', () => {
  assert.deepEqual(vals('return 1 == 1.0, 1 < 1.5, "a" < "b", "abc" == "abc", nil == false'), [true, true, true, true, false]);
  assert.deepEqual(vals('return 2 >= 2, 3 > 2.5, 1 ~= 2'), [true, true, true]);
  assert.throws(() => run('return 1 < "2"'), /attempt to compare number with string/);
});

test('logical operators short-circuit and return operands', () => {
  assert.deepEqual(vals('return nil or 5, false or 6, 1 and 2, nil and 2, not nil, not 0'), [5n, 6n, 2n, null, true, false]);
  assert.deepEqual(vals('local t = nil\nlocal x = t and t.field\nreturn x'), [null]);
  assert.deepEqual(vals('local calls = 0\nlocal function f() calls = calls + 1; return true end\nlocal r = false and f()\nreturn r, calls'), [false, 0n]);
});

test('strings: concat, length in bytes, numeric coercion', () => {
  assert.deepEqual(vals('return "a" .. "b" .. 1 .. 2.5, #"hello", #"héllo"'), ['ab12.5', 5n, 6n]);
  assert.deepEqual(vals('return "10" + 1, "3.5" * 2, -"4"'), [11n, 7, -4n]);
  assert.throws(() => run('return "a" .. nil'), /attempt to concatenate a nil value/);
  assert.throws(() => run('return {} + 1'), /attempt to perform arithmetic on a table value/);
});

test('bitwise operators require integers', () => {
  assert.deepEqual(vals('return 5 & 3, 5 | 2, 5 ~ 1, ~5, 1 << 4, 32 >> 2, 1 << -1, 8 >> -1'), [1n, 7n, 4n, -6n, 16n, 8n, 0n, 16n]);
  assert.deepEqual(vals('return 5 & 3.0'), [1n]);
  assert.throws(() => run('return 5 & 1.5'), /number has no integer representation/);
});

test('tables: constructors, indexing, keys, length, nil deletion', () => {
  const vm = run(`
    local t = {10, 20, a = 1, [5] = 50}
    t.b = t.a + t[1]
    t[1.0] = 11
    t[2] = nil
    return t[1], t.a, t.b, t[5], #t, t.missing
  `);
  assert.deepEqual(vm.results, [11n, 1n, 11n, 50n, 1n, null]);
  assert.throws(() => run('t = {}\nt[nil] = 1'), /table index is nil/);
  assert.throws(() => run('t = {}\nt[0/0] = 1'), /table index is NaN/);
  assert.deepEqual(vals('local k = {}\nlocal t = {}\nt[k] = "table-key"\nreturn t[k]'), ['table-key']);
});

test('metatables: __index (table/function), __newindex, __tostring', () => {
  assert.deepEqual(vals(`
    local base = { greeting = "hi" }
    local t = setmetatable({}, { __index = base })
    return t.greeting, rawget(t, "greeting")
  `), ['hi', null]);
  assert.deepEqual(vals(`
    local t = setmetatable({}, { __index = function(tbl, k) return "dyn:" .. k end })
    return t.foo, rawget(t, "foo")
  `), ['dyn:foo', null]);
  assert.deepEqual(vals(`
    local log = {}
    local t = setmetatable({}, { __newindex = function(tbl, k, v) log[#log + 1] = k; rawset(tbl, k, v * 2) end })
    t.x = 5
    return t.x, log[1]
  `), [10n, 'x']);
  assert.deepEqual(vals(`
    local t = setmetatable({}, { __tostring = function() return "custom" end })
    return tostring(t), print(t)
  `), ['custom', null]);
  assert.deepEqual(vals('local t = {}\nlocal mt = { __index = { a = 7 } }\nsetmetatable(t, mt)\nreturn getmetatable(t) == mt, t.a'), [true, 7n]);
});

test('functions: recursion, closures, shared upvalues, shadowing', () => {
  assert.deepEqual(vals('local function fact(n) if n <= 1 then return 1 else return n * fact(n - 1) end end return fact(6)'), [720n]);
  assert.deepEqual(vals(`
    local function counter()
      local n = 0
      return function() n = n + 1; return n end
    end
    local a = counter()
    local b = counter()
    return a(), a(), b()
  `), [1n, 2n, 1n]);
  assert.deepEqual(vals(`
    local x = 1
    local function get() return x end
    local function set(v) x = v end
    set(9)
    return get(), x
  `), [9n, 9n]);
  assert.deepEqual(vals('local x = 1\ndo local x = 2 end\nreturn x'), [1n]);
  assert.deepEqual(vals('local fs = {}\nfor i = 1, 3 do fs[i] = function() return i end end\nreturn fs[1](), fs[2](), fs[3]()'), [1n, 2n, 3n]);
});

test('control flow: if/elseif/else, while+break, repeat, numeric for with steps', () => {
  assert.deepEqual(vals('local function f(x) if x < 0 then return "neg" elseif x == 0 then return "zero" else return "pos" end end return f(-1), f(0), f(2)'), ['neg', 'zero', 'pos']);
  assert.deepEqual(vals('local n = 0\nwhile true do n = n + 1; if n == 5 then break end end\nreturn n'), [5n]);
  assert.deepEqual(vals('local n = 0\nrepeat n = n + 1 until n >= 3\nreturn n'), [3n]);
  assert.deepEqual(vals('local s = 0\nfor i = 10, 1, -2 do s = s + i end\nreturn s'), [30n]);
  assert.deepEqual(vals('local s = 0\nfor i = 1, 3 do for j = 1, 3 do if j == 2 then break end s = s + j end end\nreturn s'), [3n]);
  assert.deepEqual(vals('local n = 0\nfor i = 1, 5 do if i % 2 == 0 then n = n + i end end\nreturn n'), [6n]);
  assert.deepEqual(vals('local n = 0\nfor i = 1, 0 do n = n + 1 end\nreturn n'), [0n]);
});

test('multiple returns, multiple assignment and calls in tail position', () => {
  const vm = run(`
    local function pair() return 1, 2, 3 end
    local a, b = pair()
    local x, y, z, w = 10, 20
    x, y = y, x
    local function first() return pair() end
    return a, b, x, y, z, w, first()
  `);
  assert.deepEqual(vm.results, [1n, 2n, 20n, 10n, null, null, 1n, 2n, 3n]);
  assert.deepEqual(run('local function none() end\nlocal a, b = none()\nreturn a, b').results, [null, null]);
});

test('pcall/error/assert and error values', () => {
  assert.deepEqual(run('local ok, v = pcall(function() return 7 end)\nreturn ok, v').results, [true, 7n]);
  assert.deepEqual(run('local ok, e = pcall(function() error("boom") end)\nreturn ok, e').results, [false, 'boom']);
  assert.deepEqual(run('local ok, e = pcall(function() error({code = 42}) end)\nreturn ok, type(e), e.code').results, [false, 'table', 42n]);
  assert.deepEqual(run('local ok, e = pcall(function() return nil + 1 end)\nreturn ok, type(e)').results, [false, 'string']);
  assert.deepEqual(run('local ok, e = pcall(function() local x = nil; return x.y end)\nreturn ok, e').results, [false, 'attempt to index a nil value (line 1)']);
  assert.deepEqual(run('assert(true)\nreturn 1').results, [1n]);
  assert.throws(() => run('assert(false)'), /assertion failed!/);
  assert.throws(() => run('assert(nil, "custom message")'), /custom message/);
});

test('builtins: type, tostring, tonumber, print', () => {
  assert.deepEqual(vals('return type(1), type("s"), type(nil), type({}), type(print), type(function() end)'), ['number', 'string', 'nil', 'table', 'function', 'function']);
  assert.deepEqual(vals('return tostring(12), tostring(1.5), tostring(true), tostring(nil)'), ['12', '1.5', 'true', 'nil']);
  assert.deepEqual(vals('return tonumber("42"), tonumber("0x10"), tonumber("3.5"), tonumber("x"), tonumber("ff", 16)'), [42n, 16n, 3.5, null, 255n]);
  const vm = run('print("a", 1, true)\nprint("b")');
  assert.deepEqual(vm.output, ['a\t1\ttrue', 'b']);
});

test('method calls and dotted/method function declarations', () => {
  assert.deepEqual(vals(`
    local obj = { n = 0 }
    function obj:inc(k) self.n = self.n + k; return self.n end
    return obj:inc(2), obj:inc(3)
  `), [2n, 5n]);
  assert.deepEqual(vals(`
    local m = { n = { } }
    function m.n.f(a, b) return a + b end
    function m.n:g(v) return self[v] end
    return m.n.f(2, 3), m.n:g("x")
  `), [5n, null]);
});

test('runtime errors carry messages and line info', () => {
  assert.throws(() => run('local x = nil\nreturn x.y'), /attempt to index a nil value \(line 2\)/);
  assert.throws(() => run('local f = nil\nreturn f()'), /attempt to call a nil value \(line 2\)/);
  assert.throws(() => run('return #5'), /attempt to get length of a number value/);
  assert.throws(() => run('return true + 1'), /attempt to perform arithmetic on a boolean value/);
  const err = (() => { try { run('return nil + 1'); } catch (e) { return e; } })();
  assert.ok(err instanceof LuaRuntimeError);
  assert.equal(err.line, 1);
});

test('step() runs one instruction and run() enforces a step budget', () => {
  const vm = createVM('local x = 1\nx = x + 1\nreturn x', { maxHistory: 0 });
  const first = vm.step();
  assert.equal(first.op, 'CONST');
  assert.equal(first.steps, 1);
  assert.equal(first.done, false);
  vm.run();
  assert.equal(vm.result, 2n);
  const blocked = createVM('local x = 0\nwhile true do x = x + 1 end', { maxHistory: 0 });
  assert.throws(() => blocked.run({ maxSteps: 50 }), /step budget exceeded/);
});

test('inspect() exposes frames, locals and upvalues while stepped', () => {
  const vm = createVM(`
    local n = 5
    local function add(k) return n + k end
    result = add(2)
    return result
  `);
  let seenInside = null;
  while (!vm.done) {
    vm.step();
    const ins = vm.inspect();
    if (ins.depth === 2 && ins.frames[1].name === 'add' && !seenInside) seenInside = ins;
  }
  assert.ok(seenInside);
  assert.equal(seenInside.frames[1].upvalues.n, '5');
  assert.equal(seenInside.frames[1].locals.k, '2');
  const done = vm.inspect();
  assert.equal(done.done, true);
  assert.deepEqual(done.results, ['7']);
});

test('host can install JS values and native functions in globals', () => {
  const vm = createVM('return add(2, 3) + base');
  vm.globals.entries.set('base', 10n);
  vm.globals.entries.set('add', new LuaNative('add', (self, args) => args[0] + args[1]));
  vm.run();
  assert.equal(vm.result, 15n);
  const t = new LuaTable();
  t.entries.set('x', 1n);
  assert.ok(t instanceof LuaTable);
});
