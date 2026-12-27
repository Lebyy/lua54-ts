// Slice #43 part 2: package.loadlib "init" branch (file opens, symbol absent).
// Goldens captured in debian:bookworm + apt lua5.4 with gcc from
// /tmp/gen-init.lua into test/loadlib-init-golden-lua54.4.txt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'loadlib-init-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'K') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

// a minimal ELF magic header is enough for this VM's ELF detection
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lua54-loadlib-'));
const elfPath = path.join(dir, 'libnosym.so');
fs.writeFileSync(elfPath, Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(60)]));

const BODY = {
  'init:missing-symbol': `local a, b, c = package.loadlib(${JSON.stringify(elfPath)}, "luaopen_missing") return tostring(a) .. "|" .. tostring(type(b)) .. "|" .. tostring(c)`,
  'init:msg-mentions-undefined': `local a, b, c = package.loadlib(${JSON.stringify(elfPath)}, "luaopen_missing") return tostring(b):match("undefined symbol") ~= nil and "undefined" or tostring(b):sub(1, 60)`,
};

const norm = (s) => String(s).replace(/ \\(line \\d+\\)/g, '');

for (const c of cases) {
  if (!BODY[c.tag]) continue; // init:existing-symbol needs a real C loader (gap)
  test(`loadlib-init #${c.id} ${c.tag}`, () => {
    const vm = createVM(BODY[c.tag]);
    vm.run();
    const r = vm.results[0];
    const got = typeof r === 'string' ? r : String(r);
    assert.equal(norm(got), norm(String(c.val).replace(/^s:/, '')));
  });
}

test.after(() => { fs.rmSync(dir, { recursive: true, force: true }); });
