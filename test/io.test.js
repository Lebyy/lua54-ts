import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createVM } from '../src/index.js';
import { LuaRuntimeError } from '../src/values.js';

const run = (src, options = {}) => {
  const vm = createVM(src, options);
  vm.run();
  return vm;
};
const tmp = (name) => path.join(os.tmpdir(), `lua54-ts-${process.pid}-${name}`);

test('io.write appends to the VM output buffer and returns the file', () => {
  const vm = run('io.write("a", "b", "\\n")\nio.write("c")\nreturn 1');
  assert.equal(vm.output.join(''), 'ab\nc');
  assert.equal(vm.result, 1n);
  const vm2 = run('local f = io.write("x")\nreturn type(f)');
  assert.equal(vm2.result, 'userdata'); // PUC file handles are userdata
  assert.equal(run('io.write(7)').output.join(''), '7'); // numbers are coerced
});

test('io.read from a provided stdin buffer: line, all, number, count', () => {
  assert.deepEqual(run('return io.read("l")', { stdin: 'hello\nworld\n' }).results, ['hello']);
  assert.deepEqual(run('return io.read("L")', { stdin: 'hello\nworld\n' }).results, ['hello\n']);
  assert.deepEqual(run('return io.read("a")', { stdin: 'x\ny' }).results, ['x\ny']);
  assert.deepEqual(run('return io.read("n")', { stdin: '  42 rest' }).results, [42]);
  assert.deepEqual(run('return io.read(3)', { stdin: 'abcdef' }).results, ['abc']);
  assert.deepEqual(run('return io.read("l")', { stdin: '' }).results, [null]);
  // two reads advance the shared cursor
  assert.deepEqual(run('local a = io.read("l")\nlocal b = io.read("l")\nreturn a, b', { stdin: 'one\ntwo\n' }).results, ['one', 'two']);
});

test('io.read defaults to a line and handles a final line without a newline', () => {
  assert.deepEqual(run('return io.read()', { stdin: 'solo' }).results, ['solo']);
  assert.deepEqual(run('local a = io.read()\nlocal b = io.read()\nreturn a, b', { stdin: 'x\ny' }).results, ['x', 'y']);
});

test('io.open write, close, then read back; :lines and :close', () => {
  const file = tmp('rw.txt');
  try {
    const vm = run(`
      local f = assert(io.open("${file}", "w"))
      f:write("first\\nsecond\\n")
      f:close()
      local g = assert(io.open("${file}", "r"))
      local a = g:read("l")
      local b = g:read("L")
      local c = g:read("l")
      g:close()
      return a, b, c
    `);
    assert.deepEqual(vm.results, ['first', 'second\n', null]);
    assert.equal(fs.readFileSync(file, 'utf8'), 'first\nsecond\n');
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('io.open failure returns nil plus a message; io.lines iterates a file', () => {
  const missing = tmp('nope.txt');
  const vm = run(`local f, err = io.open("${missing}", "r")\nreturn f == nil, type(err)`);
  assert.deepEqual(vm.results, [true, 'string']);
  const file = tmp('lines.txt');
  try {
    fs.writeFileSync(file, 'a\nb\nc\n');
    const vm2 = run(`
      local out = {}
      for line in io.lines("${file}") do out[#out + 1] = line end
      return table.concat(out, ",")
    `);
    assert.deepEqual(vm2.results, ['a,b,c']);
    const vm3 = run(`
      local f = assert(io.open("${file}", "r"))
      local out = {}
      for line in f:lines() do out[#out + 1] = line end
      f:close()
      return table.concat(out, "|")
    `);
    assert.deepEqual(vm3.results, ['a|b|c']);
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('using a closed file is an error', () => {
  const file = tmp('closed.txt');
  try {
    fs.writeFileSync(file, 'x\n');
    const vm = createVM(`
      local f = assert(io.open("${file}", "r"))
      f:close()
      return f:read("l")
    `);
    assert.throws(() => vm.run(), (e) => e instanceof LuaRuntimeError && /closed file/.test(e.message));
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('io.lines on a missing file raises a Lua error', () => {
  const vm = createVM(`for l in io.lines("${tmp('absent.txt')}") do end`);
  assert.throws(() => vm.run(), (e) => e instanceof LuaRuntimeError && /cannot open file/.test(e.message));
});

test('debug.traceback returns a string with the message and frames', () => {
  const vm = run('local tb = debug.traceback("boom")\nreturn tb');
  assert.equal(typeof vm.result, 'string');
  assert.match(vm.result, /^boom\nstack traceback:\n/);
  assert.match(vm.result, /main chunk/);
  const vm2 = run(`
    local function inner() return debug.traceback("deep") end
    return inner()
  `);
  assert.match(vm2.result, /^deep\nstack traceback:\n/);
  assert.match(vm2.result, /in inner/);
  assert.deepEqual(run('return debug.traceback()').results, ['stack traceback:\n\t[string "..."]:1: in main chunk']);
});

test('debug.getinfo returns source fields for a level and for a function', () => {
  const vm = run('local i = debug.getinfo(1)\nreturn i.what, i.short_src, i.currentline > 0, i.linedefined >= 0');
  assert.deepEqual(vm.results, ['main', '[string "..."]', true, true]);
  const vm2 = run(`
    local function f() return debug.getinfo(1) end
    local i = f()
    return i.what, i.name, i.currentline > 0
  `);
  assert.deepEqual(vm2.results, ['Lua', 'f', true]);
  const vm3 = run(`
    local function g() end
    local i = debug.getinfo(g)
    return i.what, i.name, i.currentline, type(i.func)
  `);
  assert.deepEqual(vm3.results, ['Lua', 'g', -1n, 'function']);
  const vm4 = run('local i = debug.getinfo(99)\nreturn i');
  assert.deepEqual(vm4.results, [null]);
  const vm5 = run('local i = debug.getinfo(print)\nreturn i.what, i.source');
  assert.deepEqual(vm5.results, ['C', '=[C]']);
});

test('debug.getinfo in a named chunk reports the chunk name', () => {
  const vm = run('local i = debug.getinfo(1)\nreturn i.source, i.short_src', { name: 'demo.lua' });
  assert.deepEqual(vm.results, ['@demo.lua', 'demo.lua']);
});

test('io/debug work under rewind', () => {
  const vm = createVM('local a = debug.getinfo(1).what\nlocal b = io.read("l")\nreturn a, b', { stdin: 'line\n' });
  vm.run();
  assert.deepEqual(vm.results, ['main', 'line']);
  assert.equal(vm.rewind(2), true);
  vm.run();
  assert.deepEqual(vm.results, ['main', 'line']);
});

test('io.read rejects an unknown format; io.open rejects an unknown mode', () => {
  const vm = createVM('return io.read("z")', { stdin: 'abc' });
  assert.throws(() => vm.run(), (e) => e instanceof LuaRuntimeError && /invalid format/.test(e.message));
  const vm2 = run('local f, err = io.open("x.txt", "q")\nreturn f == nil, type(err)');
  assert.deepEqual(vm2.results, [true, 'string']);
});

test('io.write output is visible to the host and print keeps working alongside', () => {
  const vm = run('io.write("a")\nprint("b")\nio.write("c")');
  assert.equal(vm.output.join('\n'), 'a\nb\nc');
});
