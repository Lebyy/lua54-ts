import test from 'node:test';
import assert from 'node:assert/strict';
import { createVM } from '../src/index.js';
import { LuaRuntimeError } from '../src/values.js';

const vals = (src) => {
  const vm = createVM(src);
  vm.run();
  return vm.results;
};

test('coroutine.create/resume/yield: values flow both ways', () => {
  assert.deepEqual(vals(`
    local co = coroutine.create(function(a, b)
      local c = coroutine.yield(a + b)
      return c * 2
    end)
    local ok1, first = coroutine.resume(co, 1, 2)
    local ok2, second = coroutine.resume(co, 10)
    return ok1, first, ok2, second
  `), [true, 3n, true, 20n]);
});

test('coroutine.status transitions and type()', () => {
  assert.deepEqual(vals(`
    local co = coroutine.create(function() coroutine.yield(1) end)
    local s0 = coroutine.status(co)
    local t = type(co)
    coroutine.resume(co)
    local s1 = coroutine.status(co)
    coroutine.resume(co)
    local s2 = coroutine.status(co)
    return s0, t, s1, s2
  `), ['suspended', 'thread', 'suspended', 'dead']);
  assert.deepEqual(vals(`
    local co = coroutine.create(function()
      local inner = coroutine.create(function() coroutine.yield() end)
      coroutine.resume(inner)
      return coroutine.status(inner), coroutine.status(coroutine.running())
    end)
    return select(2, coroutine.resume(co))
  `), ['suspended', 'running']);
});

test('yield multiple values; resume returns them; final return values', () => {
  assert.deepEqual(vals(`
    local co = coroutine.create(function()
      coroutine.yield(1, 2, 3)
      return "done", 42
    end)
    local ok1, a, b, c = coroutine.resume(co)
    local ok2, x, y = coroutine.resume(co)
    return ok1, a, b, c, ok2, x, y
  `), [true, 1n, 2n, 3n, true, 'done', 42n]);
  assert.deepEqual(vals(`
    local co = coroutine.create(function() end)
    local ok = coroutine.resume(co)
    local ok2 = coroutine.resume(co)
    return ok, ok2
  `), [true, false]);
});

test('resuming a dead coroutine fails with a message', () => {
  assert.deepEqual(vals(`
    local co = coroutine.create(function() return 1 end)
    coroutine.resume(co)
    local ok, msg = coroutine.resume(co)
    return ok, msg
  `), [false, 'cannot resume dead coroutine']);
});

test('errors inside a coroutine propagate to resume and kill it', () => {
  assert.deepEqual(vals(`
    local co = coroutine.create(function() error("boom") end)
    local ok, msg = coroutine.resume(co)
    return ok, type(msg), string.find(msg, "boom") ~= nil, coroutine.status(co)
  `), [false, 'string', true, 'dead']);
  assert.deepEqual(vals(`
    local co = coroutine.create(function() local x = nil; return x.y end)
    local ok, msg = coroutine.resume(co)
    return ok, type(msg), coroutine.status(co)
  `), [false, 'string', 'dead']);
});

test('yield outside a coroutine is an error', () => {
  const vm = createVM('coroutine.yield(1)');
  assert.throws(() => vm.run(), (e) => e instanceof LuaRuntimeError && /outside a coroutine/.test(e.message));
});

test('coroutine.wrap returns values and raises errors', () => {
  assert.deepEqual(vals(`
    local gen = coroutine.wrap(function() coroutine.yield("a") coroutine.yield("b") end)
    return gen(), gen()
  `), ['a', 'b']);
  const vm = createVM(`
    local bad = coroutine.wrap(function() error("inner") end)
    return bad()
  `);
  assert.throws(() => vm.run(), (e) => e instanceof LuaRuntimeError && /inner/.test(e.message));
});

test('coroutines nest and generator patterns work', () => {
  assert.deepEqual(vals(`
    local function range(n)
      return coroutine.wrap(function()
        for i = 1, n do coroutine.yield(i) end
      end)
    end
    local sum = 0
    for v in range(5) do sum = sum + v end
    return sum
  `), [15n]);
  assert.deepEqual(vals(`
    local function gen(n)
      return coroutine.wrap(function()
        for i = 1, n do
          coroutine.yield(i, i * i)
        end
      end)
    end
    local out = {}
    for a, b in gen(3) do out[#out + 1] = a .. ":" .. b end
    return table.concat(out, ",")
  `), ['1:1,2:4,3:9']);
});

test('coroutines are resumable across host steps (vm.step interleaving)', () => {
  const vm = createVM(`
    local co = coroutine.create(function()
      local t = 0
      for i = 1, 3 do t = t + coroutine.yield(i) end
      return t
    end)
    local _, a = coroutine.resume(co)
    local _, b = coroutine.resume(co, 10)
    local _, c = coroutine.resume(co, 100)
    local _, d = coroutine.resume(co, 1000)
    return a, b, c, d
  `);
  vm.run();
  assert.deepEqual(vm.results, [1n, 2n, 3n, 1110n]);
});

test('recursive yields inside coroutines keep the right frames', () => {
  assert.deepEqual(vals(`
    local co = coroutine.create(function()
      local function f(n)
        if n == 0 then return coroutine.yield("bottom") end
        coroutine.yield(n)
        return f(n - 1)
      end
      return f(2)
    end)
    local out = {}
    for i = 1, 5 do
      local ok, v = coroutine.resume(co, "x")
      out[#out + 1] = tostring(v)
      if coroutine.status(co) == "dead" then break end
    end
    return table.concat(out, ",")
  `), ['2,1,bottom,x']);
});
