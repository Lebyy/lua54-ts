import test from 'node:test';
import assert from 'node:assert/strict';
import { createVM } from '../src/index.js';
import { LuaRuntimeError } from '../src/values.js';

const vals = (src) => {
  const vm = createVM(src);
  vm.run();
  return vm.results;
};
const compileErr = (src, re) => {
  assert.throws(() => createVM(src), (e) => re.test(e.message));
};

test('backward goto: a loop written with a label', () => {
  assert.deepEqual(vals(`
    local i = 0
    ::top::
    i = i + 1
    if i < 3 then goto top end
    return i
  `), [3n]);
});

test('forward goto skips code', () => {
  assert.deepEqual(vals(`
    local s = 0
    goto skip
    s = s + 100
    ::skip::
    s = s + 1
    return s
  `), [1n]);
});

test('goto continue inside numeric and generic for loops', () => {
  assert.deepEqual(vals(`
    local s = 0
    for i = 1, 5 do
      if i % 2 == 0 then goto continue end
      s = s + i
      ::continue::
    end
    return s
  `), [9n]);
  assert.deepEqual(vals(`
    local out = {}
    for _, v in ipairs({"a", "b", "c"}) do
      if v == "b" then goto skip end
      out[#out + 1] = v
      ::skip::
    end
    return table.concat(out, ",")
  `), ['a,c']);
});

test('goto across nested blocks and out of a loop', () => {
  assert.deepEqual(vals(`
    local i = 0
    ::again::
    for k = 1, 2 do
      i = i + 1
      if i >= 4 then goto done end
    end
    goto again
    ::done::
    return i
  `), [4n]);
  assert.deepEqual(vals(`
    local n = 0
    do
      n = 1
      goto out
    end
    n = 99
    ::out::
    return n
  `), [1n]);
});

test('goto out of a nested loop to a label after the loop', () => {
  assert.deepEqual(vals(`
    local found = 0
    for i = 1, 3 do
      for j = 1, 3 do
        if i * j == 4 then
          found = i * 10 + j
          goto done
        end
      end
    end
    ::done::
    return found
  `), [22n]);
});

test('jumping into the scope of a local is a compile error', () => {
  compileErr('goto done\nlocal x = 1\n::done::\nreturn x', /jumps into the scope of local 'x'/);
  compileErr('local s = 0\ngoto skip\nlocal t = 2\n::skip::\nreturn s + t', /jumps into the scope of local 't'/);
});

test('a label with the same name twice is an error; missing label too', () => {
  compileErr('::a::\n::a::\nreturn 1', /already defined/);
  compileErr('goto nowhere\nreturn 1', /no visible label 'nowhere'/);
});

test('goto in a function body is local to that function', () => {
  assert.deepEqual(vals(`
    local function f(n)
      local i = 0
      ::again::
      i = i + 1
      if i < n then goto again end
      return i
    end
    return f(4)
  `), [4n]);
  compileErr('goto inside\nlocal function g() ::inside:: end\nreturn g()', /no visible label 'inside'/);
});

test('goto works with break in the same loop', () => {
  assert.deepEqual(vals(`
    local s = 0
    for i = 1, 10 do
      if i == 2 then goto skip end
      if i == 5 then break end
      s = s + i
      ::skip::
    end
    return s
  `), [1n + 3n + 4n]);
});

test('goto is rewind-safe (labels are just code positions)', () => {
  const vm = createVM(`
    local i = 0
    ::top::
    i = i + 1
    if i < 3 then goto top end
    return i
  `);
  vm.run();
  assert.equal(vm.result, 3n);
  assert.equal(vm.rewind(2), true);
  vm.run();
  assert.equal(vm.result, 3n);
});
