// Slice #42: package.cpath + package.loadlib error triples, PUC Lua 5.4.4.
// Vectors captured in debian:bookworm + apt lua5.4 (PUC 5.4.4) from
// /tmp/gen-cpath.lua into test/package-cpath-golden-lua54.4.txt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'package-cpath-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'C') cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' });
}

const notso = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lua54-cpath-')), 'notso.txt');
fs.writeFileSync(notso, 'hello');

const BODY = {
  'cpath:type': `return type(package.cpath)`,
  'cpath:has-so': `return tostring(package.cpath:find("%?%.so", 1, false) ~= nil)`,
  'cpath:has-semicolon': `return tostring(package.cpath:find(";", 1, true) ~= nil)`,
  'loadlib:missing-file': `local a, b, c = package.loadlib("/tmp/definitely-not-here-xyz.so", "luaopen_x") return tostring(a) .. "|" .. tostring(type(b)) .. "|" .. tostring(c)`,
  'loadlib:missing-file-msg': `local a, b, c = package.loadlib("/tmp/definitely-not-here-xyz.so", "luaopen_x") return tostring(b):match("cannot open") ~= nil and "cannot-open" or "other"`,
  'loadlib:not-a-shared-object': `local a, b, c = package.loadlib(${JSON.stringify(notso)}, "luaopen_x") return tostring(a) .. "|" .. tostring(type(b)) .. "|" .. tostring(c)`,
  'loadlib:bad-args': `local ok, err = pcall(package.loadlib, nil, "x") return tostring(ok) .. "|" .. tostring(err):gsub("^.*: ", "")`,
  'loadlib:bad-args2': `local ok, err = pcall(package.loadlib, "/tmp/x.so", nil) return tostring(ok) .. "|" .. tostring(err):gsub("^.*: ", "")`,
  'cpath:set-and-restore': `local old = package.cpath package.cpath = "/tmp/?.so" local v = package.cpath package.cpath = old return v`,
};

const norm = (s) => String(s).replace(/ \\(line \\d+\\)/g, '');

// 'loadlib:bad-symbol-in-libc' (golden #7) is host-dependent (the libc path
// exists on Linux, not macOS); the ELF-symbol-absent behaviour is covered by
// test/package-loadlib-init.test.js instead.
for (const c of cases) {
  if (!BODY[c.tag]) continue;
  test(`package-cpath #${c.id} ${c.tag}`, () => {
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
