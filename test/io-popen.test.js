// Slice #40: io.popen parity with PUC Lua 5.4.4.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-popen.lua
// into test/io-popen-golden-lua54.4.txt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'io-popen-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (let i = 0; i < lines.length; i++) {
  const line = lines[i];
  const p = line.split('\t');
  if (p[0] === 'P') { cases.push({ id: p[1], tag: p[2], ok: p[3], val: p[4] || '' }); continue; }
  // A blank line after a record is a trailing newline in its value; a single
  // trailing empty string at EOF (from the final split) is not part of it.
  if (cases.length && !(i === lines.length - 1 && line === '')) cases[cases.length - 1].val += '\n' + line;
}

const outFile = '/tmp/lua54-popen-out.txt';
const BODY = {
  'pop:read-all': `local f = assert(io.popen("echo hello")) local s = f:read("a") f:close() return s`,
  'pop:read-line': `local f = assert(io.popen("printf 'a\\\\nb\\\\n'")) local l1 = f:read("l") local l2 = f:read("l") local l3 = f:read("l") f:close() return tostring(l1) .. "|" .. tostring(l2) .. "|" .. tostring(l3)`,
  'pop:close-true': `local f = assert(io.popen("true")) f:read("a") local ok, why, code = f:close() return tostring(ok) .. "|" .. tostring(why) .. "|" .. tostring(code)`,
  'pop:close-false': `local f = assert(io.popen("exit 3")) f:read("a") local ok, why, code = f:close() return tostring(ok) .. "|" .. tostring(why) .. "|" .. tostring(code)`,
  'pop:write': `local f = assert(io.popen("cat > ${outFile}", "w")) f:write("data123") f:close() local r = assert(io.open("${outFile}")) local s = r:read("a") r:close() return s`,
  'pop:type': `local f = assert(io.popen("true")) local t = type(f) f:close() return t`,
  'pop:lines': `local f = assert(io.popen("printf 'x\\\\ny\\\\n'")) local t = {} for line in f:lines() do t[#t+1] = line end f:close() return table.concat(t, ",")`,
  'pop:missing': `local f = assert(io.popen("command_that_does_not_exist_xyz 2>/dev/null")) local s = f:read("a") local ok, why, code = f:close() return tostring(s) .. "|" .. tostring(ok) .. "|" .. tostring(why) .. "|" .. tostring(code)`,
  'pop:bad-mode': `local ok, err = pcall(io.popen, "true", "x") return tostring(ok) .. "|" .. tostring(err):gsub("^.*: ", "")`,
  'pop:bad-arg': `local ok, err = pcall(io.popen, nil) return tostring(ok) .. "|" .. tostring(err):gsub("^.*: ", "")`,
};

const norm = (s) => String(s).replace(/ \\(line \\d+\\)/g, '');

for (const c of cases) {
  test(`io-popen #${c.id} ${c.tag}`, () => {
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
