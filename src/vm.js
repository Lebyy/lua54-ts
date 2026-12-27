// Stack VM for the Lua 5.4 subset: step(), run(), inspect(), snapshot/rewind().
// Frames hold operand stacks; locals live in cells so closures share them.

import {
  LuaTable, LuaClosure, LuaNative, LuaRuntimeError, Multi, multi,
  LuaThread, luaType, truthy, formatNumber, formatValue,
} from './values.js';
import { compile } from './compiler.js';
import { installStdlib } from './stdlib.js';
import { installIoAndDebug } from './iolib.js';

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;
const wrap = (n) => BigInt.asIntN(64, n);

// Stack marker carrying the number of values produced by a multi-value
// expression (`...` or a call used as the last argument). Keeping the count on
// the stack instead of in a frame field makes nested calls safe.
export class MultiMarker {
  constructor(count) { this.count = count; }
}

export function createVM(source, options = {}) {
  const proto = compile(source, { chunkName: options.name });
  return new LuaVM(proto, options);
}

export class LuaVM {
  constructor(mainProto, options = {}) {
    this.globals = new LuaTable();
    this.output = [];
    this.steps = 0;
    this.done = false;
    this.results = [];
    this.result = null;
    this.maxHistory = options.maxHistory ?? 2000;
    this.history = [];
    this.yielded = null;        // set by coroutine.yield, consumed by resume()
    this.coroutineDepth = 0;    // > 0 while a coroutine is running (history off)
    this.currentWant = 0;       // want of the native call currently executing
    this.activeThreads = [];    // coroutine stack: 'normal' vs 'running'
    this.stdin = options.stdin ?? '';   // buffer for io.read
    this.stdinPos = 0;                  // cursor into this.stdin
    this.breakpoints = new Set();       // source lines where step() reports a hit
    this.watchedGlobals = new Map();    // name -> last seen value
    this.finalizables = new Set();      // tables whose metatable has __gc
    this.hookFn = null;                 // debug.sethook function
    this.hookMask = '';                 // call/return/line/count mask
    this.hookCount = 0;                 // count-hook interval
    this.hookCounter = 0;               // steps since last count hook
    this.inHook = false;                // hooks disabled while a hook runs
    this.gcRunning = true;              // collectgarbage("stop"/"restart")
    this.traceLimit = 0;                // 0 = off
    this.traceBuf = [];                 // ring buffer of recent step records
    installBuiltins(this);
    installStdlib(this);
    installIoAndDebug(this);
    this.frames = [this.makeFrame(new LuaClosure(mainProto, []), [])];
  }

  /* ------------------------------------------------------------ frames */

  makeFrame(closure, args) {
    const proto = closure.proto;
    const regs = Array.from({ length: proto.nslots }, () => ({ value: null }));
    for (let i = 0; i < proto.params.length; i += 1) {
      regs[i].value = args[i] === undefined ? null : args[i];
    }
    return {
      closure, proto, pc: 0, regs, stack: [], want: 0,
      varargs: args.slice(proto.params.length),
      tbc: [],
    };
  }

  /* --------------------------------------------------------- execution */

  step() {
    if (this.done) {
      return { done: true, op: null, line: null, pc: 0, depth: this.frames.length, steps: this.steps };
    }
    if (this.maxHistory > 0 && this.coroutineDepth === 0) {
      this.history.push(this.snapshot());
      if (this.history.length > this.maxHistory) this.history.shift();
    }
    const frame = this.frames[this.frames.length - 1];
    const instr = frame.proto.code[frame.pc];
    if (!instr) throw new LuaRuntimeError(`pc out of bounds in ${frame.proto.name || '<chunk>'}`);
    frame.pc += 1;
    try {
      this.exec(frame, instr);
    } catch (e) {
      if (e instanceof LuaRuntimeError) {
        if (e.line === null) {
          e.line = instr.line;
          e.message = `${e.message} (line ${instr.line})`;
        }
      }
      throw e;
    }
    this.steps += 1;
    if (this.hookFn && !this.inHook) {
      if (this.hookMask.includes('l') && instr.line !== this.lastHookLine) {
        this.lastHookLine = instr.line;
        this.fireHook('line', instr.line);
      }
      if (this.hookMask.includes('c') && this.hookCount > 0) {
        this.hookCounter += 1;
        if (this.hookCounter >= this.hookCount) { this.hookCounter = 0; this.fireHook('count'); }
      }
    }
    const hitBreakpoint = this.breakpoints.size > 0 && this.breakpoints.has(instr.line);
    const watch = this.lastWatch || null;
    this.lastWatch = null;
    if (this.traceLimit > 0) {
      this.traceBuf.push({ steps: this.steps, op: instr.op, line: instr.line, pc: frame.pc, depth: this.frames.length });
      if (this.traceBuf.length > this.traceLimit) this.traceBuf.shift();
    }
    return {
      done: this.done, op: instr.op, line: instr.line, pc: frame.pc,
      depth: this.frames.length, steps: this.steps, hitBreakpoint, watch,
    };
  }

  /* ------------------------------------------------------- debugging */

  addBreakpoint(line) {
    const n = Number(line);
    if (!Number.isInteger(n) || n < 1) throw new Error('addBreakpoint(line) needs a positive integer line');
    this.breakpoints.add(n);
    return this;
  }

  removeBreakpoint(line) {
    this.breakpoints.delete(Number(line));
    return this;
  }

  clearBreakpoints() {
    this.breakpoints.clear();
    return this;
  }

  /** Watch a global: step() reports a `watch` record when its value changes. */
  watchGlobal(name) {
    this.watchedGlobals.set(name, this.globals.entries.get(name) ?? null);
    return this;
  }

  unwatchGlobal(name) {
    this.watchedGlobals.delete(name);
    return this;
  }

  /** Opt-in bounded trace; `limit` is the number of steps kept. */
  enableTrace(limit = 200) {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 1) throw new Error('enableTrace(limit) needs a positive integer');
    this.traceLimit = n;
    this.traceBuf = [];
    return this;
  }

  disableTrace() {
    this.traceLimit = 0;
    this.traceBuf = [];
    return this;
  }

  trace() {
    return this.traceBuf.map((e) => ({ ...e }));
  }

  /** Step until a breakpoint line is hit or the program ends. */
  runToBreakpoint({ maxSteps = 1_000_000 } = {}) {
    let last = null;
    while (!this.done) {
      if (this.steps >= maxSteps) throw new LuaRuntimeError(`step budget exceeded (${maxSteps})`);
      last = this.step();
      if (last.hitBreakpoint) return { hit: true, ...last };
    }
    return { hit: false, done: true, steps: this.steps, results: this.results };
  }

  run({ maxSteps = 1_000_000 } = {}) {
    while (!this.done) {
      if (this.steps >= maxSteps) throw new LuaRuntimeError(`step budget exceeded (${maxSteps})`);
      this.step();
    }
    return this.result;
  }

  exec(frame, instr) {
    const { op, a, b } = instr;
    const stack = frame.stack;
    const push = (v) => stack.push(v);
    const pop = () => {
      if (stack.length === 0) throw new LuaRuntimeError('stack underflow');
      return stack.pop();
    };
    const consts = frame.proto.consts;

    switch (op) {
      case 'CONST': push(consts[a].value); break;
      case 'NIL': push(null); break;
      case 'TRUE': push(true); break;
      case 'FALSE': push(false); break;
      case 'GETLOCAL': push(frame.regs[a].value); break;
      case 'SETLOCAL': frame.regs[a].value = pop(); break;
      case 'GETGLOBAL': push(this.globals.entries.get(consts[a].value) ?? null); break;
      case 'SETGLOBAL': {
        const key = consts[a].value;
        const v = pop();
        const before = this.globals.entries.has(key) ? this.globals.entries.get(key) : null;
        if (v === null) this.globals.entries.delete(key);
        else this.globals.entries.set(key, v);
        if (this.watchedGlobals.has(key) && this.watchedGlobals.get(key) !== v) {
          this.lastWatch = { name: key, old: before, new: v };
          this.watchedGlobals.set(key, v);
        }
        break;
      }
      case 'GETUPVAL': push(frame.closure.upvalues[a].value); break;
      case 'SETUPVAL': frame.closure.upvalues[a].value = pop(); break;
      case 'NEWTABLE': push(new LuaTable()); break;
      case 'SETTABLE': {
        const v = pop();
        const k = pop();
        const t = pop();
        this.setTable(t, k, v);
        push(t); // compiler expects the table to remain on the stack
        break;
      }
      case 'SETTABLE_K': {
        const v = pop();
        const t = pop();
        this.setTable(t, consts[a].value, v);
        push(t);
        break;
      }
      case 'GETTABLE': {
        const k = pop();
        const t = pop();
        push(this.getTable(t, k));
        break;
      }
      case 'DUP': push(stack[stack.length - 1]); break;
      case 'SWAP': {
        const top = stack.length - 1;
        if (top < 1) throw new LuaRuntimeError('stack underflow');
        const tmp = stack[top];
        stack[top] = stack[top - 1];
        stack[top - 1] = tmp;
        break;
      }
      case 'LOCALNEW': frame.regs[a] = { value: null }; break;
      case 'POP': pop(); break;
      case 'TBC': {
        const v = frame.regs[a] ? frame.regs[a].value : null;
        if (v !== null && v !== undefined && v !== false) {
          const h = this.getMeta(v, '__close');
          if (!h) {
            const nm = frame.proto.slotNames ? frame.proto.slotNames[a] : '?';
            throw new LuaRuntimeError(`variable '${nm}' got a non-closable value`);
          }
        }
        frame.tbc = frame.tbc || [];
        frame.tbc.push({ cell: frame.regs[a], slot: a, err: null });
        break;
      }
      case 'CLOSE': {
        const v = frame.regs[a] ? frame.regs[a].value : null;
        if (frame.tbc) {
          const idx = frame.tbc.findIndex((e) => e.slot === a);
          if (idx >= 0) frame.tbc.splice(idx, 1);
        }
        if (v !== null && v !== undefined && v !== false) {
          const h = this.getMeta(v, '__close');
          if (h) {
            try { this.callSync(h, [v, null]); } catch (ce) {
              if (ce instanceof LuaRuntimeError) {
                // closing with an error: remaining to-be-closed values get the error
                const msg = this.closeUpToFrame(frame, String(ce.message).replace(/ \(line \d+\)$/, ''));
                throw new LuaRuntimeError(msg);
              }
              throw ce;
            }
          }
        }
        break;
      }
      case 'UNM': {
        const v = pop();
        try {
          const n = this.toNumber(v);
          push(typeof n === 'bigint' ? wrap(-n) : -n);
        } catch (e) {
          const h = this.getMeta(v, '__unm');
          if (h) push(this.callMeta(h, v));
          else throw e;
        }
        break;
      }
      case 'NOT': push(!truthy(pop())); break;
      case 'BNOT': {
        const n = this.toInteger(pop());
        push(wrap(~n));
        break;
      }
      case 'LEN': {
        const v = pop();
        if (typeof v === 'string') push(BigInt(Buffer.byteLength(v, 'utf8')));
        else if (v instanceof LuaTable) {
          const h = this.getMeta(v, '__len');
          if (h) push(this.callMeta(h, v));
          else {
            let n = 0n;
            while (v.entries.has(n + 1n)) n += 1n;
            push(n);
          }
        } else throw new LuaRuntimeError(`attempt to get length of a ${this.typeName(v)} value`);
        break;
      }
      case 'ADD': case 'SUB': case 'MUL': case 'DIV': case 'IDIV': case 'MOD': case 'POW':
        this.binaryArith(op, frame); break;
      case 'CAT': {
        const bb = pop();
        const aa = pop();
        push(this.concat(aa, bb));
        break;
      }
      case 'EQ': { const bb = pop(); const aa = pop(); push(this.equals(aa, bb)); break; }
      case 'NE': { const bb = pop(); const aa = pop(); push(!this.equals(aa, bb)); break; }
      case 'LT': { const bb = pop(); const aa = pop(); push(this.less(aa, bb)); break; }
      case 'LE': { const bb = pop(); const aa = pop(); push(this.lessEq(aa, bb)); break; }
      case 'GT': { const bb = pop(); const aa = pop(); push(this.less(bb, aa)); break; }
      case 'GE': { const bb = pop(); const aa = pop(); push(this.less(bb, aa) || this.equals(aa, bb)); break; }
      case 'BAND': case 'BOR': case 'BXOR': case 'SHL': case 'SHR':
        this.binaryBit(op, frame); break;
      case 'JMP': frame.pc = a; break;
      case 'JMPFALSE': if (!truthy(pop())) frame.pc = a; break;
      case 'JMPTRUE': if (truthy(pop())) frame.pc = a; break;
      case 'CLOSURE': {
        const proto = consts[a].value;
        const upvalues = proto.upvalues.map((u) => (
          u.fromLocalSlot !== undefined ? frame.regs[u.fromLocalSlot] : frame.closure.upvalues[u.fromUpvalue]
        ));
        push(new LuaClosure(proto, upvalues));
        break;
      }
      case 'CALL': {
        // A negative a means the last argument came from a multi-value
        // expression; its count sits in a marker on the stack right above the
        // fixed arguments, so nested calls cannot clobber it.
        let argc = a;
        if (a < 0) {
          const fixed = -a - 1;
          const marker = stack[stack.length - 1];
          if (!(marker instanceof MultiMarker)) throw new LuaRuntimeError('missing multi-value marker');
          stack.length -= 1;
          argc = fixed + marker.count;
        }
        const args = stack.splice(stack.length - argc, argc);
        const fn = pop();
        this.callValue(fn, args, b, frame);
        break;
      }
      case 'VARARG': {
        const vs = frame.varargs || [];
        for (const v of vs) push(v);
        push(new MultiMarker(vs.length));
        break;
      }
      case 'TAPPEND': {
        // layout: table, values..., marker(count)
        const marker = stack[stack.length - 1];
        if (!(marker instanceof MultiMarker)) throw new LuaRuntimeError('missing multi-value marker');
        stack.pop();
        const count = marker.count;
        const vals = stack.splice(stack.length - count, count);
        const t = pop();
        for (let i = 0; i < vals.length; i += 1) this.setTable(t, BigInt(a + i), vals[i]);
        push(t);
        break;
      }
      case 'ADJUST': {
        const n = a;
        const marker = stack[stack.length - 1];
        if (!(marker instanceof MultiMarker)) throw new LuaRuntimeError('missing multi-value marker');
        stack.pop();
        const c = marker.count;
        if (c < n) for (let i = 0; i < n - c; i += 1) push(null);
        else if (c > n) for (let i = 0; i < c - n; i += 1) pop();
        break; // marker consumed; exactly n values remain on the stack
      }
      case 'RET': {
        if (this.hookFn && this.hookMask.includes('r')) this.fireHook('return');
        let results;
        if (a === -1) results = stack.filter((v) => !(v instanceof MultiMarker));
        else results = stack.splice(stack.length - a, a);
        this.frames.pop();
        if (this.frames.length === 0) {
          this.done = true;
          this.results = results.map((v) => (v === undefined ? null : v));
          this.result = this.results.length ? this.results[0] : null;
        } else {
          const caller = this.frames[this.frames.length - 1];
          this.pushResults(caller, results, frame.want);
        }
        break;
      }
      default:
        throw new LuaRuntimeError(`unknown opcode ${op}`);
    }
  }

  pushResults(frame, results, want) {
    if (want > 0) {
      for (let i = 0; i < want; i += 1) frame.stack.push(results[i] === undefined ? null : results[i]);
      return;
    }
    if (want === 0) return; // statement position: discard
    // want < 0: the caller needs the true count — marker goes on top
    for (const r of results) frame.stack.push(r === undefined ? null : r);
    frame.stack.push(new MultiMarker(results.length));
  }

  callValue(fn, args, want, caller) {
    if (fn instanceof LuaClosure) {
      const frame = this.makeFrame(fn, args);
      frame.want = want;
      this.frames.push(frame);
      if (this.hookFn && this.hookMask.includes('c')) this.fireHook('call');
      return;
    }
    if (fn instanceof LuaNative) {
      const prevWant = this.currentWant;
      this.currentWant = want;
      if (this.hookFn && this.hookMask.includes('c')) this.fireHook('call');
      let res;
      try {
        res = fn.fn(this, args);
      } finally {
        this.currentWant = prevWant;
        if (this.hookFn && this.hookMask.includes('r')) this.fireHook('return');
      }
      if (this.yielded) return; // coroutine.yield: results arrive on resume
      const results = res instanceof Multi ? res.values : [res === undefined ? null : res];
      this.pushResults(caller, results, want);
      return;
    }
    if (fn instanceof LuaTable && fn.metatable) {
      const handler = fn.metatable.entries.get('__call');
      if (handler) {
        this.callValue(handler, [fn, ...args], want, caller);
        return;
      }
    }
    throw new LuaRuntimeError(`attempt to call a ${this.typeName(fn)} value`);
  }

  // ---- load (slice #35) ----
  loadChunk(chunk, chunkname, mode, env) {
    if (mode !== null && mode !== undefined) {
      const m = String(mode);
      if (!m.includes('t') && !m.includes('b')) return [null, 'invalid mode'];
      if (!m.includes('t')) return [null, `attempt to load a text chunk (mode is '${m}')`];
    }
    let name;
    let shortSrc;
    if (chunkname !== null && chunkname !== undefined) {
      const cn = String(chunkname);
      if (cn.startsWith('=')) { name = cn.slice(1); shortSrc = name; }
      else if (cn.startsWith('@')) { name = cn.slice(1); shortSrc = name; }
      else { name = cn; shortSrc = `[string "${cn}"]`; }
    } else {
      name = String(chunk);
      shortSrc = `[string "${String(chunk)}"]`;
    }
    let proto;
    try {
      proto = compile(String(chunk), { chunkName: name });
    } catch (e) {
      let msg = String(e.message || e);
      const lm = msg.match(/ \(line (\d+)\)$/);
      const line = lm ? lm[1] : '1';
      if (lm) msg = msg.slice(0, lm.index);
      return [null, `${shortSrc}:${line}: ${msg}`];
    }
    const closure = new LuaClosure(proto, []);
    const run = (vm2, args) => {
      let saved = null;
      if (env instanceof LuaTable) { saved = vm2.globals; vm2.globals = env; }
      try {
        // call with want = -1 so every returned value is preserved
        const base = vm2.frames.length;
        const caller = vm2.frames[base - 1];
        const mark = caller.stack.length;
        const frame = vm2.makeFrame(closure, args);
        frame.want = -1;
        vm2.frames.push(frame);
        while (vm2.frames.length > base && !vm2.done) vm2.step();
        if (vm2.frames.length > base) vm2.frames.length = base;
        const pushed = caller.stack.splice(mark);
        const results = [];
        for (const v of pushed) if (!(v instanceof MultiMarker)) results.push(v === undefined ? null : v);
        return multi(...results);
      } catch (e) {
        if (e instanceof LuaRuntimeError) {
          let msg = String(e.message);
          const lm = msg.match(/ \(line (\d+)\)$/);
          const line = lm ? lm[1] : '1';
          if (lm) msg = msg.slice(0, lm.index);
          throw new LuaRuntimeError(`${shortSrc}:${line}: ${msg}`);
        }
        throw e;
      } finally {
        if (saved) vm2.globals = saved;
      }
    };
    const wrapper = new LuaNative('load', (vm2, args) => run(vm2, args));
    wrapper.loadedClosure = closure;
    return [wrapper, null];
  }

  fireHook(event, line) {
    if (!this.hookFn || this.inHook) return;
    this.inHook = true;
    try {
      this.callSync(this.hookFn, line === undefined ? [event] : [event, line]);
    } catch (_) { /* hook errors are ignored by PUC's debug API path */ }
    finally { this.inHook = false; }
  }

  /** Call a function from host code / metamethods, returning its first result. */
  callSyncRaw(fn, args) {
    if (fn instanceof LuaNative) {
      const res = fn.fn(this, args);
      if (res instanceof Multi) return res;
      return multi(res === undefined ? null : res);
    }
    if (fn instanceof LuaClosure) {
      const base = this.frames.length;
      const caller = this.frames[base - 1];
      const mark = caller ? caller.stack.length : 0;
      const frame = this.makeFrame(fn, args);
      frame.want = -1;
      this.frames.push(frame);
      while (this.frames.length > base && !this.done) this.step();
      if (this.frames.length > base) this.frames.length = base;
      const pushed = caller ? caller.stack.splice(mark) : [];
      const results = [];
      for (const v of pushed) if (!(v instanceof MultiMarker)) results.push(v === undefined ? null : v);
      return multi(...results);
    }
    if (fn instanceof LuaTable && fn.metatable) {
      const handler = fn.metatable.entries.get('__call');
      if (handler) return this.callSyncRaw(handler, [fn, ...args]);
    }
    throw new LuaRuntimeError(`attempt to call a ${this.typeName(fn)} value`);
  }

  callSync(fn, args) {
    if (fn instanceof LuaNative) {
      const res = fn.fn(this, args);
      if (res instanceof Multi) return res.values[0] === undefined ? null : res.values[0];
      return res === undefined ? null : res;
    }
    if (fn instanceof LuaClosure) {
      const base = this.frames.length;
      const caller = this.frames[base - 1];
      const frame = this.makeFrame(fn, args);
      frame.want = 1;
      this.frames.push(frame);
      while (this.frames.length > base && !this.done) this.step();
      if (this.frames.length > base) this.frames.length = base;
      const v = caller.stack.length ? caller.stack.pop() : null;
      return v === undefined ? null : v;
    }
    if (fn instanceof LuaTable && fn.metatable) {
      const handler = fn.metatable.entries.get('__call');
      if (handler) return this.callSync(handler, [fn, ...args]);
    }
    throw new LuaRuntimeError(`attempt to call a ${this.typeName(fn)} value`);
  }

  /* ---------------------------------------------------------- numerics */

  toNumber(v) {
    if (typeof v === 'bigint' || typeof v === 'number') return v;
    if (typeof v === 'string') {
      const trimmed = v.trim();
      if (/^[+-]?0[xX][0-9a-fA-F]+$/.test(trimmed)) return wrap(BigInt(trimmed));
      if (/^[+-]?\d+$/.test(trimmed)) {
        const n = BigInt(trimmed);
        if (n >= INT64_MIN && n <= INT64_MAX) return n;
        return Number(trimmed);
      }
      if (/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(trimmed)) return Number(trimmed);
    }
    throw new LuaRuntimeError(`attempt to perform arithmetic on a ${this.typeName(v)} value`);
  }

  toInteger(v) {
    if (typeof v === 'bigint') return v;
    const n = this.toNumber(v);
    if (typeof n === 'bigint') return n;
    if (Number.isInteger(n)) return BigInt(n);
    throw new LuaRuntimeError('number has no integer representation');
  }

  binaryArith(op, frame) {
    const bb = frame.stack.pop();
    const aa = frame.stack.pop();
    let x, y;
    try {
      x = this.toNumber(aa);
      y = this.toNumber(bb);
    } catch (e) {
      const meta = this.arithMeta(op, aa, bb);
      if (meta !== undefined) { frame.stack.push(meta); return; }
      throw e;
    }
    const bothInt = typeof x === 'bigint' && typeof y === 'bigint';
    let r;
    if (op === 'ADD') r = bothInt ? wrap(x + y) : Number(x) + Number(y);
    else if (op === 'SUB') r = bothInt ? wrap(x - y) : Number(x) - Number(y);
    else if (op === 'MUL') r = bothInt ? wrap(x * y) : Number(x) * Number(y);
    else if (op === 'DIV') r = Number(x) / Number(y);
    else if (op === 'POW') r = Number(x) ** Number(y);
    else if (op === 'IDIV') {
      if (bothInt) {
        let q = x / y;
        if (x % y !== 0n && (x < 0n) !== (y < 0n)) q -= 1n;
        r = wrap(q);
      } else r = Math.floor(Number(x) / Number(y));
    } else { // MOD
      if (bothInt) {
        let m = x % y;
        if (m !== 0n && (m < 0n) !== (y < 0n)) m += y;
        r = wrap(m);
      } else {
        const na = Number(x);
        const nb = Number(y);
        r = na - Math.floor(na / nb) * nb;
      }
    }
    frame.stack.push(r);
  }

  binaryBit(op, frame) {
    const bb = frame.stack.pop();
    const aa = frame.stack.pop();
    const x = this.toInteger(aa);
    const y = this.toInteger(bb);
    let r;
    if (op === 'BAND') r = wrap(x & y);
    else if (op === 'BOR') r = wrap(x | y);
    else if (op === 'BXOR') r = wrap(x ^ y);
    else {
      let shift = y;
      let left = op === 'SHL';
      if (shift < 0n) { shift = -shift; left = !left; }
      if (shift >= 64n) r = 0n;
      else r = left ? wrap(x << shift) : wrap(x >> shift);
    }
    frame.stack.push(r);
  }

  concat(a, b) {
    let h = this.getMeta(a, '__concat');
    if (!h) h = this.getMeta(b, '__concat');
    if (h) {
      const out = this.callMeta(h, a, b);
      if (typeof out === 'string') return out;
      if (typeof out === 'bigint' || typeof out === 'number') return formatNumber(out);
      return this.tostring(out);
    }
    const part = (v) => {
      if (typeof v === 'string') return v;
      if (typeof v === 'bigint' || typeof v === 'number') return formatNumber(v);
      throw new LuaRuntimeError(`attempt to concatenate a ${this.typeName(v)} value`);
    };
    return part(a) + part(b);
  }

  equals(a, b) {
    if (a === b) return true;
    if (a instanceof LuaTable && b instanceof LuaTable) {
      let h = this.getMeta(a, '__eq');
      if (!h) h = this.getMeta(b, '__eq');
      if (h) return truthy(this.callMeta(h, a, b));
      return false;
    }
    const an = typeof a === 'bigint' || typeof a === 'number';
    const bn = typeof b === 'bigint' || typeof b === 'number';
    if (an && bn) {
      if (typeof a === typeof b) return a === b;
      // mixed int/float: exact comparison
      if (typeof a === 'bigint' && Number.isInteger(b) && Math.abs(b) <= Number.MAX_SAFE_INTEGER) return a === BigInt(b);
      if (typeof b === 'bigint' && Number.isInteger(a) && Math.abs(a) <= Number.MAX_SAFE_INTEGER) return b === BigInt(a);
      return Number(a) === Number(b);
    }
    return false;
  }

  less(a, b) {
    const an = typeof a === 'bigint' || typeof a === 'number';
    const bn = typeof b === 'bigint' || typeof b === 'number';
    if (an && bn) {
      if (typeof a === typeof b) return a < b;
      return Number(a) < Number(b);
    }
    if (typeof a === 'string' && typeof b === 'string') return a < b;
    if (a instanceof LuaTable && b instanceof LuaTable) {
      let h = this.getMeta(a, '__lt');
      if (!h) h = this.getMeta(b, '__lt');
      if (h) return truthy(this.callMeta(h, a, b));
      const an = this.typeName(a);
      const bn = this.typeName(b);
      if (an === bn) throw new LuaRuntimeError(`attempt to compare two ${an} values`);
      throw new LuaRuntimeError(`attempt to compare ${an} with ${bn}`);
    }
    throw new LuaRuntimeError(`attempt to compare ${this.typeName(a)} with ${this.typeName(b)}`);
  }

  lessEq(a, b) {
    if (a instanceof LuaTable && b instanceof LuaTable) {
      let h = this.getMeta(a, '__le');
      if (!h) h = this.getMeta(b, '__le');
      if (h) return truthy(this.callMeta(h, a, b));
      let lt = this.getMeta(a, '__lt');
      if (!lt) lt = this.getMeta(b, '__lt');
      if (lt) return !truthy(this.callMeta(lt, b, a));
      throw new LuaRuntimeError(`attempt to compare two ${this.typeName(a)} values`);
    }
    const an = typeof a === 'bigint' || typeof a === 'number';
    const bn = typeof b === 'bigint' || typeof b === 'number';
    if (an && bn) return Number(a) <= Number(b) || a === b;
    if (typeof a === 'string' && typeof b === 'string') return a <= b;
    throw new LuaRuntimeError(`attempt to compare ${this.typeName(a)} with ${this.typeName(b)}`);
  }

  /* ------------------------------------------------------------ tables */

  normalizeKey(k) {
    if (k === null || k === undefined) throw new LuaRuntimeError('table index is nil');
    if (typeof k === 'number') {
      if (Number.isNaN(k)) throw new LuaRuntimeError('table index is NaN');
      if (Number.isInteger(k)) {
        if (Math.abs(k) <= Number.MAX_SAFE_INTEGER) return BigInt(k);
      }
      return k;
    }
    return k;
  }

  getTable(t, key) {
    if (typeof t === 'string') {
      const lib = this.globals.entries.get('string');
      if (lib instanceof LuaTable) return this.getTable(lib, key);
    }
    if (!(t instanceof LuaTable)) {
      throw new LuaRuntimeError(`attempt to index a ${this.typeName(t)} value`);
    }
    const k = this.normalizeKey(key);
    if (t.entries.has(k)) return t.entries.get(k);
    const mt = t.metatable;
    if (mt) {
      const handler = mt.entries.get('__index');
      if (handler instanceof LuaClosure || handler instanceof LuaNative) {
        return this.callSync(handler, [t, key]);
      }
      if (handler !== undefined && handler !== null) return this.getTable(handler, key);
    }
    return null;
  }

  setTable(t, key, value) {
    if (!(t instanceof LuaTable)) {
      throw new LuaRuntimeError(`attempt to index a ${this.typeName(t)} value`);
    }
    const k = this.normalizeKey(key);
    const v = value === undefined ? null : value;
    const mt = t.metatable;
    const exists = t.entries.has(k);
    if (!exists && mt) {
      const handler = mt.entries.get('__newindex');
      if (handler instanceof LuaClosure || handler instanceof LuaNative) {
        this.callSync(handler, [t, key, v]);
        return;
      }
      if (handler !== undefined && handler !== null) { this.setTable(handler, key, v); return; }
    }
    if (v === null) t.entries.delete(k);
    else t.entries.set(k, v);
  }

  /* -------------------------------------------------------------- state */

  tostring(v) {
    if (v instanceof LuaTable && v.metatable) {
      const handler = v.metatable.entries.get('__tostring');
      if (handler instanceof LuaClosure || handler instanceof LuaNative) {
        const out = this.callSync(handler, [v]);
        return typeof out === 'string' ? out : formatValue(out);
      }
      const nm = v.metatable.entries.get('__name');
      if (typeof nm === 'string') return `${nm}: 0x${(this.nextObjId = (this.nextObjId || 1) + 1).toString(16)}`;
    }
    if (v instanceof LuaTable) return `table: 0x${(this.nextObjId = (this.nextObjId || 1) + 1).toString(16)}`;
    return formatValue(v);
  }

  // Deterministic mark/sweep used by collectgarbage("collect").
  weakMode(t) {
    if (!(t instanceof LuaTable) || !t.metatable) return '';
    const m = t.metatable.entries.get('__mode');
    return typeof m === 'string' ? m : '';
  }

  gcCollect() {
    const marked = new Set();
    const weak = new Set();
    const mark = (v) => {
      if (v === null || v === undefined) return;
      if (typeof v !== 'object') return;
      if (marked.has(v)) return;
      marked.add(v);
      if (v instanceof LuaTable) {
        if (v.metatable) mark(v.metatable);
        const mode = this.weakMode(v);
        if (mode) weak.add(v);
        if (!mode.includes('k')) {
          for (const [k, val] of v.entries) {
            mark(k);
            if (!mode.includes('v')) mark(val);
          }
        }
        // weak-key tables are ephemerons: their entries are marked only in the
        // fixpoint pass below, once the value (or key) is known reachable.
      } else if (v instanceof LuaClosure) {
        for (const cell of v.upvalues || []) { if (cell) mark(cell.value); }
        if (v.proto && v.proto.upvalues) for (const u of v.proto.upvalues) if (u && u.value !== undefined) mark(u.value);
      } else if (v instanceof LuaThread) {
        if (v.frames) for (const fr of v.frames) { if (fr.regs) for (const c of fr.regs) if (c) mark(c.value); }
        if (v.fn) mark(v.fn);
        if (v.yieldFrame) { for (const c of (v.yieldFrame.regs || [])) if (c) mark(c.value); }
      } else if (v instanceof LuaNative) {
        if (v.upvalues) for (const c of v.upvalues) if (c) mark(c.value);
      }
    };
    mark(this.globals);
    for (const fr of this.frames) {
      if (fr.closure) mark(fr.closure);
      const names = fr.proto && fr.proto.slotNames ? fr.proto.slotNames : [];
      const starts = fr.proto && fr.proto.slotStart ? fr.proto.slotStart : [];
      const ends = fr.proto && fr.proto.slotEnd ? fr.proto.slotEnd : [];
      const pc = fr.pc || 0;
      for (let i = 0; i < (fr.regs || []).length; i += 1) {
        if (names[i] === undefined || names[i] === null) continue;
        const st = starts[i] === undefined ? 0 : starts[i];
        const en = ends[i] === undefined ? Infinity : ends[i];
        if (pc >= st && pc <= en) mark(fr.regs[i].value);
      }
      for (const v of fr.stack || []) mark(v);
      for (const e of fr.tbc || []) if (e && e.cell) mark(e.cell.value);
      for (const v of fr.varargs || []) mark(v);
    }
    for (const co of this.activeThreads) mark(co);
    // ephemerons: in weak-key tables an entry's value keeps its key alive,
    // but only when the value is a reachable object; iterate to a fixpoint.
    const isObj = (v) => v !== null && v !== undefined && typeof v === 'object';
    for (;;) {
      let changed = false;
      for (const t of weak) {
        const mode = this.weakMode(t);
        if (!mode.includes('k')) continue;
        for (const [k, val] of t.entries) {
          if (!isObj(k) || marked.has(k)) continue;
          if (isObj(val) && marked.has(val)) {
            mark(k);
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
    // sweep weak entries whose weak side is an unreachable object
    for (const t of weak) {
      const mode = this.weakMode(t);
      for (const [k, val] of t.entries) {
        const kWeak = mode.includes('k');
        const vWeak = mode.includes('v');
        const kGone = kWeak && typeof k === 'object' && k !== null && !marked.has(k);
        const vGone = vWeak && typeof val === 'object' && val !== null && !marked.has(val);
        if (kGone || vGone) t.entries.delete(k);
      }
    }
    const dead = [];
    for (const t of this.finalizables) {
      if (!marked.has(t)) dead.push(t);
    }
    for (const t of dead.reverse()) {
      this.finalizables.delete(t);
      const h = t.metatable && t.metatable.entries.get('__gc');
      if (h instanceof LuaClosure || h instanceof LuaNative) {
        try { this.callSync(h, [t]); } catch (_) { /* propagate? PUC warns; keep running */ }
      }
    }
  }

  closeUpToFrame(frame, errMsg) {
    let err = errMsg;
    if (!frame || !frame.tbc) return err;
    while (frame.tbc.length) {
      const e = frame.tbc.pop();
      const v = e.cell ? e.cell.value : null;
      if (v !== null && v !== undefined && v !== false) {
        const h = this.getMeta(v, '__close');
        if (h) {
          try { this.callSync(h, [v, err]); } catch (ce) {
            if (ce instanceof LuaRuntimeError) err = String(ce.message).replace(/ \(line \d+\)$/, '');
          }
        }
      }
    }
    return err;
  }

  closeUpTo(base, errMsg) {
    let err = errMsg;
    for (let fi = this.frames.length - 1; fi >= base; fi -= 1) {
      const fr = this.frames[fi];
      if (!fr || !fr.tbc) continue;
      while (fr.tbc.length) {
        const e = fr.tbc.pop();
        const v = e.cell ? e.cell.value : null;
        if (v !== null && v !== undefined && v !== false) {
          const h = this.getMeta(v, '__close');
          if (h) {
            try { this.callSync(h, [v, err]); } catch (ce) {
              if (ce instanceof LuaRuntimeError) err = String(ce.message).replace(/ \(line \d+\)$/, '');
            }
          }
        }
      }
    }
    return err;
  }

  /* ------------------------------------------------------- metamethods */

  getMeta(v, name) {
    if (v instanceof LuaTable && v.metatable) {
      const h = v.metatable.entries.get(name);
      if (h instanceof LuaClosure || h instanceof LuaNative) return h;
    }
    return null;
  }

  typeName(v) {
    if (v instanceof LuaTable && v.metatable) {
      const n = v.metatable.entries.get('__name');
      if (typeof n === 'string') return n;
    }
    return luaType(v);
  }

  callMeta(h, a, b) {
    const res = this.callSync(h, b === undefined ? [a] : [a, b]);
    return res === undefined ? null : res;
  }

  arithMeta(op, a, b) {
    const name = { ADD: '__add', SUB: '__sub', MUL: '__mul', DIV: '__div', IDIV: '__idiv', MOD: '__mod', POW: '__pow' }[op];
    let h = this.getMeta(a, name);
    if (!h) h = this.getMeta(b, name);
    if (!h) return undefined;
    return this.callMeta(h, a, b);
  }

  inspect() {
    const frames = this.frames.map((f) => {
      const locals = {};
      f.proto.slotNames.forEach((name, slot) => {
        if (name) locals[name] = formatValue(f.regs[slot] ? f.regs[slot].value : null);
      });
      const upvalues = {};
      f.closure.upvalues.forEach((cell, idx) => {
        const name = f.proto.upvalues[idx] ? f.proto.upvalues[idx].name : `up${idx}`;
        upvalues[name] = formatValue(cell.value);
      });
      return {
        name: f.proto.name || '<chunk>',
        pc: f.pc,
        line: f.pc > 0 ? (f.proto.code[f.pc - 1] ? f.proto.code[f.pc - 1].line : null) : (f.proto.code[0] ? f.proto.code[0].line : null),
        locals,
        upvalues,
      };
    });
    return {
      done: this.done,
      steps: this.steps,
      depth: this.frames.length,
      results: this.results.map((v) => formatValue(v)),
      frames,
    };
  }

  /* ------------------------------------------- snapshot / rewind (axis) */

  snapshot() {
    const tables = new Map();
    const cells = new Map();
    const visit = (v) => {
      if (v instanceof LuaTable) {
        if (tables.has(v)) return;
        tables.set(v, { entries: new Map(v.entries), metatable: v.metatable });
        for (const [k, val] of v.entries) { visit(k); visit(val); }
        if (v.metatable) visit(v.metatable);
      } else if (v instanceof LuaClosure) {
        for (const cell of v.upvalues) {
          if (!cells.has(cell)) {
            cells.set(cell, cell.value);
            visit(cell.value);
          }
        }
      }
    };
    const frames = this.frames.map((f) => {
      for (const cell of f.regs) {
        if (!cells.has(cell)) {
          cells.set(cell, cell.value);
          visit(cell.value);
        }
      }
      for (const v of f.stack) visit(v);
      visit(f.closure);
      return {
        closure: f.closure,
        proto: f.proto,
        pc: f.pc,
        regs: [...f.regs],
        stack: [...f.stack],
        want: f.want,
        tbc: (f.tbc || []).map((e) => ({ slot: e.slot, cell: e.cell, err: e.err })),
      };
    });
    for (const [k, v] of this.globals.entries) { visit(k); visit(v); }
    return {
      frames,
      globalEntries: new Map(this.globals.entries),
      tables,
      cells,
      steps: this.steps,
      done: this.done,
      results: [...this.results],
      result: this.result,
    };
  }

  restore(snap) {
    for (const [table, saved] of snap.tables) {
      table.entries.clear();
      for (const [k, v] of saved.entries) table.entries.set(k, v);
      table.metatable = saved.metatable;
    }
    for (const [cell, value] of snap.cells) cell.value = value;
    this.globals.entries.clear();
    for (const [k, v] of snap.globalEntries) this.globals.entries.set(k, v);
    this.frames = snap.frames.map((f) => ({
      closure: f.closure,
      proto: f.proto,
      pc: f.pc,
      regs: [...f.regs],
      stack: [...f.stack],
      want: f.want,
      tbc: (f.tbc || []).map((e) => ({ slot: e.slot, cell: e.cell, err: e.err })),
    }));
    this.steps = snap.steps;
    this.done = snap.done;
    this.results = [...snap.results];
    this.result = snap.result;
  }

  /** Rewind `n` executed instructions. Returns false when there is nothing to undo. */
  rewind(n = 1) {
    if (this.maxHistory === 0) throw new Error('history is disabled (maxHistory: 0)');
    if (!Number.isInteger(n) || n < 1) throw new Error('rewind(n) needs a positive integer');
    const take = Math.min(n, this.history.length);
    if (take === 0) return false;
    const snap = this.history[this.history.length - take];
    this.history.length -= take;
    this.restore(snap);
    if (this.traceBuf.length) this.traceBuf = this.traceBuf.filter((e) => e.steps <= this.steps);
    for (const name of this.watchedGlobals.keys()) {
      this.watchedGlobals.set(name, this.globals.entries.get(name) ?? null);
    }
    return true;
  }

  /* --------------------------------------------------------- coroutines */

  /** Start or continue `co`; returns [true, ...values] or [false, err]. */
  closeThread(co) {
    if (co.status === 'running' || co.status === 'normal') throw new LuaRuntimeError('cannot close a running coroutine');
    if (co.status === 'dead') {
      if (co.error !== undefined && co.error !== null) return [false, String(co.error).replace(/ \(line \d+\)$/, '')];
      return [true];
    }
    // suspended: run pending __close in reverse order over its frames
    let err = co.error !== undefined ? co.error : null;
    const saved = { frames: this.frames, active: this.activeThreads, done: this.done, results: this.results, result: this.result };
    const frames = co.frames || [];
    try {
      this.frames = frames;
      for (let fi = frames.length - 1; fi >= 0; fi -= 1) {
        const fr = frames[fi];
        if (!fr || !fr.tbc) continue;
        while (fr.tbc.length) {
          const e = fr.tbc.pop();
          const v = e.cell ? e.cell.value : null;
          if (v !== null && v !== undefined && v !== false) {
            const h = this.getMeta(v, '__close');
            if (h) {
              try { this.callSync(h, [v, err]); } catch (ce) {
                if (ce instanceof LuaRuntimeError) err = String(ce.message).replace(/ \(line \d+\)$/, '');
              }
            }
          }
        }
      }
    } finally {
      this.frames = saved.frames;
      this.activeThreads = saved.active;
      this.done = saved.done;
      this.results = saved.results;
      this.result = saved.result;
    }
    co.status = 'dead';
    co.frames = null;
    co.yieldFrame = null;
    co.error = err;
    return err === null ? [true] : [false, err];
  }

  resumeThread(co, args) {
    if (co.status === 'dead') return [false, 'cannot resume dead coroutine'];
    if (co.status === 'running') return [false, 'cannot resume non-suspended coroutine'];
    if (co.status === 'normal') return [false, 'cannot resume non-suspended coroutine'];

    const outer = {
      frames: this.frames, done: this.done, results: this.results, result: this.result,
    };
    if (co.frames === null) {
      const fn = co.fn;
      if (fn instanceof LuaNative) {
        try {
          const res = fn.fn(this, args);
          const values = res instanceof Multi ? res.values : [res === undefined ? null : res];
          co.status = 'dead';
          return [true, ...values];
        } catch (e) {
          if (e instanceof LuaRuntimeError) { co.status = 'dead'; return [false, e.message]; }
          throw e;
        }
      }
      if (!(fn instanceof LuaClosure)) {
        co.status = 'dead';
        return [false, `attempt to call a ${this.typeName(fn)} value`];
      }
      co.frames = [this.makeFrame(fn, args)];
    } else if (co.yieldFrame !== null) {
      // deliver the resume arguments as the results of the yield call
      this.pushResults(co.yieldFrame, args, co.yieldWant);
      co.yieldFrame = null;
      co.yieldWant = 0;
    }

    co.status = 'running';
    this.activeThreads.push(co);
    this.frames = co.frames;
    this.done = false;
    this.results = [];
    this.result = null;
    this.coroutineDepth += 1;
    try {
      while (!this.done) {
        this.step();
        if (this.yielded) break;
      }
      if (this.yielded) {
        const y = this.yielded;
        this.yielded = null;
        co.frames = this.frames;
        co.status = 'suspended';
        co.yieldFrame = y.frame;
        co.yieldWant = y.want;
        return [true, ...y.values];
      }
      co.status = 'dead';
      co.results = this.results;
      co.frames = null;
      return [true, ...this.results];
    } catch (e) {
      if (e instanceof LuaRuntimeError) {
        co.status = 'dead';
        co.error = e.message;
        co.frames = null;
        co.yieldFrame = null;
        return [false, e.message];
      }
      throw e;
    } finally {
      this.coroutineDepth -= 1;
      this.activeThreads.pop();
      this.frames = outer.frames;
      this.done = outer.done;
      this.results = outer.results;
      this.result = outer.result;
    }
  }
}

/* ------------------------------------------------------------- builtins */

function installBuiltins(vm) {
  const set = (name, fn) => vm.globals.entries.set(name, new LuaNative(name, fn));

  set('print', (self, args) => {
    self.output.push(args.map((v) => self.tostring(v)).join('\t'));
    return null;
  });
  set('type', (self, args) => luaType(args[0]));
  set('tostring', (self, args) => self.tostring(args[0] === undefined ? null : args[0]));
  set('tonumber', (self, args) => {
    const v = args[0];
    if (typeof v === 'bigint' || typeof v === 'number') return v;
    if (typeof v !== 'string') return null;
    const base = args[1];
    const text = v.trim();
    if (base !== undefined && base !== null) {
      const b = Number(base);
      if (!Number.isInteger(b) || b < 2 || b > 36) throw new LuaRuntimeError('bad argument #2 to tonumber (base out of range)');
      if (!/^[+-]?[0-9a-zA-Z]+$/.test(text)) return null;
      const negative = text.startsWith('-');
      const digits = text.replace(/^[+-]/, '');
      let n = 0n;
      for (const ch of digits) {
        const d = parseInt(ch, 36);
        if (Number.isNaN(d) || d >= b) return null;
        n = n * BigInt(b) + BigInt(d);
      }
      return wrap(negative ? -n : n);
    }
    if (/^[+-]?0[xX][0-9a-fA-F]+$/.test(text)) return wrap(BigInt(text));
    if (/^[+-]?\d+$/.test(text)) {
      const n = BigInt(text);
      if (n >= INT64_MIN && n <= INT64_MAX) return n;
      return Number(text);
    }
    if (/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(text)) return Number(text);
    return null;
  });
  set('error', (self, args) => {
    const value = args[0] === undefined ? null : args[0];
    const message = typeof value === 'string' ? value : formatValue(value);
    throw new LuaRuntimeError(message, { value });
  });
  set('assert', (self, args) => {
    if (args.length === 0 || !truthy(args[0])) {
      const value = args.length > 1 ? args[1] : 'assertion failed!';
      const message = typeof value === 'string' ? value : formatValue(value);
      throw new LuaRuntimeError(message, { value });
    }
    return args[0];
  });
  set('pcall', (self, args) => {
    const [fn, ...rest] = args;
    const base = self.frames.length;
    try {
      const value = self.callSync(fn, rest);
      return multi(true, value === undefined ? null : value);
    } catch (e) {
      if (e instanceof LuaRuntimeError) {
        const rawMsg = String(e.message).replace(/ \(line \d+\)$/, '');
        const chained = self.closeUpTo(base, rawMsg);
        self.frames.length = Math.min(self.frames.length, base);
        const returned = chained !== rawMsg ? chained : (e.luaValue !== undefined ? e.luaValue : e.message);
        return multi(false, returned);
      }
      throw e;
    }
  });
  set('setmetatable', (self, args) => {
    const t = args[0];
    if (!(t instanceof LuaTable)) throw new LuaRuntimeError('bad argument #1 to setmetatable (table expected)');
    const mt = args[1] === undefined ? null : args[1];
    if (mt !== null && !(mt instanceof LuaTable)) throw new LuaRuntimeError('bad argument #2 to setmetatable (nil or table expected)');
    t.metatable = mt;
    if (mt && (mt.entries.get('__gc') instanceof LuaClosure || mt.entries.get('__gc') instanceof LuaNative)) {
      self.finalizables.add(t);
    }
    return t;
  });
  set('getmetatable', (self, args) => {
    const t = args[0];
    if (!(t instanceof LuaTable)) return null;
    return t.metatable ?? null;
  });
  set('rawget', (self, args) => {
    const t = args[0];
    if (!(t instanceof LuaTable)) throw new LuaRuntimeError('bad argument #1 to rawget (table expected)');
    const k = self.normalizeKey(args[1] === undefined ? null : args[1]);
    return t.entries.has(k) ? t.entries.get(k) : null;
  });
  set('rawset', (self, args) => {
    const t = args[0];
    if (!(t instanceof LuaTable)) throw new LuaRuntimeError('bad argument #1 to rawset (table expected)');
    const k = self.normalizeKey(args[1] === undefined ? null : args[1]);
    const v = args[2] === undefined ? null : args[2];
    if (v === null) t.entries.delete(k);
    else t.entries.set(k, v);
    return t;
  });
}
