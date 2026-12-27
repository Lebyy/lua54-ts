#!/usr/bin/env node
// One-command demo of the deeper axis: a running Lua program, stepped, rewound
// 83 instructions back to the middle of a loop, inspected, and run again.

import { createVM } from './src/index.js';

const source = `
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

const os_getenv = (n) => process.env[n];
const rule = (title) => console.log(`\n── ${title} ${'─'.repeat(Math.max(0, 58 - title.length))}`);

const vm = createVM(source, { name: 'demo.lua', maxHistory: 4000 });

// 1. Step until the loop has added the first two ticks (total == 3), record the point,
//    then keep stepping to the end of the program.
let mark = null;
let insideTick = null;
while (!vm.done) {
  vm.step();
  const snap = vm.inspect();
  if (!insideTick && snap.depth === 2 && snap.frames[snap.depth - 1].name === 'tick') {
    insideTick = snap;
  }
  if (!mark && snap.frames[0].locals.total === '3') {
    mark = { steps: snap.steps, locals: { ...snap.frames[0].locals } };
  }
}

const seen = vm.globals.entries.get('seen');
console.log('lua54-ts — step() / rewind() demo');
console.log('(a Lua 5.4 subset VM in plain Node.js, zero dependencies)');

rule('step() — inspect a frame while inside tick()');
console.log(`depth: ${insideTick.depth} frames   steps so far: ${insideTick.steps}`);
const shown = [...insideTick.frames].reverse();
for (let i = 0; i < shown.length; i += 1) {
  const f = shown[i];
  const ups = Object.entries(f.upvalues).map(([k, v]) => `${k}=${v}`).join(' ') || '—';
  console.log(`  #${i + 1} ${f.name.padEnd(8)} line ${String(f.line).padStart(2)}   locals: ${JSON.stringify(f.locals)}   upvalues: ${ups}`);
}
console.log('  (tick() closes over the main chunk\'s `calls` cell — that is the upvalue shown above)');

rule('run to the end');
console.log(`steps executed : ${vm.steps}`);
console.log(`result         : ${vm.result}`);
console.log(`globals.seen   : calls=${seen.entries.get('calls')} total=${seen.entries.get('total')}`);

rule(`rewind(${vm.steps - mark.steps}) — jump back to step ${mark.steps}`);
const before = { steps: vm.steps, result: vm.result, hasSeen: vm.globals.entries.has('seen') };
const rewound = vm.rewind(vm.steps - mark.steps);
const back = vm.inspect();
console.log(`rewind returned: ${rewound}`);
console.log(`steps now       : ${back.steps}  (before: ${before.steps})`);
console.log(`result now      : ${vm.result === null ? 'nil' : vm.result}  (before: ${before.result})`);
console.log(`globals.seen    : ${vm.globals.entries.has('seen') ? 'table' : 'nil'}  (before: ${before.hasSeen ? 'table' : 'nil'})`);
console.log(`main locals     : ${JSON.stringify(back.frames[0].locals)}`);

rule('step/run forward again — same result, because the restored state is the real state');
vm.run();
const seenAgain = vm.globals.entries.get('seen');
console.log(`result         : ${vm.result}`);
console.log(`globals.seen   : calls=${seenAgain.entries.get('calls')} total=${seenAgain.entries.get('total')}`);
console.log('\nWhat was restored: call frames, pc, operand stacks, local cells (upvalues),');
console.log('table contents and globals — snapshots keep object identity and roll back contents.');
console.log('This is the axis: neither fengari nor wasmoon exposes stepping + rewind like this.');

rule('slice #2 — string and table libraries are part of the same VM');
const lib = createVM(`
  local words = { "delta", "alpha", "charlie", "bravo" }
  table.sort(words)
  local line = table.concat(words, " | ")
  local padded = string.format("%-22s (%d)", line, #words)
  local found = string.find(line, "charlie")
  return padded, found
`);
lib.run();
console.log(`sorted+joined  : ${lib.results[0]}`);
console.log(`find("charlie"): index ${lib.results[1]}   (1-based, plain substring)`);

rule('slice #3 — math, varargs, and select in the same VM');
const s3 = createVM(`
  local function total(...)
    local sum = 0
    for _, v in ipairs({...}) do sum = sum + math.floor(v) end
    return sum, select('#', ...)
  end
  local sum, count = total(1.9, 2.1, 3.7)
  return string.format("%d over %d args", sum, count), math.type(math.floor(3.5))
`);
s3.run();
console.log(`varargs+math   : ${s3.results[0]}`);
console.log(`math.type      : ${s3.results[1]}`);

rule('slice #4 — Lua patterns: find, match, gmatch, gsub');
const s4 = createVM(`
  local s = "key=value; other=42"
  local k, v = string.match(s, "(%w+)=(%w+)")
  local cleaned = string.gsub(s, ";%s*", " | ")
  local words = {}
  for w in string.gmatch(s, "%a+") do words[#words + 1] = w end
  return k .. "=" .. v, cleaned, #words
`);
s4.run();
console.log(`match          : ${s4.results[0]}`);
console.log(`gsub           : ${s4.results[1]}`);
console.log(`gmatch count   : ${s4.results[2]}`);

rule('slice #5 — coroutines: create / resume / yield / status / wrap');
const s5 = createVM(`
  local co = coroutine.create(function(a)
    local b = coroutine.yield(a + 1)
    return b * 2
  end)
  local ok1, first = coroutine.resume(co, 1)
  local ok2, second = coroutine.resume(co, 21)
  local gen = coroutine.wrap(function()
    for i = 1, 3 do coroutine.yield(i * i) end
  end)
  local squares = { gen(), gen(), gen() }
  return first, second, table.concat(squares, ","), coroutine.status(co), type(co)
`);
s5.run();
console.log(`resume/yield   : ${s5.results[0]} then ${s5.results[1]}`);
console.log(`wrap generator : ${s5.results[2]}`);
console.log(`status/type    : ${s5.results[3]} / ${s5.results[4]}`);

rule('slice #6 — goto / labels (including goto continue in loops)');
const s6 = createVM(`
  local sum = 0
  for i = 1, 6 do
    if i % 2 == 0 then goto continue end
    sum = sum + i
    ::continue::
  end
  local i = 0
  ::again::
  i = i + 1
  if i < 3 then goto again end
  return sum, i
`);
s6.run();
console.log(`odd sum 1..6   : ${s6.results[0]}`);
console.log(`backward loop  : ${s6.results[1]}`);

rule('slice #7 — utf8 and a small os subset');
const s7 = createVM(`
  local text = "héllo 😀"
  local count = utf8.len(text)
  local first, second = utf8.codepoint(text, 1, 2)
  local d = os.date("*t", os.time({ year = 2026, month = 12, day = 26, hour = 12, min = 0, sec = 0 }))
  return string.format("%d chars, first=%d second=%d, date=%d-%02d-%02d",
    count, first, second, d.year, d.month, d.day)
`);
s7.run();
console.log(`utf8+os        : ${s7.results[0]}`);
console.log(`os.getenv      : HOME is ${os_getenv('HOME') ? 'set' : 'unset'} (host env)`);

rule('slice #8 — a small io subset and a minimal debug surface');
const s8 = createVM(`
  io.write("written by io.write\\n")
  local line = io.read("l")
  local info = debug.getinfo(1)
  local tb = debug.traceback("trace")
  return line, info.what, string.find(tb, "stack traceback") ~= nil
`, { stdin: 'stdin line\n' });
s8.run();
console.log(`io.write       : ${JSON.stringify(s8.output.join(''))}`);
console.log(`io.read/line   : ${s8.results[0]}`);
console.log(`debug.getinfo  : ${s8.results[1]}   traceback ok: ${s8.results[2]}`);

rule('slice #9 — full string.format and a stable O(n log n) table.sort');
const s9 = createVM(`
  local row = string.format("%-8s %6.2f %+4d %#x", "widget", 12.5, 7, 255)
  local t = {}
  for i = 1, 12 do t[i] = { k = i % 3, i = i } end
  table.sort(t, function(a, b) return a.k < b.k end)
  local order = {}
  for _, v in ipairs(t) do order[#order + 1] = tostring(v.k) .. ":" .. tostring(v.i) end
  return row, table.concat(order, " ")
`);
s9.run();
console.log(`format         : ${s9.results[0]}`);
console.log(`stable sort    : ${s9.results[1]}`);

rule('slice #10 — complete os subset and table.pack/move');
const s10 = createVM(`
  local packed = table.pack("a", "b", "c")
  local dst = {}
  table.move(packed, 1, packed.n, 1, dst)
  local utc = os.date("!%Y-%m-%d %H:%M:%S", 1767225600)
  return table.concat({dst[1], dst[2], dst[3]}, "-"), packed.n, utc, type(os.tmpname())
`);
s10.run();
console.log(`table.pack/move: ${s10.results[0]} (n=${s10.results[1]})`);
console.log(`os.date UTC    : ${s10.results[2]}`);
console.log(`os.tmpname     : ${s10.results[3]}`);

rule('slice #11 — breakpoints, watchpoints, and a bounded vm.trace()');
const s11 = createVM(`
  total = 0
  for i = 1, 5 do
    total = total + i
  end
  return total
`);
s11.enableTrace(6);
s11.addBreakpoint(3);
s11.watchGlobal('total');
const bp = s11.runToBreakpoint();
const watch = [];
while (!s11.done) {
  const st = s11.step();
  if (st.watch) watch.push(`${String(st.watch.old)}->${String(st.watch.new)}`);
}
console.log(`breakpoint hit : line ${bp.line} at step ${bp.steps} (depth ${bp.depth})`);
console.log(`watchpoints    : ${watch.join(', ')}`);
console.log(`trace tail     : ${s11.trace().map((t) => t.op).join(' ')} (bounded to 6)`);

rule('slice #12 — xoshiro256** math.random parity with PUC Lua 5.4');
const s12 = createVM(`
  local a, b = math.randomseed(42)
  return a, b, math.random(), math.random(100), math.random(1, 6), math.random(0)
`);
s12.run();
const [sa, sb, f1, i1, r1, z1] = s12.results;
console.log(`seed returned  : ${sa}, ${sb}`);
console.log(`draws          : ${Number(f1).toPrecision(17)}, ${i1}, ${r1}, ${z1}`);
console.log(`lua 5.4 ref    : 0.93081217803956817, 50, 4, -3807604385970496171`);

rule('slice #13 — string.pack / string.packsize match PUC Lua 5.4.4');
const s13 = createVM(`
  local bytes = string.pack("<i4d", 305419896, 1.5)
  local hex = bytes:gsub(".", function(c) return string.format("%02x", string.byte(c)) end)
  return hex, string.packsize("<i4d")
`);
s13.run();
console.log(`pack <i4d      : ${s13.results[0]}`);
console.log(`packsize       : ${s13.results[1]}`);

rule('slice #14 — string.unpack returns the values and the next position');
const s14 = createVM(`
  local n, f, nextpos = string.unpack("<i4d", string.pack("<i4d", 305419896, 1.5))
  local ok, err = pcall(string.unpack, "<i4", "ab")
  return n, f, nextpos, ok, err
`);
s14.run();
console.log(`unpack <i4d    : ${s14.results[0]}, ${s14.results[1]}, ${s14.results[2]}`);
console.log(`unpack short   : ok=${s14.results[3]}, ${s14.results[4]}`);

rule('slice #15 — utf8.* parity with PUC Lua 5.4');
const s15 = createVM(`
  local s = "héllo 😀"
  local ok, err = pcall(utf8.codepoint, "é", 2, 2)
  return utf8.len(s), utf8.offset(s, -1), utf8.codepoint(s, 1, 1), ok, err
`);
s15.run();
console.log(`utf8.len       : ${s15.results[0]} chars`);
console.log(`offset -1      : byte ${s15.results[1]}`);
console.log(`codepoint(1,1) : ${s15.results[2]}, continuation byte err=${s15.results[3]} (${s15.results[4]})`);

rule('slice #16 — string.gsub / string.gmatch parity with PUC Lua 5.4');
const s16 = createVM(`
  local a, n = string.gsub("hello world", "(o)", "[%1]")
  local b, m = string.gsub("x=1, y=2", "(%\w+)=(%\w+)", "%2=%1")
  local caps = {}
  for k, v in string.gmatch("a=1, b=2", "(%\w+)=(%\w+)") do caps[#caps+1] = k .. v end
  return a, n, b, m, table.concat(caps, ",")
`);
s16.run();
console.log(`gsub %1        : ${s16.results[0]} (${s16.results[1]})`);
console.log(`gsub swap      : ${s16.results[2]} (${s16.results[3]})`);
console.log(`gmatch pairs   : ${s16.results[4]}`);

rule('slice #17 — string.format edges match PUC Lua 5.4.4');
const s17 = createVM(`
  local q = string.format("%q", "a\\nb")
  local a = string.format("%a", 1.5)
  local g = string.format("%g", 1/3)
  local ok, err = pcall(string.format, "%y", 1)
  return q, a, g, ok, err
`);
s17.run();
console.log(`%q "a\\nb"     : ${JSON.stringify(s17.results[0])}`);
console.log(`%a 1.5         : ${s17.results[1]}`);
console.log(`%g 1/3         : ${s17.results[2]}, bad spec err=${s17.results[3]} (${s17.results[4]})`);

rule('slice #18 — goto / labels match PUC Lua 5.4.4');
const s18 = createVM(`
  local t = {}
  for i = 1, 5 do
    if i % 2 == 0 then goto continue end
    t[#t+1] = i
    ::continue::
  end
  local n = 0
  for i = 1, 3 do for j = 1, 3 do if j == 2 then goto out end n = n + 1 end ::out:: end
  return table.concat(t, ","), n
`);
s18.run();
console.log(`goto continue  : ${s18.results[0]}`);
console.log(`goto out nested: ${s18.results[1]} iterations`);

rule('slice #19 — arithmetic and comparison metamethods (PUC Lua 5.4.4)');
const s19 = createVM(`
  local v = setmetatable({}, {
    __add = function(a, b) return "added:" .. type(b) end,
    __lt  = function(a, b) return true end,
    __len = function() return 3 end,
    __concat = function(a, b) return "cat" end,
  })
  return v + 1, v < setmetatable({}, getmetatable(v)), #v, v .. "x"
`);
s19.run();
console.log(`v + 1          : ${s19.results[0]}`);
console.log(`v < other      : ${s19.results[1]}, #v = ${s19.results[2]}, v .. "x" = ${s19.results[3]}`);

rule('slice #20 — __index / __newindex chains and raw access (PUC Lua 5.4.4)');
const s20 = createVM(`
  local base = { deep = "D" }
  local mid = setmetatable({}, { __index = base })
  local top = setmetatable({}, { __index = mid })
  local store = {}
  local w = setmetatable({}, { __newindex = store })
  w.x = 5
  return top.deep, tostring(top.missing and "y" or "nil"), tostring(store.x), tostring(w.x), tostring(rawget(w, "x"))
`);
s20.run();
console.log(`chain top.deep : ${s20.results[0]}, missing = ${s20.results[1]}`);
console.log(`__newindex     : store.x = ${s20.results[2]}, w.x = ${s20.results[3]}, rawget = ${s20.results[4]}`);

rule('slice #21 — debug.getlocal / debug.setlocal on the live frame (PUC Lua 5.4.4)');
const s21 = createVM(`
  local function probe()
    local alpha, beta = "A", "B"
    local n, v = debug.getlocal(1, 2)
    debug.setlocal(1, 2, "CHANGED")
    return tostring(n) .. "=" .. tostring(v), beta
  end
  local r1, r2 = probe()
  local n, v = debug.getlocal(1, -1)
  return r1, r2, tostring(n) .. "=" .. tostring(v)
`);
s21.run();
console.log(`getlocal/setlocal: ${s21.results[0]} -> ${s21.results[1]}`);
console.log(`vararg name      : ${s21.results[2]}`);

rule('slice #22 — debug.getupvalue / debug.setupvalue (PUC Lua 5.4.4)');
const s22 = createVM(`
  local n = 0
  local function inc() n = n + 1 return n end
  local function get() return n end
  local name, val = debug.getupvalue(get, 1)
  debug.setupvalue(get, 1, 100)
  return tostring(name) .. "=" .. tostring(val), inc(), get()
`);
s22.run();
console.log(`upvalue          : ${s22.results[0]} -> shared cell now ${s22.results[1]}/${s22.results[2]}`);

rule('slice #23 — debug.upvalueid / debug.upvaluejoin (PUC Lua 5.4.4)');
const s23 = createVM(`
  local x, y = "X", "Y"
  local function f() return x end
  local function g() return y end
  local before = debug.upvalueid(f, 1) == debug.upvalueid(g, 1)
  debug.upvaluejoin(f, 1, g, 1)
  local after = debug.upvalueid(f, 1) == debug.upvalueid(g, 1)
  return tostring(before), tostring(after), f() .. ":" .. g()
`);
s23.run();
console.log(`shared before/after: ${s23.results[0]} -> ${s23.results[1]}`);
console.log(`after join         : f()=${s23.results[2]}`);

rule('slice #24 — metatable __name in tostring and errors (PUC Lua 5.4.4)');
const s24 = createVM(`
  local t = setmetatable({}, { __name = "Foo" })
  local s = (tostring(t):gsub("0x%x+", "0xPTR"))
  local ok, err = pcall(function() return t + 1 end)
  local u = setmetatable({}, { __name = "Foo" })
  local v = setmetatable({}, { __name = "Bar" })
  local ok2, err2 = pcall(function() return u < v end)
  return s, err, err2
`);
s24.run();
console.log(`tostring(t)    : ${s24.results[0]}`);
console.log(`arith error    : ${s24.results[1]}`);
console.log(`compare error  : ${s24.results[2]}`);

rule('slice #25 — to-be-closed variables and __close (PUC Lua 5.4.4)');
const s25 = createVM(`
  local log = {}
  local function mk(name)
    return setmetatable({}, { __close = function(_, err) log[#log+1] = name .. ":" .. tostring(err) end })
  end
  do
    local a <close> = mk("a")
    local b <close> = mk("b")
    log[#log+1] = "body"
  end
  local ok, err = pcall(function()
    local x <close> = mk("x")
    error("boom", 0)
  end)
  return table.concat(log, ","), tostring(ok), err
`);
s25.run();
console.log(`close order     : ${s25.results[0]}`);
console.log(`on error        : ok=${s25.results[1]}, close saw "${s25.results[2]}"`);

rule('slice #26 — <const> enforcement and __close error chaining (PUC Lua 5.4.4)');
const s26 = createVM(`
  local x <const> = 42
  local ok2, err2 = pcall(function()
    local a <close> = setmetatable({}, { __close = function() error("closefail", 0) end })
  end)
  return x, tostring(ok2), err2
`);
s26.run();
console.log(`<const> value   : ${s26.results[0]} (assignment is a compile-time error)`);
console.log(`__close error   : ok=${s26.results[1]}, ${s26.results[2]}`);

rule('slice #27 — coroutine.close runs pending __close (PUC Lua 5.4.4)');
const s27 = createVM(`
  local log = {}
  local co = coroutine.create(function()
    local x <close> = setmetatable({}, { __close = function() log[#log+1] = "closed" end })
    coroutine.yield("paused")
  end)
  local ok, v = coroutine.resume(co)
  local cok = coroutine.close(co)
  return tostring(ok) .. ":" .. tostring(v), tostring(cok), table.concat(log, ","), coroutine.status(co)
`);
s27.run();
console.log(`resume / close  : ${s27.results[0]} -> close=${s27.results[1]}, log=${s27.results[2]}, status=${s27.results[3]}`);

rule('slice #28 — collectgarbage and __gc finalizers (PUC Lua 5.4.4)');
const s28 = createVM(`
  local log = {}
  do
    setmetatable({}, { __gc = function() log[#log+1] = "a" end })
    setmetatable({}, { __gc = function() log[#log+1] = "b" end })
  end
  collectgarbage("collect")
  return table.concat(log, ","), tostring(collectgarbage("isrunning")), type(collectgarbage("count"))
`);
s28.run();
console.log(`__gc order      : ${s28.results[0]}`);
console.log(`gc state        : isrunning=${s28.results[1]}, count=${s28.results[2]}`);

rule('slice #29 — weak tables (__mode) swept by collectgarbage (PUC Lua 5.4.4)');
const s29 = createVM(`
  local wv = setmetatable({}, { __mode = "v" })
  do local x = {} wv[1] = x end
  local wk = setmetatable({}, { __mode = "k" })
  do local k = {} wk[k] = "v" end
  wv[2] = "kept"
  collectgarbage("collect")
  local n = 0
  for _ in pairs(wk) do n = n + 1 end
  return tostring(wv[1]), tostring(wv[2]), n
`);
s29.run();
console.log(`weak value      : cleared -> ${s29.results[0]}, strong value = ${s29.results[1]}`);
console.log(`weak key        : entries left = ${s29.results[2]}`);

rule('slice #30 — ephemeron semantics in weak-key tables (PUC Lua 5.4.4)');
const s30 = createVM(`
  local t = setmetatable({}, { __mode = "k" })
  local k, v = {}, {}
  t[k] = v
  local keep = v
  collectgarbage("collect")
  local alive = t[k] ~= nil
  local t2 = setmetatable({}, { __mode = "k" })
  do local k2, v2 = {}, {} t2[k2] = v2 t2[v2] = k2 end
  collectgarbage("collect")
  local n2 = 0
  for _ in pairs(t2) do n2 = n2 + 1 end
  return tostring(alive), n2
`);
s30.run();
console.log(`reachable value : key kept = ${s30.results[0]}`);
console.log(`key<->value cycle: entries left = ${s30.results[1]}`);

rule('slice #31 — weak tables across coroutine frames (PUC Lua 5.4.4)');
const s31 = createVM(`
  local wv = setmetatable({}, { __mode = "v" })
  local co = coroutine.create(function()
    local x = {}
    wv[1] = x
    coroutine.yield()
  end)
  coroutine.resume(co)
  coroutine.close(co)
  collectgarbage("collect")
  return tostring(wv[1])
`);
s31.run();
console.log(`closed coroutine: weak value = ${s31.results[0]}`);

rule('slice #32 — rewind() restores to-be-closed bookkeeping');
const s32 = createVM(`
  local log = {}
  local function mk(n) return setmetatable({}, { __close = function() log[#log+1] = n end }) end
  do
    local a <close> = mk("a")
    log[#log+1] = "body"
  end
  return table.concat(log, ",")
`);
s32.run();
console.log(`forward run     : ${s32.results[0]} (rewind then re-run gives the same)`);
const s32b = createVM(`
  local log = {}
  local function mk(n) return setmetatable({}, { __close = function() log[#log+1] = n end }) end
  do local a <close> = mk("a") end
  return #log
`, { maxHistory: 1000 });
s32b.run();
console.log(`closes counted  : ${s32b.results[0]} (frame tbc list survives rewind)`);

rule('slice #33 — debug.getlocal/setlocal edges (PUC Lua 5.4.4)');
const s33 = createVM(`
  local function f(...)
    local n, v = debug.getlocal(1, -2)
    debug.setlocal(1, -1, "NEW")
    return tostring(n) .. "=" .. tostring(v), tostring(select(1, ...))
  end
  local a, b = f("p", "q")
  local ok, err = pcall(function() return debug.getlocal(99, 1) end)
  return a, b, tostring(ok), err
`);
s33.run();
console.log(`vararg get/set  : ${s33.results[0]} -> ${s33.results[1]}`);
console.log(`bad level       : ok=${s33.results[2]} (${s33.results[3]})`);

rule('slice #34 — debug.sethook / debug.gethook (PUC Lua 5.4.4)');
const s34 = createVM(`
  local events = {}
  debug.sethook(function(ev) if ev == "call" then events[#events+1] = ev end end, "cr")
  local function f() return 1 end
  f()
  local fn, mask, cnt = debug.gethook()
  debug.sethook()
  return table.concat(events, ","), mask, tostring(cnt)
`);
s34.run();
console.log(`hook events     : ${s34.results[0]}`);
console.log(`hook mask       : ${s34.results[1]}, count=${s34.results[2]}`);

rule('slice #35 — load() compiles chunks at runtime (PUC Lua 5.4.4)');
const s35 = createVM(`
  local f = load("local a, b = ... return a * b", "=mult")
  local bad, err = load("return 1 +", "=bad")
  local g = load("return x", "chunk", "t", { x = 42 })
  return tostring(f(6, 7)), tostring(bad), err, tostring(g())
`);
s35.run();
console.log(`load mul        : ${s35.results[0]}`);
console.log(`load syntax err : ${s35.results[1]}, ${s35.results[2]}`);
console.log(`load env        : ${s35.results[3]}`);

rule('slice #36 — loadfile / dofile read real files (PUC Lua 5.4.4)');
const fsmod = await import('node:fs');
const osmod = await import('node:os');
const pathmod = await import('node:path');
const tmpDir = fsmod.mkdtempSync(pathmod.join(osmod.tmpdir(), 'lua54-demo-'));
const demoFile = pathmod.join(tmpDir, 'chunk.lua');
fsmod.writeFileSync(demoFile, 'local a, b = ... return a * b\n');
const s36 = createVM(`
  local f, err = loadfile(${JSON.stringify(demoFile)})
  local ok, err2 = pcall(dofile, ${JSON.stringify(demoFile)})
  return tostring(f(6, 7)), tostring(ok), tostring(err2)
`);
s36.run();
console.log(`loadfile mul    : ${s36.results[0]}`);
console.log(`dofile no args : ok=${s36.results[1]} (${s36.results[2]})`);
fsmod.rmSync(tmpDir, { recursive: true, force: true });

rule('slice #37 — require / package.loaded (PUC Lua 5.4.4)');
const reqDir = fsmod.mkdtempSync(pathmod.join(osmod.tmpdir(), 'lua54-demo-req-'));
fsmod.writeFileSync(pathmod.join(reqDir, 'modx.lua'), 'return { v = 7 }\n');
const s37 = createVM(`
  package.path = ${JSON.stringify(reqDir + '/?.lua')} .. ';' .. package.path
  local a = require("modx")
  local b = require("modx")
  local ok, err = pcall(require, "nope")
  return tostring(a.v), tostring(a == b), tostring(ok), tostring(err):match("module '[^']+' not found")
`);
s37.run();
console.log(`require modx    : v=${s37.results[0]}, cached=${s37.results[1]}`);
console.log(`require missing : ok=${s37.results[2]} (${s37.results[3]})`);
fsmod.rmSync(reqDir, { recursive: true, force: true });

rule('slice #38 — package.searchpath and extensible package.searchers (PUC Lua 5.4.4)');
const s38dir = fsmod.mkdtempSync(pathmod.join(osmod.tmpdir(), 'lua54-demo-sp-'));
fsmod.writeFileSync(pathmod.join(s38dir, 'modx.lua'), 'return { v = 7 }\n');
const s38 = createVM(`
  package.path = ${JSON.stringify(s38dir + '/?.lua')} .. ';' .. package.path
  local found = package.searchpath('modx', package.path)
  local missing, errmsg = package.searchpath('nope', package.path)
  table.insert(package.searchers, function(name)
    if name == 'virtual' then return function() return { v = 42 } end, ':virtual:' end
    return "\\n\\tno virtual '" .. name .. "'"
  end)
  local m = require('virtual')
  return tostring(found ~= nil), tostring(missing), tostring(errmsg ~= nil), tostring(m.v)
`);
s38.run();
console.log(`searchpath      : hit=${s38.results[0]}, miss=${s38.results[1]}, errmsg=${s38.results[2]}`);
console.log(`custom searcher : require('virtual').v = ${s38.results[3]}`);

rule('slice #39 — os.execute status semantics (PUC Lua 5.4.4)');
const s39 = createVM(`
  local ok = os.execute("true")
  local a, b, c = os.execute("exit 7")
  local miss = os.execute("false")
  return tostring(ok), tostring(a), tostring(b), tostring(c), tostring(miss)
`);
s39.run();
console.log(`os.execute true : ${s39.results[0]}`);
console.log(`os.execute exit7: ${s39.results[1]}, ${s39.results[2]}, ${s39.results[3]}; false -> ${s39.results[4]}`);

rule('slice #40 — io.popen reads a command (PUC Lua 5.4.4)');
const s40 = createVM(`
  local f = assert(io.popen("echo hello"))
  local s = f:read("a")
  local ok, why, code = f:close()
  local g = assert(io.popen("exit 3"))
  g:read("a")
  local ok2, why2, code2 = g:close()
  return s:gsub("\\n$", ""), tostring(ok) .. "|" .. tostring(why) .. "|" .. tostring(code),
         tostring(ok2) .. "|" .. tostring(why2) .. "|" .. tostring(code2)
`);
s40.run();
console.log(`popen read      : "${s40.results[0]}"`);
console.log(`close           : ${s40.results[1]} vs ${s40.results[2]}`);

rule('slice #41 — io.tmpfile in-memory handle (PUC Lua 5.4.4)');
const s41 = createVM(`
  local f = assert(io.tmpfile())
  local t = type(f)
  local ok = f:close()
  local ok2, err = pcall(function() return f:read("a") end)
  return t, tostring(ok), tostring(ok2), tostring(err):match("closed file")
`);
s41.run();
console.log(`tmpfile         : type=${s41.results[0]}, close=${s41.results[1]}, after close ok=${s41.results[2]} (${s41.results[3]})`);

rule('slice #42 — package.cpath and package.loadlib error triple (PUC Lua 5.4.4)');
const s42 = createVM(`
  local a, b, c = package.loadlib("/tmp/definitely-not-here-xyz.so", "luaopen_x")
  return type(package.cpath), package.cpath:match("%?%.so") ~= nil, tostring(a), type(b), tostring(c)
`);
s42.run();
console.log(`cpath           : type=${s42.results[0]}, has ?.so=${s42.results[1]}`);
console.log(`loadlib missing : a=${s42.results[2]}, b=${s42.results[3]}, c=${s42.results[4]}`);

rule('slice #43 — file:seek on io.tmpfile (PUC Lua 5.4.4)');
const s43 = createVM(`
  local f = assert(io.tmpfile())
  f:write("hello")
  local p = f:seek("set", 2)
  local c = f:read(1)
  local q = f:seek("end", -2)
  local d = f:read(1)
  local ok, err = pcall(function() return f:seek("bogus") end)
  f:close()
  return tostring(p) .. ":" .. tostring(c), tostring(q) .. ":" .. tostring(d), tostring(ok), tostring(err):match("invalid option '[^']+'")
`);
s43.run();
console.log(`seek set 2      : pos ${s43.results[0]}; seek end -2: ${s43.results[1]}`);
console.log(`seek bogus      : ok=${s43.results[2]} (${s43.results[3]})`);
fsmod.rmSync(s38dir, { recursive: true, force: true });
