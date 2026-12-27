// Slice #18: goto/label edge parity with PUC Lua 5.4.4.
// Vectors captured in node:24-bookworm + apt lua5.4 from /tmp/gen-goto.lua
// into test/goto-golden-lua54.4.txt.
// Line format: G <id> <tag> <OK|ERR|LOADERR> <value>
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVM } from '../src/index.js';
import { LuaRuntimeError } from '../src/values.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = fs.readFileSync(path.join(here, 'goto-golden-lua54.4.txt'), 'utf8').split('\n');
const cases = [];
for (const line of lines) {
  if (!line) continue;
  const p = line.split('\t');
  if (p[0] === 'G') cases.push({ id: p[1], tag: p[2], status: p[3], val: p[4] || '' });
}

// chunk the cases use, keyed by tag (source text without the outer call)
const SOURCES = {
  'continue-loop': 'local t={} for i=1,5 do if i%2==0 then goto continue end t[#t+1]=i ::continue:: end return table.concat(t,",")',
  'continue-while': 'local i,t=0,{} while i<5 do i=i+1 if i==3 then goto continue end t[#t+1]=i ::continue:: end return table.concat(t,",")',
  'continue-repeat': 'local i,t=0,{} repeat i=i+1 if i==2 then goto continue end t[#t+1]=i ::continue:: until i>=4 return table.concat(t,",")',
  'goto-break-nested': 'local n=0 for i=1,3 do for j=1,3 do if j==2 then goto out end n=n+1 end ::out:: end return n',
  'goto-loop': 'local i=0 ::top:: i=i+1 if i<5 then goto top end return i',
  'goto-forward-block': 'local x=0 do goto skip x=99 ::skip:: x=x+1 end return x',
  'goto-function-end': 'local function f(n) if n>0 then goto done end return "neg" ::done:: return "pos" end return f(1)..","..f(-1)',
  'goto-in-function': 'local function f() local s="" for i=1,3 do if i==2 then goto cont end s=s..i ::cont:: end return s end return f()',
  'err-no-label': 'goto nowhere',
  'err-dup-label': '::a:: ::a::',
  'err-into-local': 'goto skip local x = 1 ::skip:: return 1',
  'goto-out-local': 'do local x=1 goto done end ::done:: return "ok"',
  'goto-nested-three': 'local r="" for i=1,2 do for j=1,2 do for k=1,2 do if k==2 then goto next end r=r..i..j..k ::next:: end end end return r',
  'goto-nested-out': 'local done=false do do goto finish end end ::finish:: return "ok"',
  'unused-label': '::unused:: return 1',
  'label-after-return': 'local function f() return 1 ::x:: end return f()',
  'goto-locals': 'local a=1 local s="" do local b=2 goto skip s=s.."x" ::skip:: s=s..b end return a..s',
  'goto-break-with-var': 'local s="" for i=1,3 do if i==2 then goto break end s=s..i end ::break:: return s',
  'goto-reinit': 'local n=0 ::again:: local x=5 n=n+x if n<10 then goto again end return n',
  'goto-repeat-out': 'local i=0 repeat i=i+1 if i==3 then goto quit end until false ::quit:: return i',
  'goto-loop-local': 'local t={} local i=0 while i<4 do i=i+1 local v=i*10 if i==2 then goto c end t[#t+1]=v ::c:: end return table.concat(t,",")',
  'goto-if': 'local x=1 if x==1 then goto yes end goto no ::yes:: return "yes" ::no:: return "no"',
  'goto-from-nested': 'local n=0 while true do while true do n=n+1 goto done end end ::done:: return n',
  'goto-into-loop': 'local i=0 ::start:: i=i+1 if i<3 then for j=1,1 do goto start end end return i',
};

for (const c of cases) {
  test(`goto #${c.id} ${c.tag}`, () => {
    const src = SOURCES[c.tag];
    assert.ok(src, `missing source for ${c.tag}`);
    if (c.status === 'LOADERR') {
      assert.throws(() => createVM(src), (e) => /syntax|expected|label|goto|local|jump/i.test(e.message), `expected compile error for ${c.tag}`);
      return;
    }
    const vm = createVM(src);
    try {
      vm.run();
    } catch (e) {
      if (c.status === 'ERR') {
        assert.ok(e instanceof LuaRuntimeError);
        return;
      }
      throw e;
    }
    assert.equal(c.status, 'OK');
    assert.equal(String(vm.results[0]), c.val);
  });
}
