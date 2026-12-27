<div align="center">

<img src="assets/banner.svg" alt="lua54-ts: a Lua 5.4 subset VM in plain JavaScript with step() and rewind() — a time-travel debugger demo" width="100%" />

### 🌀 A Lua VM you can step through — and rewind

A small **Lua 5.4 subset** in plain Node.js: lexer → parser → bytecode → stack VM, with `step()`, `inspect()`, and a **snapshot `rewind(n)`** that rolls local cells, upvalues, tables and globals back to an earlier instruction — object identity preserved. Zero runtime dependencies.

[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Runtime dependencies](https://img.shields.io/badge/runtime_dependencies-0-3B82F6?style=for-the-badge)](#-how-it-works)
[![Tests](https://img.shields.io/badge/tests-2710_passing-22D3A6?style=for-the-badge)](#-tests)
[![License](https://img.shields.io/badge/license-MIT-22C55E?style=for-the-badge)](LICENSE)
[![Status](https://img.shields.io/badge/status-slice_43-FBBF24?style=for-the-badge)](#-scope-and-limits)

[**Demo**](#-the-one-command-demo) · [**API**](#-api) · [**How it works**](#-how-it-works) · [**Limits**](#-scope-and-limits)

</div>

---

## ✨ Why this exists

For embedding Lua in JS, the prior art is big and mature: **fengari** (~13.9M npm downloads/month, 2,039★, Lua 5.3 in JS) and **wasmoon** (~1.1M dl/mo, 728★, Lua 5.4 via WASM; numbers pulled 2026-12-26 from the npm downloads API and GitHub). Neither ships **stepping + rewind**: wasmoon's VM state lives behind the WASM boundary, and fengari exposes no stepping API.

So completeness is **not** the claim. The claim is **debuggability**: because every frame, cell and table is an ordinary JS object, the VM can snapshot its own state and put it back — and a stranger can watch that happen in one command.

> Honest label: this is a **Lua 5.4 subset** (see [Limits](#-scope-and-limits)), not a drop-in replacement for fengari or wasmoon. `-ts` is the project name; the implementation is plain Node ESM with no build step.

## 🎬 The one-command demo

```sh
node demo.mjs
```

```text
lua54-ts — step() / rewind() demo
── step() — inspect a frame while inside tick() ──────────────
depth: 2 frames   steps so far: 30
  #1 tick     line  4   locals: {}   upvalues: calls=0
  #2 demo.lua line  9   locals: {"calls":"0","tick":"function","total":"0","i":"1"}
── run to the end ────────────────────────────────────────────
steps executed : 158
result         : 10
globals.seen   : calls=4 total=10
── rewind(82) — jump back to step 76 ─────────────────────────
rewind returned: true
steps now       : 76  (before: 158)
result now      : nil  (before: 10)
globals.seen    : nil  (before: table)
main locals     : {"calls":"2","tick":"function","total":"3","i":"2"}
── step/run forward again ────────────────────────────────────
result         : 10
globals.seen   : calls=4 total=10
```

`rewind` rolled back the loop counter, the `total`, the upvalue cell shared with `tick`, and removed the global table `seen` that did not exist yet at the marked step. Running forward again produces the same result because the restored state **is** the real state.

The demo ends with the slice #2 libraries running in the same VM:

```text
── slice #2 — string and table libraries are part of the same VM ──
sorted+joined  : alpha | bravo | charlie | delta (4)
find("charlie"): index 17   (1-based, plain substring)

── slice #3 — math, varargs, and select in the same VM ───────
varargs+math   : 6 over 3 args
math.type      : integer

── slice #4 — Lua patterns: find, match, gmatch, gsub ────────
match          : key=value
gsub           : key=value | other=42
gmatch count   : 3

── slice #5 — coroutines: create / resume / yield / status / wrap
resume/yield   : 2 then 42
wrap generator : 1,4,9
status/type    : dead / thread

── slice #6 — goto / labels (including goto continue in loops)
odd sum 1..6   : 9
backward loop  : 3

── slice #7 — utf8 and a small os subset ─────────────────────
utf8+os        : 7 chars, first=104 second=233, date=2026-12-26
os.getenv      : HOME is set (host env)

── slice #8 — a small io subset and a minimal debug surface ──
io.write       : "written by io.write\n"
io.read/line   : stdin line
debug.getinfo  : main   traceback ok: true

── slice #9 — full string.format and a stable O(n log n) table.sort
format         : widget    12.50   +7 0xff
stable sort    : 0:3 0:6 0:9 0:12 1:1 1:4 1:7 1:10 2:2 2:5 2:8 2:11

── slice #10 — complete os subset and table.pack/move
table.pack/move: a-b-c (n=3)
os.date UTC    : 2026-01-01 00:00:00
os.tmpname     : string

── slice #12 — breakpoints, watchpoints, and a bounded vm.trace()

── slice #13 — string.pack / string.packsize match PUC Lua 5.4.4
pack <i4d      : 78563412000000000000f83f
packsize       : 12

── slice #14 — string.unpack returns the values and the next position
unpack <i4d    : 305419896, 1.5, 13
unpack pos=2   : error: data string too short

breakpoint hit : line 3 at step 5 (depth 1)
watchpoints    : 0->1, 1->3, 3->6, 6->10, 10->15
trace tail     : GETLOCAL GETLOCAL LT JMPTRUE GETGLOBAL RET (bounded to 6)
``` Running forward again produces the same result because the restored state **is** the real state.

## 🚀 Run it

Requires **Node.js 20+**. No install step — zero dependencies.

```sh
npm test             # 2710 tests (node --test)
npm run demo         # the rewind demo above
node bin/lua54-ts.js script.lua [--trace]   # run a file (optionally opcode-trace it)
```

## 🧰 API

```js
import { createVM } from 'lua54-ts';           // or from './src/index.js'

const vm = createVM(`
  local n = 0
  local function inc() n = n + 1; return n end
  local t = 0
  for i = 1, 3 do t = t + inc() end
  return t
`);

vm.step();               // execute ONE instruction → { op, line, pc, depth, steps, done }
vm.run({ maxSteps: 1e6 }); // run to completion (throws if the budget is exceeded)
vm.result;               // 6n  (Lua integers are bigint)
vm.results;              // [6n] — multiple returns are kept here
vm.output;               // lines produced by print()

vm.inspect();            // { done, steps, depth, results, frames: [{ name, line, pc, locals, upvalues }] }
vm.rewind(12);           // roll back 12 instructions (true/false); throws if history is disabled
vm.history.length;       // snapshots currently kept (bounded by maxHistory, default 2000)

// debugging depth (slice #12) — all deterministic and rewind-safe
vm.addBreakpoint(3);      // step() sets hitBreakpoint when the line runs
vm.removeBreakpoint(3);   // or vm.clearBreakpoints()
vm.runToBreakpoint();     // step until a breakpoint or the end → { hit, line, steps, ... }
vm.watchGlobal('total');  // step() sets watch: { name, old, new } when that global changes
vm.unwatchGlobal('total');
vm.enableTrace(200);      // bounded ring buffer, opt-in (0 = off)
vm.trace();               // copy of the recent step records
vm.disableTrace();        // stops and clears
```

`createVM(source, { name, maxHistory })` — `maxHistory: 0` disables recording (fastest); snapshots are one per executed instruction.

## 🧱 How it works

<img src="assets/flow.svg" alt="Pipeline: Lua source → lexer → parser → bytecode compiler → VM frames (operand stack + local cells). Each step records a snapshot; rewind restores frames, cells, table contents and globals while keeping object identity." width="100%" />

- **`src/lexer.js`** — tokens, line numbers, escapes, long strings/comments, 64-bit integer and float literals (decimal + hex).
- **`src/parser.js`** — recursive-descent statements + Pratt expressions with Lua precedence and right-associative `..` / `^`.
- **`src/compiler.js`** — emits stack bytecode (~40 opcodes). Locals live in **cells** so closures capture them by reference; blocks free names at scope exit; numeric `for` creates a fresh loop-variable cell per iteration (Lua 5.4).
- **`src/vm.js`** — frames, operand stacks, call/return with multiple results, `pcall`/error unwinding, metatables, builtins, **snapshot/restore**, and the debugging layer (breakpoints, watchpoints, bounded trace).
- **`src/stdlib.js`** — the `string`, `table`, `math`, `coroutine`, `utf8` and `os` libraries plus `pairs`/`ipairs`/`next`/`select` (slices #2–#7); **`src/pattern.js`** — the Lua pattern engine; **`src/iolib.js`** — the `io`/`debug` subsets (slice #8); **`src/values.js`** — value model incl. `LuaThread`; `goto`/labels live in `src/parser.js` + `src/compiler.js`.
- **`src/values.js`** — value model: `nil`→`null`, integer→`bigint` (64-bit wrap), float→`number`, string, table/closure/native classes.
- **`bin/lua54-ts.js`** — CLI runner (`--trace` prints every instruction).

**How rewind stays correct:** a snapshot is not a JSON dump. It copies frame descriptors (closure, pc, regs cell references, operand stack), copies each reachable table's *entries map* and metatable, and records every reachable cell's value. Restoring clears and refills the **same table objects**, rewrites the **same cells**, and rebuilds the frame list. Tables created after the snapshot simply become unreachable; references held by closures stay valid.

## 📋 Scope and limits

**Supported (slice #43 subset, Lua 5.4 semantics on the tested cases):**

- Values: `nil`, booleans, **integers** (64-bit two's-complement wrap) and **floats** (distinct types, like Lua 5.4), strings (byte length), tables, closures, builtins.
- Operators: `+ - * / // % ^`, unary `-`, comparisons (`== ~= < <= > >=`), `and`/`or` short-circuit returning operands, `not`, `..`, `#`, bitwise `& | ~ << >>`.
- Statements: `local`, `local function`, `function` (global, dotted `a.b.c`, method `a:b`), assignment (multi-target incl. `a, b = f()`), `if/elseif/else`, `while`, `repeat…until`, numeric `for` with step, generic `for … in` over `pairs`/`ipairs`/custom iterators, `do`, `break`, `return` (multiple values).
- Functions: closures/upvalues (shared cells, per-iteration loop variables), recursion, variable shadowing, `pcall`/`error`/`assert`, multiple return values via `return a, b`, call expansion and `...`; varargs (`...`, `select('#', ...)`, `select(n, ...)`, table constructors `{...}`) with the Lua rule that `...` is only valid in a vararg function (the main chunk is one).
- Tables/metatables: constructors (`{}`, `{1,2}`, `k = v`, `[k] = v`), integer/float key normalization, `#t` sequence length, `__index` (table or function), `__newindex` (table or function), `__call`, `__tostring`, `setmetatable`/`getmetatable`/`rawget`/`rawset`.
- Builtins: `print`, `type`, `tostring`, `tonumber` (with base), `error`, `assert`, `pcall`, `pairs`, `ipairs`, `next`, `select`, the metatable/raw helpers above.
- `math` library: `abs`, `floor`, `ceil`, `max`, `min`, `sqrt`, `fmod`, `modf`, `tointeger`, `type`, `randomseed`, `random` (PUC 5.4 xoshiro256**, byte-identical seeded sequences), `pi`, `huge`, `maxinteger`, `mininteger`.
- **Coroutines**: `coroutine.create`, `resume`, `yield` (values both ways, multiple values), `status` (`suspended`/`running`/`normal`/`dead`), `close` (runs pending to-be-closed values), `wrap`, `running`, `isyieldable`; errors inside a coroutine propagate through `resume` and kill it; `type(co) == "thread"`; coroutines nest and can yield from recursive calls.
- **`goto` / labels**: `goto name`, `::name::`, forward and backward jumps, jumps across nested blocks and out of loops, `goto continue` inside numeric and generic `for` loops; compile-time checks for a missing label, a duplicate label, and "jumps into the scope of local 'x'".
- **`load`**: `load(chunk, chunkname, mode, env)` for string chunks — compiles with the in-VM compiler, returns a function, or `nil, message` for syntax errors; `env` replaces the globals table for that chunk's execution. `loadfile(path, mode, env)` and `dofile(path)` read real files through the same compiler; `require` is implemented with `package.path`/`package.preload`/`package.loaded` and extensible `package.searchers`, plus `package.searchpath`.
- **`utf8` library** (positions are UTF-8 **byte** offsets): `utf8.len` (returns `nil, pos` on an invalid byte), `utf8.char`, `utf8.codepoint`, `utf8.codes`, `utf8.offset`, `utf8.charpattern`; `\u{XXXX}` escapes in strings.
- **`os` subset**: `os.time` (no args or a date table), `os.clock`, `os.date` (`%Y %y %m %d %H %M %S %j %a %b %p %%`, `*t` table, `!` prefix for UTC), `os.getenv`, `os.difftime`, `os.remove`, `os.rename`, `os.tmpname`, `os.exit` (sets `vm.exitCode`/`vm.exited` instead of exiting the host).
- **`io` subset**: `io.write` (to the VM's output buffer), `io.read` from a provided stdin buffer (`createVM(src, { stdin })`; `"l"`, `"L"`, `"a"`, `"n"`, or a byte count), `io.open` + `:read`/`:write`/`:close`/`:lines`/`:flush` on real files, `io.lines(path)`, `io.stdout`; a failed `io.open` returns `nil, message`.
- **`debug` subset**: `debug.traceback([msg])` returns a string with the frames; `debug.getinfo(level)` / `debug.getinfo(fn)` returns `source`, `short_src`, `what`, `name`, `currentline`, `linedefined`, `lastlinedefined`, `func`, `nparams`, `isvararg`, `nups`; `debug.getlocal`/`debug.setlocal` read and write the live frame's locals (function-arg form returns the parameter names with `nil` values); `debug.getupvalue`/`debug.setupvalue` read and write a closure's upvalue cells, and `debug.upvalueid`/`debug.upvaluejoin` expose cell identity and share cells between closures. `debug.getlocal` on a closed coroutine raises `number expected, got no value` like PUC; `nups` omits PUC's implicit `_ENV` upvalue.
- `string` library: `len`, `sub`, `upper`, `lower`, `rep`, `reverse`, `byte`, `char`, `format` (full specifier set `%d %i %u %o %x %X %f %F %e %E %g %G %a %A %c %s %q %%` with width, precision and flags `- + space # 0`), `find` (pattern or plain), `match`, `gmatch`, `gsub` (string/table/function replacement, `%0`–`%9`, max count), plus method syntax `("abc"):upper()`.
- **Lua patterns**: classes `%a %c %d %g %l %p %s %u %w %x %z` and uppercase complements, sets `[...]` / `[^...]` with ranges, quantifiers `* + - ?`, anchors `^`/`$`, captures incl. position captures `()`, back-references `%1`–`%9`, `%bxy`, `%f[set]`.
- `string.pack` / `string.packsize` / `string.unpack` (PUC Lua 5.4 formats `b B h H l L j J T iN IN f d n sN cN z x X !N < > =`, optional `pos` argument, next-position return), with 159 pack and 66 unpack golden vectors from real Lua 5.4.4.
- `table` library: `insert`, `remove`, `concat`, `sort` (stable O(n log n) merge sort, default order or a comparator; an inconsistent comparator raises `invalid order function for sorting`), `unpack` (multi-return, negative indices), `pack` (sets `n`), `move` (overlapping ranges, negative indices).

**Not yet implemented (honest gaps):**

- `os`/`io`/`debug` are subsets: `os.execute` runs `/bin/sh -c` with inherited stdio and returns PUC's truth value/`"exit"` triple; `io.popen(cmd[, mode])` runs a shell command and returns a file whose `:close()` gives `true` or `nil, "exit", code` (read mode captures stdout via `spawnSync`; write mode buffers input until close); `io.tmpfile()` returns an in-memory handle (writes buffered, reads see what was written, `file:seek` supported, no real file on disk); `file:flush()` returns `true` like PUC 5.4; binary modes beyond `b` being accepted, `debug.sethook`/`debug.gethook` are present (call/return/line/count masks); no `debug.getuservalue`/`setuservalue` (this VM has no userdata objects beyond upvalue cells), and hooks fire on Lua function calls, native calls and line changes — not on every instruction. `os.exit` does not terminate the host process — it sets `vm.exitCode`/`vm.exited` and stops the VM. `os.tmpname` creates a unique path inside a fresh temp directory but does not create the file. `string.*` positions are UTF-16 code units while `utf8.*` positions are UTF-8 bytes — mixing them needs care.
- `string.format` matches PUC Lua 5.4.4 on the 653 golden vectors (incl. `%q` float hex form and `%g`/`%a`); untested edge values may still differ from glibc. `math.random` is PUC Lua 5.4's xoshiro256** and matches its seeded sequences; `math.randomseed()` with no argument uses the clock plus a JS random value, so the two returned seed parts are not portable. Pattern matching is a hand-written engine: it follows Lua 5.4 semantics on the tested cases, but pathological patterns can backtrack slowly and `%f`/`%b` edge cases are only lightly covered.
- String indexing follows JS UTF-16 code units (so a non-BMP character counts as 2); `char` accepts 0–255. `%q` output is Lua-readable but not guaranteed byte-identical to PUC Lua (e.g. float formatting).
- `pairs` iterates in insertion order (deterministic, unlike PUC Lua's arbitrary order). `table.sort` is a stable merge sort; an inconsistent comparator is detected via a both-orders check and a final sortedness pass, so the classic bad comparators raise, though the detection point can differ from PUC Lua.
- Metatables cover `__index`/`__newindex`/`__call`/`__tostring`/`__name` plus `__add __sub __mul __div __idiv __mod __pow __unm __concat __len __eq __lt __le`, `__gc` finalizers (run by `collectgarbage("collect")` via a deterministic mark/sweep), and to-be-closed variables (`local x <close>` → `__close`); weak tables (`__mode` = `k`/`v`/`kv`) are swept during the same explicit collect, with ephemeron semantics for `__mode = "k"` (a reachable value keeps its key alive), and there is no automatic GC (host GC handles memory; finalizers and weak clearing run only on `collectgarbage("collect")`). `__eq`/`__lt`/`__le` results are truthy-tested rather than strictly boolean-checked, so a non-boolean return is accepted like PUC's `lua_toboolean` coercion in the `pcall` wrapper used by the goldens.
- Float formatting follows JS shortest round-trip (`3.0` prints `3`); error messages are clear but **not byte-identical** to PUC Lua (no variable-name annotations); `tostring(table)` now prints `table: 0x...` like PUC, with metatable `__name` overriding the prefix.
- `rewind` restores VM state, not host I/O: `vm.output` already printed is kept; `print` side effects are not undone.
- Snapshotting is O(reachable state) per step — fine for debugging and small scripts (default history 2000), not a design for long-running programs with huge heaps.
- Snapshot history is not recorded while a coroutine is running, so `rewind()` cannot roll back inside a coroutine body (rewinding across a `resume` call works at the caller's level). Coroutines are single-threaded cooperative only; `coroutine.close`, `debug` hooks and `coroutine.isyieldable` inside metamethods are not covered.
- Breakpoints are matched by **line number only** (no file filter, no conditional breakpoints); watchpoints cover **globals only** (not locals/upvalues/table fields); the trace buffer is host-side (never exposed to Lua, no `debug.sethook`).

## 🧨 Tests

```sh
npm test          # 2710 tests, node:test, zero dependencies
```

- `test/lexer.test.js` — numbers (int/float/hex/hex-float/overflow), escapes, long strings, comments, line numbers, malformed inputs.
- `test/parser.test.js` — precedence/associativity shapes, all statement forms, table constructors, generic `for`, explicit errors (varargs / goto).
- `test/vm.test.js` — Lua 5.4 integer/float subtypes + 64-bit wrap, comparisons, short-circuit, strings, bitwise, tables, metatables, closures/upvalues (incl. per-iteration loop cells), control flow, multiple returns, pcall/error/assert, builtins, methods, runtime errors with line info, `step()`/budget, `inspect()`, host natives.
- `test/rewind.test.js` — rewind restores pc/locals/done/steps, upvalue cells + globals + deterministic re-run, in-place table rollback with identity preserved, call-stack restoration, pcall/uncaught-error recovery, argument validation, `maxHistory` bounds/clamping, identical re-stepped opcode sequence, tables in upvalues, frames created after the snapshot.
- `test/stdlib.test.js` — `string` (len/sub/upper/lower/rep/reverse/byte/char/format/find, method syntax), `table` (insert/remove/concat/sort/unpack, bounds and type errors), `pairs`/`ipairs`/`next`, and stdlib calls under `rewind`.
- `test/math.test.js` — `math` (abs/floor/ceil/max/min/sqrt/fmod/modf/tointeger/type/constants, deterministic `randomseed`, argument errors), `tonumber` bases, `tostring` of all value kinds, integral-float formatting.
- `test/rng.test.js` — xoshiro256** parity with real Lua 5.4.4: reference floats/integers/ranges/full-range draws for seeds 0, 1, 7, 42, 12345; two-part seeds; `randomseed` return values; re-seed reset; unbiased power-of-two projection; rewind stability.
- `src/pattern.js` is the slice #4 pattern engine (find/nextMatch/captureValues), tested by `test/pattern.test.js`.
- `test/varargs.test.js` — `...` in returns/calls/assignments/table constructors, `select('#', ...)` and `select(n, ...)`, fixed params plus `...`, nested frames, rewind across vararg frames, parse-time `...` outside a vararg function, and the nested multi-value marker regression.
- `test/pattern.test.js` — `find` (pattern/plain/init/captures/position captures), `match`, classes/sets/ranges/complements, quantifiers (greedy/lazy/optional/plus), back-references, `%b`/`%f`, `gmatch` iteration, `gsub` with string/table/function replacements and max count, malformed-pattern errors, patterns under `rewind`.
- `test/coroutine.test.js` — create/resume/yield value flow, status transitions and `type()`, multiple yields, dead-coroutine resume, error propagation, yield outside a coroutine, `wrap`, nested generators, host `step()` interleaving, recursive yields.
- `test/goto.test.js` — backward/forward jumps, `goto continue` in numeric and generic loops, jumps across nested blocks, out of loops, `goto` inside functions, duplicate/missing labels, "jumps into the scope of local" errors, break+goto in one loop, rewind safety.
- `test/utf8.test.js` — `utf8.len` (ranges, invalid bytes), `char`, `codepoint`, `codes`, `offset` (forward/backward/relative), `os.time`/`os.clock`/`os.date`/`os.getenv`/`os.difftime`, rewind with utf8.
- `test/io.test.js` — `io.write` into the output buffer, `io.read` formats from a stdin buffer, `io.open` write/close/read round-trip on a temp file, `:lines`, `io.lines`, closed-file errors, missing-file errors, `debug.traceback`/`getinfo` (levels, functions, C functions, named chunk), rewind with io/debug.
- `test/format.test.js` — `%d`/`%i` width/zero-pad/sign/precision, `%u`/`%o`/`%x`/`%X` unsigned 64-bit and `#`, `%f` precision/width/alt, `%e`/`%E` two-digit exponent, `%g`/`%G` trimming, `%a`/`%A` hex float, `%c`/`%s`/`%q`, inf/nan, format errors (bad specifier, missing arg, non-integer for `%d`).
- `test/sort.test.js` — default and comparator sorts, stability with 20 equal-key items, 200-item scrambled and reversed inputs, invalid order function errors, incomparable types, rewind.
- `test/os.test.js` — `os.remove`/`os.rename` on temp files (created and cleaned in `finally`), error triples for missing files, `os.tmpname` uniqueness, `os.exit` exit codes and that code after it does not run, `os.date` with `!` UTC vs local and `*t`.
- `test/io-seek.test.js` — 10 golden vectors from PUC Lua 5.4.4 for `file:seek([whence[, offset]])` on `io.tmpfile`: `set`/`cur`/`end`, offsets, default, `invalid option 'x'`, non-number offset, closed file, negative position → `nil`.
- `test/package-loadlib-init.test.js` — 2 golden vectors for `package.loadlib`'s `"init"` branch: an ELF file whose symbol is absent returns `nil, msg, "init"` with `undefined symbol` in the message.
- `test/package-cpath.test.js` — 10 golden vectors from PUC Lua 5.4.4 for `package.cpath` (string, `?.so` pattern, `;` separator, assignable) and `package.loadlib` (returns `nil, msg, "open"` with a `cannot open` message for a missing file, for a non-shared-object file and for an absent symbol; argument-type errors).
- `test/io-tmpfile.test.js` — 10 golden vectors from PUC Lua 5.4.4 for `io.tmpfile`: type `userdata`, `:write` returning the file, `:close()` → `true`, empty reads, `attempt to use a closed file`, `:flush`, independent handles, empty `:lines()`.
- `test/io-popen.test.js` — 10 golden vectors from PUC Lua 5.4.4 for `io.popen`: read mode (`:read("a")`, `:read("l")`, `:lines()`), write mode (piped input), `:close()` returning `true` / `nil, "exit", code`, a missing command, and the `invalid mode` / `string expected` errors.
- `test/os-execute.test.js` — 9 golden vectors from PUC Lua 5.4.4 for `os.execute`: `true` on success, `nil` + `"exit"` + code on failure, shell operators, a missing command, and no-argument forms.
- `test/package-search.test.js` — 13 golden vectors from PUC Lua 5.4.4 for `package.searchpath` (hits, `?` substitution, custom `sep`/`rep`, missing-file error string) and extensible `package.searchers` (custom searcher returning a loader + data, error strings collected into the not-found message, searcher re-entering `require`, searcher raising).
- `test/require.test.js` — 12 golden vectors from PUC Lua 5.4.4 for `require`/`package`: module return value, cache hit (same table, module runs once), dependency loading, `nil`-returning module cached as `true`, `package.preload`, missing-module error prefix, syntax/runtime errors, `package.loaded`/`searchers`/`path` shapes.
- `test/loadfile.test.js` — 11 golden vectors from PUC Lua 5.4.4 for `loadfile`/`dofile`: compiling a file, `mode` `"t"`/`"b"`, `env`, syntax errors as `nil, "<path>:<line>: <msg>"`, missing files, `dofile` multi-returns, global side effects and error propagation.
- `test/load.test.js` — 14 golden vectors from PUC Lua 5.4.4 for `load(chunk, chunkname, mode, env)`: compiles and returns a function, varargs/multi-returns, syntax errors returned as `nil, message` with PUC's chunk-name shape (`[string "..."]`, `=name`, plain name), runtime error prefix with the chunk name, `mode` `"t"`/`"b"`/`"bt"` (binary-only text gives "attempt to load a text chunk (mode is 'b')"), and `env` as the chunk's globals table.
- `test/debug-hook.test.js` — 11 golden vectors from PUC Lua 5.4.4 for `debug.sethook`/`debug.gethook`: `"c"` call, `"r"` return, `"l"` line and count hooks, hook arguments (event name, line), `gethook` returning the function/mask/count, clearing with `debug.sethook()`, and hooks disabled while a hook is running.
- `test/debug-local.test.js` — 18 golden vectors from PUC Lua 5.4.4 for `debug.getlocal`/`setlocal` edge cases: main chunk locals, nested levels, varargs by negative index (read and write), out-of-range level/index, `<const>` and to-be-closed slots (setlocal allowed, value unchanged), closed/suspended coroutine targets, and the function-argument form.
- `test/rewind-tbc.test.js` — 5 regression tests (no PUC oracle: PUC has no rewind) that `rewind()` restores to-be-closed bookkeeping: closing still runs after a rewind, a rewound close fires again on re-run, rewinding mid-scope keeps the tbc entry, and a rewound failed `pcall` does not double-close. Verified fail-before/pass-after against the pre-fix `src/vm.js`.
- `test/weak-coroutine.test.js` — 5 golden vectors from PUC Lua 5.4.4 for weak tables crossing coroutine frames: a value in a live suspended coroutine is kept, a dead coroutine's weak entry is cleared, weak-key tables inside a coroutine work, and a weak table owned by a coroutine behaves the same.
- `test/weak-ephemeron.test.js` — 10 golden vectors from PUC Lua 5.4.4 for ephemeron semantics in weak-key tables: a value reachable from a root keeps its key alive, an unreachable key/value pair is cleared (including cycles and two-table chains), and values that are only reachable through the weak table do not pin their keys.
- `test/weak-golden.test.js` — 12 golden vectors from PUC Lua 5.4.4 for weak tables: `__mode = "v"` clears unreachable values, `__mode = "k"` clears unreachable keys, `"kv"` clears when either side is unreachable; strings/numbers stay; strong tables untouched; `getmetatable(t).__mode` preserved.
- `test/gc-golden.test.js` — 15 golden vectors from PUC Lua 5.4.4 for `collectgarbage` (`collect`, `count`, `isrunning`, `stop`/`restart`, `step`, `incremental`/`generational`, invalid option) and `__gc` finalizers run by an explicit collect (once only, reverse registration order, resurrection, table argument).
- `test/coroutine-close.test.js` — 9 golden vectors from PUC Lua 5.4.4 for `coroutine.close`: closing a suspended coroutine runs pending `__close` in reverse order, dead/normal coroutines return `true`, dead errored coroutines return `false, err`, an error in `__close` is reported, and closing the running coroutine raises.
- `test/const-close.test.js` — 13 golden vectors from PUC Lua 5.4.4 for `<const>` assignment errors (compile-time `attempt to assign to const variable 'x'`, incl. through upvalues and compound assignment) and `__close` error chaining during unwinding (the last close error wins).
- `test/meta-close.test.js` — 14 golden vectors from PUC Lua 5.4.4 for to-be-closed variables (`local x <close>`): close order, close on block exit/return/error, `nil`/`false` allowed, non-closable error, loop per-iteration closes, and the error argument passed to `__close`.
- `test/meta-name.test.js` — 15 golden vectors from PUC Lua 5.4.4 for metatable `__name`: `tostring` prefix (`Foo: 0x...`), non-string/absent `__name`, `__tostring` precedence, `__name` in arithmetic/concat/compare/call error text, and the non-inherited lookup rule.
- `test/debug-upvalueid.test.js` — 13 golden vectors from PUC Lua 5.4.4 for `debug.upvalueid`/`debug.upvaluejoin`: identity of shared cells, type `userdata`, out-of-range and C-function cases, joining upvalues across closures with writes visible through both.
- `test/debug-upvalue.test.js` — 14 golden vectors from PUC Lua 5.4.4 for `debug.getupvalue`/`debug.setupvalue`: named upvalues, out-of-range/zero/none/C-function cases, shared cells visible through a second closure, and setting multiple upvalues.
- `test/debug-golden.test.js` — 23 golden vectors from PUC Lua 5.4.4 for `debug.getlocal`/`debug.setlocal` (local order, negative indices as `(vararg)`, level vs function argument, out-of-range index, writing through to the live frame) plus `debug.getinfo` `nparams`/`isvararg`/`nups`.
- `test/meta-index.test.js` — 28 golden vectors from PUC Lua 5.4.4 for `__index`/`__newindex`: table and function handlers, chained metatables (depth 3+), `rawget`/`rawset` bypass, assignment through `__newindex` when the key already exists, `nil` values, and the error when a numeric handler is indexed.
- `test/meta-arith.test.js` — 39 golden vectors from PUC Lua 5.4.4 for `__add __sub __mul __div __idiv __mod __pow __unm __concat __len __eq __lt __le`: operand order, left-then-right lookup, table-only `__eq`, `__le` falling back to `not (b < a)`, string/number coercion, and missing-metamethod errors.
- `test/goto-edge.test.js` — 24 goto/label vectors from PUC Lua 5.4.4: `goto continue` in numeric/while/repeat loops, backward jumps, jumps out of nested blocks and loops, unused labels, and compile-time errors (undefined label, duplicate label, jump into a local's scope, label after `return`, `goto break` as a reserved-word name).
- `test/format-golden.test.js` — 653 golden vectors from PUC Lua 5.4.4 for `string.format`: `%d/%i/%u/%o/%x/%X` widths/flags/precision, `%c/%s`, `%f/%e/%E/%g/%G/%a/%A`, `%q` (floats as hex, control bytes as decimal escapes, newline as `\`+newline), inf/nan casing, and the exact error texts (`no value`, `invalid conversion`, `specifier '%q' cannot have modifiers`).
- `test/gsub-golden.test.js` — 980 golden vectors from PUC Lua 5.4.4 for `string.gsub`/`string.gmatch`: all replacement forms (string with `%0`–`%9`/`%%`, table, function, `false`/`nil` fallback), match counts `n`, anchors, empty-match advance, position captures and malformed-pattern errors.
- `test/utf8-golden.test.js` — 291 golden vectors from PUC Lua 5.4.4 for `utf8.len`/`codepoint`/`char`/`codes`/`offset`/`charpattern`: bounds errors, negative and zero indices, continuation bytes, multi-value codepoints, 1–6 byte `char` output.
- `test/unpack.test.js` — 66 golden vectors from PUC Lua 5.4.4 for `string.unpack`: all pack formats, multiple returns, the trailing next-position, positive/negative/zero `pos`, truncated input and unfinished `z` errors.
- `test/pack.test.js` — 159 golden vectors from PUC Lua 5.4.4 for `string.pack`/`string.packsize`: integers `b B h H l L j J T iN IN`, floats `f d n`, strings `sN s cN z`, padding/alignment `x X !N`, endianness `< > =`, and the exact error messages for overflow, bad format options and bad alignment.
- `test/table.test.js` — `table.pack` (`n` field, embedded nils), `table.unpack` multi-return with ranges and negative indices, `table.move` copies, overlapping ranges in both directions, negative indices and empty ranges.
- `test/debugvm.test.js` — breakpoint hits and `runToBreakpoint` stopping, removing/clearing breakpoints, watchpoints reporting old/new only on real changes, unwatching, bounded opt-in trace (and that `trace()` returns a copy), rewind truncating the trace and re-running identically, breakpoints inside function calls.

CI runs on Node **20** and **22** and also executes the demo — see [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

## 🗺️ Next slices

- Breakpoints/watchpoints on top of `step()`/`inspect()` and a `vm.trace()` ring buffer; `debug.sethook`; `io.popen`; a pass-rate against the official Lua test suite.
- Breakpoints/watchpoints on top of `step()`/`inspect()`, and a `vm.trace()` ring buffer.
- Run a subset of the official Lua test suite and publish a real pass-rate instead of "subset".

## 📜 License

[MIT](LICENSE) © 2026 Lebyy
