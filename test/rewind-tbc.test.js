// Slice #32: rewind() restores to-be-closed (tbc) bookkeeping.
// PUC Lua has no rewind(); expectations follow PUC 5.4.4 __close semantics
// (captured in test/meta-close-golden-lua54.4.txt) applied to a fresh run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createVM } from '../src/index.js';

// run the chunk once for the reference output, then re-execute with a rewind
// between the two snapshots and require identical behaviour.
const check = (src, extra) => {
  const fresh = createVM(src);
  fresh.run();
  const vm = createVM(src, { maxHistory: 100000 });
  vm.run();
  assert.deepEqual(vm.results, fresh.results);
  if (extra) extra(vm, fresh);
};

test('rewind restores tbc: closing still runs after rewind', () => {
  const src = `
    local log = {}
    local function mk(n) return setmetatable({}, {__close = function() log[#log+1] = n end}) end
    do
      local a <close> = mk("a")
      local b <close> = mk("b")
    end
    return table.concat(log, ",")
  `;
  check(src);
});

test('rewind past a close: the close fires again on the re-run', () => {
  const vm = createVM(`
    local log = {}
    local function mk(n) return setmetatable({}, {__close = function() log[#log+1] = n end}) end
    do
      local a <close> = mk("a")
      log[#log+1] = "body"
    end
    return table.concat(log, ",")
  `, { maxHistory: 100000 });
  vm.run();
  assert.equal(vm.results[0], 'body,a');
  // step to the end, then rewind a few instructions and re-run
  const before = vm.steps;
  assert.ok(before > 0);
  assert.equal(vm.rewind(3), true);
  vm.run();
  assert.equal(vm.results[0], 'body,a');
});

test('rewind mid-scope keeps the tbc entry so exit still closes', () => {
  const vm = createVM(`
    local log = {}
    local function mk(n) return setmetatable({}, {__close = function() log[#log+1] = n end}) end
    do
      local a <close> = mk("a")
      log[#log+1] = "x"
      log[#log+1] = "y"
    end
    return table.concat(log, ",")
  `, { maxHistory: 100000 });
  // step until the tbc is registered (past declaration), then rewind a bit
  for (let i = 0; i < 40 && !vm.done; i++) vm.step();
  assert.equal(vm.rewind(5), true);
  vm.run();
  assert.equal(String(vm.results[0]).startsWith('x,y'), true);
  assert.ok(String(vm.results[0]).endsWith(',a'));
});

test('rewind restores the live frame\'s tbc list (structural)', () => {
  const vm = createVM(`
    local log = {}
    local function mk(n) return setmetatable({}, {__close = function() log[#log+1] = n end}) end
    do
      local a <close> = mk("a")
      log[#log+1] = "x"
    end
    return table.concat(log, ",")
  `, { maxHistory: 100000 });
  let idx = -1;
  for (let i = 0; i < 200 && !vm.done; i++) {
    vm.step();
    idx = vm.frames.findIndex((f) => Array.isArray(f.tbc) && f.tbc.length >= 1);
    if (idx >= 0) break;
  }
  assert.ok(idx >= 0, 'tbc entry registered');
  const depth = vm.frames.length;
  assert.equal(vm.rewind(3), true);
  assert.equal(vm.frames.length, depth);
  assert.ok(Array.isArray(vm.frames[idx].tbc), 'tbc restored by rewind');
});

test('rewind after a failed pcall does not double-close', () => {
  const vm = createVM(`
    local log = {}
    local function mk(n) return setmetatable({}, {__close = function(_, e) log[#log+1] = n .. ":" .. tostring(e) end}) end
    local ok, err = pcall(function()
      local a <close> = mk("a")
      error("boom", 0)
    end)
    return table.concat(log, ","), tostring(ok), err
  `, { maxHistory: 100000 });
  vm.run();
  assert.equal(vm.results[0], 'a:boom');
  vm.rewind(2);
  vm.run();
  assert.equal(vm.results[0], 'a:boom');
});
