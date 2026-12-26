import test from 'node:test';
import assert from 'node:assert/strict';
import { createVM } from '../src/index.js';
import { LuaRuntimeError } from '../src/values.js';

const COUNTER = `
local calls = 0
local function tick()
  calls = calls + 1
  return calls
end
local total = 0
for i = 1, 4 do
  total = total + tick()
end
seen = { calls = calls, total = total }
return total
`;

test('rewind(n) restores pc, locals, done flag and step count', () => {
  const vm = createVM('local a = 1\na = a + 2\nreturn a');
  vm.run();
  assert.equal(vm.result, 3n);
  assert.equal(vm.done, true);
  const finalSteps = vm.steps;
  assert.equal(vm.rewind(1), true);
  assert.equal(vm.done, false);
  assert.equal(vm.steps, finalSteps - 1);
  assert.equal(vm.result, null);
  // the rewind target is the state *before* the last instruction (RET): a is still 3
  assert.equal(vm.inspect().frames[0].locals.a, '3');
  vm.run();
  assert.equal(vm.result, 3n);
  assert.equal(vm.steps, finalSteps); // re-executed exactly the rewound instruction
});

test('rewind rolls back upvalue cells and globals, then re-running is deterministic', () => {
  const vm = createVM(COUNTER, { maxHistory: 4000 });
  let mark = null;
  while (!vm.done) {
    vm.step();
    const ins = vm.inspect();
    if (!mark && ins.frames[0].locals.total === '3') mark = ins.steps;
  }
  assert.equal(vm.result, 10n);
  assert.equal(vm.globals.entries.get('seen').entries.get('calls'), 4n);
  const totalSteps = vm.steps;

  assert.equal(vm.rewind(totalSteps - mark), true);
  const state = vm.inspect();
  assert.equal(state.steps, mark);
  assert.equal(state.done, false);
  assert.equal(vm.result, null);
  assert.equal(state.frames[0].locals.total, '3');
  assert.equal(state.frames[0].locals.calls, '2');
  // `seen` was assigned after the mark: the global must be gone
  assert.equal(vm.globals.entries.has('seen'), false);

  vm.run();
  assert.equal(vm.result, 10n);
  assert.equal(vm.globals.entries.get('seen').entries.get('calls'), 4n);
  assert.equal(vm.globals.entries.get('seen').entries.get('total'), 10n);
});

test('rewind restores table contents in place (identity preserved, later keys removed)', () => {
  const vm = createVM('g = {x = 1}\ng.y = 2\ng.x = 9\nreturn g.x');
  let beforeTable = null;
  let beforeEntries = null;
  let mark = null;
  while (!vm.done) {
    vm.step();
    const g = vm.globals.entries.get('g');
    if (!mark && g && g.entries.has('x') && !g.entries.has('y')) {
      mark = vm.steps;
      beforeTable = g;
      beforeEntries = [...g.entries.entries()];
    }
  }
  assert.equal(vm.result, 9n);
  assert.deepEqual(beforeEntries, [['x', 1n]]);
  vm.rewind(vm.steps - mark);
  const restored = vm.globals.entries.get('g');
  assert.equal(restored, beforeTable); // same table object
  assert.deepEqual([...restored.entries.entries()], [['x', 1n]]);
  assert.equal(restored.entries.has('y'), false);
  vm.run();
  assert.equal(vm.result, 9n);
  assert.equal(restored.entries.get('y'), 2n);
  assert.equal(restored.entries.get('x'), 9n);
});

test('rewind across a function call restores the call stack', () => {
  const vm = createVM('local function f() return 1 end\nlocal x = f()\nreturn x');
  let inside = null;
  while (!vm.done) {
    vm.step();
    const ins = vm.inspect();
    if (!inside && ins.depth === 2) inside = { steps: ins.steps, names: ins.frames.map((f) => f.name) };
  }
  assert.ok(inside);
  const steps = vm.steps;
  vm.rewind(steps - inside.steps);
  const back = vm.inspect();
  assert.equal(back.depth, 2);
  assert.deepEqual(back.frames.map((f) => f.name), inside.names);
  vm.run();
  assert.equal(vm.result, 1n);
});

test('rewind works after helper frames unwound: pcall error and uncaught error', () => {
  const vm = createVM('local ok, err = pcall(function() error("boom") end)\nreturn ok, err');
  vm.run();
  assert.deepEqual(vm.results, [false, 'boom']);
  assert.equal(vm.rewind(3), true);
  vm.run();
  assert.deepEqual(vm.results, [false, 'boom']);

  const bad = createVM('error("nope")');
  assert.throws(() => { while (!bad.done) bad.step(); }, /nope/);
  assert.equal(bad.done, false);
  assert.equal(bad.frames.length, 1);
  assert.equal(bad.rewind(1), true);
  assert.throws(() => bad.run(), /nope/);
});

test('rewind argument validation and empty history', () => {
  const vm = createVM('return 1');
  assert.equal(vm.rewind(1), false); // nothing executed yet
  assert.throws(() => vm.rewind(0), /positive integer/);
  assert.throws(() => vm.rewind(-2), /positive integer/);
  assert.throws(() => vm.rewind(1.5), /positive integer/);
  const noHistory = createVM('return 1', { maxHistory: 0 });
  noHistory.run();
  assert.throws(() => noHistory.rewind(1), /history is disabled/);
});

test('history is bounded by maxHistory; rewind clamps to what is available', () => {
  const vm = createVM('local n = 0\nfor i = 1, 10 do n = n + 1 end\nreturn n', { maxHistory: 5 });
  for (let i = 0; i < 20; i += 1) vm.step();
  assert.equal(vm.history.length, 5);
  assert.equal(vm.rewind(10), true); // only 5 snapshots exist
  assert.equal(vm.history.length, 0);
  assert.equal(vm.steps, 15);
  assert.equal(vm.rewind(1), false);
  vm.run();
  assert.equal(vm.result, 10n);
});

test('re-stepping after rewind produces the identical instruction sequence', () => {
  const src = 'local t = 0\nfor i = 1, 4 do t = t + i end\nreturn t';
  const vm = createVM(src);
  const ops = [];
  while (!vm.done) ops.push(vm.step().op);
  const total = vm.steps;
  vm.rewind(12);
  const again = [];
  for (let i = 0; i < 12; i += 1) again.push(vm.step().op);
  assert.deepEqual(again, ops.slice(total - 12));
  assert.equal(vm.done, true);
});

test('snapshot keeps table identity across rewind for tables in upvalues', () => {
  const vm = createVM('g = {n = 0}\nlocal function bump() g.n = g.n + 1 end\nbump()\nbump()\nreturn g.n');
  let mark = null;
  while (!vm.done) {
    vm.step();
    const g = vm.globals.entries.get('g');
    if (!mark && g && g.entries.get('n') === 1n) mark = vm.steps;
  }
  assert.equal(vm.result, 2n);
  vm.rewind(vm.steps - mark);
  assert.equal(vm.globals.entries.get('g').entries.get('n'), 1n);
  vm.run();
  assert.equal(vm.result, 2n);
});

test('rewind rolls back frames created after the snapshot (pcall frames gone)', () => {
  const vm = createVM('local ok = pcall(function() return 1 end)\nlocal x = 5\nreturn x');
  let mark = null;
  while (!vm.done) {
    vm.step();
    const ins = vm.inspect();
    const f0 = ins.frames[0];
    if (!mark && f0 && f0.locals.ok === 'true') mark = vm.steps;
  }
  assert.equal(vm.result, 5n);
  vm.rewind(vm.steps - mark);
  assert.equal(vm.inspect().depth, 1);
  assert.equal(vm.inspect().frames[0].locals.x, 'nil'); // slot exists in the proto; value is still nil at the mark
  vm.run();
  assert.equal(vm.result, 5n);
});

test('uncaught runtime error instances stay LuaRuntimeError across rewind', () => {
  const vm = createVM('local t = nil\nt.x = 1', { maxHistory: 10 });
  let err = null;
  try { vm.run(); } catch (e) { err = e; }
  assert.ok(err instanceof LuaRuntimeError);
  assert.match(err.message, /attempt to index a nil value/);
  vm.rewind(1);
  let err2 = null;
  try { vm.run(); } catch (e) { err2 = e; }
  assert.ok(err2 instanceof LuaRuntimeError);
  assert.equal(err.line, 2);
});
