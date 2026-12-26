import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createVM } from '../src/index.js';

const run = (src, opts = {}) => {
  const vm = createVM(src, opts);
  vm.run();
  return vm;
};

const tmpFile = (name) => path.join(os.tmpdir(), `lua54-ts-os-${process.pid}-${name}`);

test('os.remove deletes a file and returns true; missing file returns nil, msg', () => {
  const f = tmpFile('rm.txt');
  fs.writeFileSync(f, 'x');
  try {
    const vm = run(`return os.remove("${f}")`);
    assert.deepEqual(vm.results, [true]);
    assert.equal(fs.existsSync(f), false);
    const vm2 = run(`local ok, err = os.remove("${f}")\nreturn ok, type(err)`);
    assert.deepEqual(vm2.results, [null, 'string']);
  } finally {
    fs.rmSync(f, { force: true });
  }
});

test('os.rename moves a file; renaming a missing file returns nil, msg', () => {
  const a = tmpFile('ren-a.txt');
  const b = tmpFile('ren-b.txt');
  fs.writeFileSync(a, 'hello\n');
  try {
    const vm = run(`return os.rename("${a}", "${b}")`);
    assert.deepEqual(vm.results, [true]);
    assert.equal(fs.existsSync(a), false);
    assert.equal(fs.readFileSync(b, 'utf8'), 'hello\n');
    const vm2 = run(`local ok, err = os.rename("${tmpFile('nope')}", "${b}")\nreturn ok, type(err)`);
    assert.deepEqual(vm2.results, [null, 'string']);
  } finally {
    fs.rmSync(a, { force: true });
    fs.rmSync(b, { force: true });
  }
});

test('os.tmpname returns a unique path string', () => {
  const vm = run('local a, b = os.tmpname(), os.tmpname()\nreturn type(a), a ~= b, #a > 0');
  assert.deepEqual(vm.results, ['string', true, true]);
});

test('os.exit sets the VM exit code and stops execution', () => {
  const vm = run('local x = 1\nos.exit(3)\nx = 2\nreturn x');
  assert.equal(vm.exitCode, 3);
  assert.equal(vm.exited, true);
  assert.equal(vm.done, true);
  const vm2 = run('os.exit()');
  assert.equal(vm2.exitCode, 0);
  assert.equal(vm2.exited, true);
  const vm3 = run('os.exit(true, 7)');
  assert.equal(vm3.exitCode, 7);
  assert.equal(vm3.exited, true);
  const vm4 = run('return 1');
  assert.equal(vm4.exited, undefined);
});

test('os.date honours ! for UTC and stays local without it', () => {
  // 2026-01-01 00:00:00 UTC
  const t = 1767225600;
  const vm = run(`return os.date("!%Y-%m-%d %H:%M:%S", ${t})`);
  assert.deepEqual(vm.results, ['2026-01-01 00:00:00']);
  const vm2 = run(`return os.date("!%Y", ${t}), os.date("!%H", ${t})`);
  assert.deepEqual(vm2.results, ['2026', '00']);
  // *t with ! reports UTC fields and isdst=false
  const vm3 = run(`local d = os.date("!*t", ${t})\nreturn d.year, d.month, d.day, d.hour, d.isdst`);
  assert.deepEqual(vm3.results, [2026n, 1n, 1n, 0n, false]);
  // without ! the local year is still 2026 in any timezone for this instant
  const vm4 = run(`local t = os.time({year=2026,month=7,day=1,hour=12,min=0,sec=0})\nreturn os.date("%Y-%m-%d %H:%M:%S", t)`);
  assert.deepEqual(vm4.results, ['2026-07-01 12:00:00']);
});
