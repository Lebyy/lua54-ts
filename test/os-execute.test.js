// Slice #39: os.execute parity with PUC Lua 5.4.4 (truth values and status triple).
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-exec.lua
// into test/os-execute-golden-lua54.4.txt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'os-execute-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'X') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const BODY = {
  'exec:true': `return tostring(os.execute("true"))`,
  'exec:false': `return tostring(os.execute("false"))`,
  'exec:exit-code': `local a, b, c = os.execute("exit 7") return tostring(a) .. "|" .. tostring(b) .. "|" .. tostring(c)`,
  'exec:echo': `return tostring(os.execute("echo hello"))`,
  'exec:shell-ops': `return tostring(os.execute("exit 3; echo hi"))`,
  'exec:missing-cmd': `return tostring(os.execute("command_that_does_not_exist_xyz 2>/dev/null"))`,
  'exec:nil': `return tostring(os.execute())`,
  'exec:nonstring': `return tostring(os.execute(5))`,
  'exec:no-args': `return tostring(os.execute(nil))`,
};

const norm = (s) => String(s).replace(/ \\(line \\d+\\)/g, '');

for (const c of cases) {
  test(`os-execute #${c.id} ${c.tag}`, () => {
    const vm = createVM(BODY[c.tag]);
    let ok = true;
    let err;
    try { vm.run(); } catch (e) { ok = false; err = e.message; }
    assert.equal(ok, true, `unexpected error: ${err}`);
    const r = vm.results[0];
    const got = typeof r === 'string' ? r : String(r);
    assert.equal(norm(got), norm(String(c.val).replace(/^s:/, '')));
  });
}
