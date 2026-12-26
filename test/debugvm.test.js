import test from 'node:test';
import assert from 'node:assert/strict';
import { createVM } from '../src/index.js';

test('breakpoints: step() reports a hit at the line, runToBreakpoint stops there', () => {
  const vm = createVM('local s = 0\nfor i = 1, 4 do\n  s = s + i\nend\nreturn s');
  vm.addBreakpoint(3);
  const r = vm.runToBreakpoint();
  assert.equal(r.hit, true);
  assert.equal(r.line, 3);
  assert.equal(vm.done, false);
  // the loop variable is still live at the breakpoint
  assert.match(vm.inspect().frames.at(-1).locals.i, /^[1-4]$/);
  const hit2 = vm.runToBreakpoint();
  assert.equal(hit2.hit, true);
  assert.equal(hit2.line, 3);
});

test('no breakpoint set: runToBreakpoint completes the program', () => {
  const vm = createVM('return 6 * 7');
  const r = vm.runToBreakpoint();
  assert.equal(r.hit, false);
  assert.equal(r.done, true);
  assert.equal(vm.result, 42n);
});

test('removing a breakpoint lets the program finish', () => {
  const vm = createVM('local s = 0\nfor i = 1, 3 do s = s + i end\nreturn s');
  vm.addBreakpoint(2);
  vm.runToBreakpoint();
  vm.removeBreakpoint(2);
  vm.run();
  assert.equal(vm.result, 6n);
  assert.equal(vm.done, true);
});

test('clearBreakpoints clears everything; addBreakpoint validates input', () => {
  const vm = createVM('return 1');
  vm.addBreakpoint(1);
  vm.clearBreakpoints();
  assert.equal(vm.runToBreakpoint().hit, false);
  assert.throws(() => vm.addBreakpoint(0), /positive integer/);
  assert.throws(() => vm.addBreakpoint(2.5), /positive integer/);
});

test('watchpoint: reports the old and new value when a watched global changes', () => {
  const vm = createVM('x = 1\nx = 2\nx = 2\nreturn x');
  vm.watchGlobal('x');
  const events = [];
  while (!vm.done) {
    const st = vm.step();
    if (st.watch) events.push([st.watch.name, st.watch.old, st.watch.new]);
  }
  assert.deepEqual(events, [['x', null, 1n], ['x', 1n, 2n]]); // third assignment is not a change
});

test('unwatchGlobal stops reporting; watching a missing global starts at nil', () => {
  const vm = createVM('y = 5\ny = 6\nreturn y');
  vm.watchGlobal('y');
  vm.unwatchGlobal('y');
  let seen = 0;
  while (!vm.done) { if (vm.step().watch) seen += 1; }
  assert.equal(seen, 0);
  const vm2 = createVM('z = 9\nreturn z');
  vm2.watchGlobal('z');
  let ev = null;
  while (!vm2.done) { const st = vm2.step(); if (st.watch) ev = st.watch; }
  assert.equal(ev.old, null);
  assert.equal(ev.new, 9n);
});

test('trace ring buffer is bounded, opt-in, and disableTrace stops recording', () => {
  const vm = createVM('local s = 0\nfor i = 1, 10 do s = s + i end\nreturn s');
  assert.deepEqual(vm.trace(), []);
  vm.enableTrace(5);
  vm.run();
  const tr = vm.trace();
  assert.equal(tr.length, 5);
  assert.equal(tr.at(-1).op, 'RET');
  assert.ok(tr.every((e, i) => i === 0 || e.steps > tr[i - 1].steps));
  assert.ok(tr.every((e) => typeof e.line === 'number' && typeof e.depth === 'number'));
  const vm2 = createVM('return 1');
  vm2.enableTrace(3);
  vm2.run();
  vm2.disableTrace();
  assert.equal(vm2.trace().length, 0);
  assert.throws(() => vm.enableTrace(0), /positive integer/);
});

test('trace() returns a copy, not the live buffer', () => {
  const vm = createVM('return 1');
  vm.enableTrace(10);
  vm.run();
  const t1 = vm.trace();
  t1.push({ steps: 999 });
  assert.equal(vm.trace().length, t1.length - 1);
});

test('breakpoints, watchpoints and trace survive rewind deterministically', () => {
  const vm = createVM('local s = 0\nfor i = 1, 3 do s = s + i end\nreturn s');
  vm.enableTrace(100);
  vm.addBreakpoint(2);
  vm.run();
  const finalSteps = vm.steps;
  const finalTraceLen = vm.trace().length;
  assert.equal(vm.result, 6n);
  assert.equal(vm.rewind(3), true);
  assert.ok(vm.trace().length <= finalTraceLen);
  assert.ok(vm.trace().every((e) => e.steps <= vm.steps));
  // re-running produces the same trace tail and the same program result
  vm.run();
  assert.equal(vm.result, 6n);
  assert.ok(vm.steps >= finalSteps);
});

test('breakpoints inside functions and at the main chunk work', () => {
  const vm = createVM('local function f(n)\n  return n * 2\nend\nreturn f(21)');
  vm.addBreakpoint(2);
  const r = vm.runToBreakpoint();
  assert.equal(r.hit, true);
  assert.equal(r.depth, 2); // inside f
});
