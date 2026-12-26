import test from 'node:test';
import assert from 'node:assert/strict';
import { createVM } from '../src/index.js';
import { LuaRuntimeError } from '../src/values.js';

const vals = (src) => {
  const vm = createVM(src);
  vm.run();
  return vm.results;
};

test('varargs: ... expands into return, calls, and assignments', () => {
  assert.deepEqual(vals('local function f(...) return ... end\nreturn f(1, 2, 3)'), [1n, 2n, 3n]);
  assert.deepEqual(vals('local function f(...) local a, b = ... return a, b end\nreturn f("x")'), ['x', null]);
  assert.deepEqual(vals(`
    local function sum(...)
      local s = 0
      for i, v in ipairs({...}) do s = s + v end
      return s
    end
    return sum(1, 2, 3, 4)
  `), [10n]);
});

test('varargs: fixed params are filled first, extras are ...', () => {
  assert.deepEqual(vals(`
    local function f(a, b, ...)
      return a, b, select('#', ...), ...
    end
    return f(1, 2, 3, 4)
  `), [1n, 2n, 2n, 3n, 4n]);
  assert.deepEqual(vals('local function f(a, b, ...) return a, b, select("#", ...) end\nreturn f(1)'), [1n, null, 0n]);
});

test('varargs: calls and method calls forward ... correctly', () => {
  assert.deepEqual(vals(`
    local function pair() return 7, 8 end
    local function f(...) return ... end
    return f(pair())
  `), [7n, 8n]);
  assert.deepEqual(vals(`
    local t = { base = 10 }
    function t:add(...) local s = self.base for i, v in ipairs({...}) do s = s + v end return s end
    return t:add(1, 2, 3)
  `), [16n]);
  assert.deepEqual(vals(`
    local function tail(...) return select('#', ...) end
    local function f(...) return tail(...) end
    return f(1, 2, 3)
  `), [3n]);
});

test('varargs: table constructor expands only in the last position', () => {
  assert.deepEqual(vals(`
    local function pair() return 2, 3 end
    local t = {1, pair()}
    local u = {pair(), 1}
    return #t, t[1], t[2], t[3], #u, u[1], u[2]
  `), [3n, 1n, 2n, 3n, 2n, 2n, 1n]);
});

test('varargs: main chunk accepts ...', () => {
  assert.deepEqual(vals('return select("#", ...), ...'), [0n]);
});

test('select: count, positive index, negative index, errors', () => {
  assert.deepEqual(vals('local function f(...) return select("#", ...) end\nreturn f("a", "b", "c")'), [3n]);
  assert.deepEqual(vals('local function f(...) return select(2, ...) end\nreturn f("a", "b", "c")'), ['b', 'c']);
  assert.deepEqual(vals('local function f(...) return select(-1, ...) end\nreturn f("a", "b", "c")'), ['c']);
  assert.deepEqual(vals('local function f(...) return select(9, ...) end\nreturn f("a")'), []);
  const vm = createVM('local function f(...) return select(0, ...) end\nreturn f(1, 2)');
  assert.throws(() => vm.run(), (e) => e instanceof LuaRuntimeError && /index out of range/.test(e.message));
});

test('varargs are per-frame and survive rewind', () => {
  const vm = createVM(`
    local function f(...)
      local n = select('#', ...)
      return n
    end
    local total = 0
    for i = 1, 3 do total = total + f(i, i) end
    return total
  `);
  vm.run();
  assert.equal(vm.result, 6n);
  assert.equal(vm.rewind(4), true);
  vm.run();
  assert.equal(vm.result, 6n);
});

test('nested varargs do not leak between frames', () => {
  assert.deepEqual(vals(`
    local function inner(...) return select('#', ...) end
    local function outer(...)
      local a = inner(1)
      return a, select('#', ...), ...
    end
    return outer("x", "y")
  `), [1n, 2n, 'x', 'y']);
});

test('nested multi-value calls do not clobber each other (stack marker)', () => {
  assert.deepEqual(vals(`
    local function f(...)
      local s = 0
      for _, v in ipairs({...}) do s = s + v end
      return s, select('#', ...)
    end
    return f(1, 2)
  `), [3n, 2n]);
  assert.deepEqual(vals(`
    local function g(...) return select('#', ...) end
    local function f(...) return g(1, 2, ...), 99 end
    return f(7)
  `), [3n, 99n]);
});
