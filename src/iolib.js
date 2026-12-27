// Slice #8: a small `io` subset and a minimal `debug` surface.
// io.write/io.read use the VM's output buffer and an optional `stdin` string
// passed to createVM; io.open/io.lines work on real files (the tests use a
// temp file and delete it). debug.traceback/getinfo read the VM's frame list.

import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { LuaTable, LuaFile, LuaClosure, LuaNative, LuaThread, LuaRuntimeError, multi, luaType } from './values.js';

function argError(n, name, message) {
  return new LuaRuntimeError(`bad argument #${n} to '${name}' (${message})`);
}

function checkString(args, i, name) {
  const v = args[i];
  if (typeof v === 'string') return v;
  if (typeof v === 'bigint' || typeof v === 'number') return String(v);
  throw argError(i + 1, name, 'string expected, got ' + luaType(v));
}

function checkInt(args, i, name, def) {
  const v = args[i];
  if (v === undefined || v === null) {
    if (def !== undefined) return def;
    throw argError(i + 1, name, 'number expected, got nil');
  }
  const n = typeof v === 'bigint' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw argError(i + 1, name, 'number expected');
  return Math.trunc(n);
}

const isTruthy = (v) => v !== null && v !== undefined && v !== false;

/* ------------------------------------------------------- read helpers */

// One shared reader over a string buffer with a cursor. Lua formats:
// "l"/"*l" line, "L"/"*L" line with newline, "a"/"*a" rest, "n"/"*n" number,
// a number = that many bytes.
function makeReader(buf) {
  let pos = 0;
  const readLine = (keep) => {
    if (pos >= buf.length) return null;
    const nl = buf.indexOf('\n', pos);
    if (nl < 0) {
      const line = buf.slice(pos);
      pos = buf.length;
      return line;
    }
    const line = buf.slice(pos, keep ? nl + 1 : nl);
    pos = nl + 1;
    return line;
  };
  const readAll = () => {
    if (pos >= buf.length) return '';
    const rest = buf.slice(pos);
    pos = buf.length;
    return rest;
  };
  const readNumber = () => {
    const m = /^[ \t\r\n]*([+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?)/.exec(buf.slice(pos));
    if (!m) return null;
    pos += m[0].length;
    return Number(m[1]);
  };
  const readN = (n) => {
    if (n <= 0) return '';
    if (pos >= buf.length) return null;
    const out = buf.slice(pos, pos + n);
    pos += out.length;
    return out;
  };
  return { readLine, readAll, readNumber, readN, get pos() { return pos; } };
}

function readWith(reader, args, name) {
  const fmt = args[0];
  if (fmt === undefined || fmt === null) return reader.readLine(false);
  if (typeof fmt === 'bigint' || typeof fmt === 'number') return reader.readN(Number(fmt));
  const f = checkString(args, 0, name).replace(/^\*/, '');
  if (f === 'l') return reader.readLine(false);
  if (f === 'L') return reader.readLine(true);
  if (f === 'a') return reader.readAll();
  if (f === 'n') return reader.readNumber();
  throw argError(1, name, `invalid format '${fmt}'`);
}

/* ---------------------------------------------------------- file object */

function makeFile(vm, handle) {
  const t = new LuaFile();
  const methods = new LuaTable();
  const def = (name, fn) => methods.entries.set(name, new LuaNative(name, fn));

  // method calls arrive as (vm, [fileTable, ...args])
  def('read', (self, args) => {
    if (handle.closed) throw new LuaRuntimeError('attempt to use a closed file');
    return readWith(handle.reader, args.slice(1), 'read');
  });
  def('write', (self, args) => {
    if (handle.closed) throw new LuaRuntimeError('attempt to use a closed file');
    const text = args.slice(1).map((v) => vm.tostring(v)).join('');
    handle.write(text);
    return args[0];
  });
  def('close', (self, args) => {
    let out = true;
    if (!handle.closed) { out = handle.close(); handle.closed = true; }
    return out === undefined ? true : out;
  });
  def('lines', (self, args) => {
    const iter = new LuaNative('lines_iter', () => {
      if (handle.closed) throw new LuaRuntimeError('attempt to use a closed file');
      const line = handle.reader.readLine(false);
      return line === null ? multi() : line;
    });
    return iter;
  });
  def('flush', (self, args) => true);
  def('seek', (self, args) => {
    if (handle.closed) throw new LuaRuntimeError('attempt to use a closed file');
    if (!handle.seek) throw argError(1, 'seek', 'file is not seekable');
    return handle.seek(args[1], args[2]);
  });

  const mt = new LuaTable();
  mt.entries.set('__index', methods);
  t.metatable = mt;
  t.entries.set('__handle', handle);
  return t;
}

/* --------------------------------------------------------------- io lib */

export function installIoLibrary(vm) {
  const lib = new LuaTable();
  const def = (name, fn) => lib.entries.set(name, new LuaNative(name, fn));

  // stdout-like object for io.write / io.stdout
  const stdout = makeFile(vm, {
    reader: makeReader(''),
    write: (text) => { vm.output.push(text); },
    close: () => {},
    closed: false,
  });

  def('write', (self, args) => {
    for (const v of args) {
      if (typeof v === 'string') vm.output.push(v);
      else if (typeof v === 'bigint' || typeof v === 'number') vm.output.push(vm.tostring(v));
      else throw argError(1, 'write', 'string expected, got ' + luaType(v));
    }
    return stdout;
  });

  def('read', (self, args) => {
    const reader = makeReader(vm.stdin.slice(vm.stdinPos));
    const out = readWith(reader, args, 'read');
    vm.stdinPos += reader.pos;
    return out;
  });

  def('open', (self, args) => {
    const path = checkString(args, 0, 'open');
    const mode = args[1] === undefined || args[1] === null ? 'r' : checkString(args, 1, 'open');
    try {
      if (mode === 'r' || mode === 'rb') {
        const content = fs.readFileSync(path, 'utf8');
        const handle = {
          reader: makeReader(content),
          write: () => { throw new LuaRuntimeError('file is not writable'); },
          close: () => {}, closed: false,
        };
        return makeFile(vm, handle);
      }
      if (mode === 'w' || mode === 'wb' || mode === 'a' || mode === 'ab') {
        if (mode.startsWith('w')) fs.writeFileSync(path, '');
        const handle = {
          reader: makeReader(''),
          write: (text) => { fs.appendFileSync(path, text); },
          close: () => {}, closed: false,
        };
        return makeFile(vm, handle);
      }
      return multi(null, `invalid mode '${mode}'`);
    } catch (e) {
      return multi(null, e.code ? `${e.code}: ${e.message}` : String(e.message || e));
    }
  });

  def('popen', (self, args) => {
    const cmd = args[0] === undefined || args[0] === null ? null : (typeof args[0] === 'string' ? args[0] : null);
    if (cmd === null) throw argError(1, 'io.popen', 'string expected, got ' + luaType(args[0]));
    const modeRaw = args[1] === undefined || args[1] === null ? 'r' : args[1];
    const mode = typeof modeRaw === 'string' ? modeRaw.replace(/^\*/, '') : String(modeRaw);
    if (!['r', 'w'].includes(mode)) throw argError(2, 'io.popen', 'invalid mode');
    if (mode === 'r') {
      const res = spawnSync('/bin/sh', ['-c', cmd], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      const handle = {
        reader: makeReader(res.stdout || ''),
        write: () => { throw new LuaRuntimeError('file is not writable'); },
        close: () => {
          const status = res.status;
          if (status === 0) return multi(true, 'exit', 0n);
          return multi(null, 'exit', BigInt(status === null ? 1 : status));
        },
        closed: false,
      };
      return makeFile(vm, handle);
    }
    // write mode: buffer input, run the command on close
    let buf = '';
    const handle = {
      reader: makeReader(''),
      write: (text) => { buf += text; },
      close: () => {
        const res = spawnSync('/bin/sh', ['-c', cmd], { input: buf, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
        const status = res.status;
        if (status === 0) return multi(true, 'exit', 0n);
        return multi(null, 'exit', BigInt(status === null ? 1 : status));
      },
      closed: false,
    };
    return makeFile(vm, handle);
  });

  def('tmpfile', (self, args) => {
    const state = { data: '', pos: 0 };
    const handle = {
      reader: {
        readLine: (keep) => {
          if (state.pos >= state.data.length) return null;
          const nl = state.data.indexOf('\n', state.pos);
          if (nl < 0) { const line = state.data.slice(state.pos); state.pos = state.data.length; return line; }
          const line = state.data.slice(state.pos, keep ? nl + 1 : nl);
          state.pos = nl + 1;
          return line;
        },
        readAll: () => {
          if (state.pos >= state.data.length) return '';
          const rest = state.data.slice(state.pos);
          state.pos = state.data.length;
          return rest;
        },
        readNumber: () => {
          const m = /^[ \t\r\n]*([+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?)/.exec(state.data.slice(state.pos));
          if (!m) return null;
          state.pos += m[0].length;
          return Number(m[1]);
        },
        readN: (n) => {
          if (n <= 0) return '';
          if (state.pos >= state.data.length) return null;
          const out = state.data.slice(state.pos, state.pos + n);
          state.pos += out.length;
          return out;
        },
        get pos() { return state.pos; },
      },
      write: (text) => { state.data += text; state.pos = state.data.length; },
      close: () => true,
      closed: false,
      seek: (whence, offset) => {
        const w = whence === undefined || whence === null ? 'cur' : String(whence);
        let off = 0;
        if (offset !== undefined && offset !== null) {
          if (typeof offset === 'bigint') off = Number(offset);
          else if (typeof offset === 'number' && Number.isFinite(offset)) off = offset;
          else if (typeof offset === 'string' && offset.trim() !== '' && Number.isFinite(Number(offset))) off = Number(offset);
          else throw argError(2, 'seek', 'number expected, got ' + luaType(offset));
        }
        let base;
        if (w === 'set') base = 0;
        else if (w === 'cur') base = state.pos;
        else if (w === 'end') base = state.data.length;
        else throw argError(1, 'seek', `invalid option '${w}'`);
        const next = base + off;
        if (next < 0) return multi(null);
        state.pos = Math.min(next, state.data.length);
        return BigInt(state.pos);
      },
    };
    return makeFile(vm, handle);
  });

  def('lines', (self, args) => {
    const path = checkString(args, 0, 'lines');
    let content;
    try { content = fs.readFileSync(path, 'utf8'); } catch (e) {
      throw new LuaRuntimeError(`cannot open file '${path}' (${e.code || e.message})`);
    }
    const reader = makeReader(content);
    return new LuaNative('lines_iter', () => {
      const line = reader.readLine(false);
      return line === null ? multi() : line;
    });
  });

  def('close', (self, args) => {
    const f = args[0];
    if (f === undefined || f === null) return true;
    const handle = f instanceof LuaTable ? f.entries.get('__handle') : null;
    if (!handle) throw argError(1, 'close', 'file expected');
    if (!handle.closed) { handle.close(); handle.closed = true; }
    return true;
  });

  lib.entries.set('stdout', stdout);
  vm.globals.entries.set('io', lib);
  return lib;
}

/* ------------------------------------------------------------- debug */

export function installDebugLibrary(vm) {
  const lib = new LuaTable();
  const def = (name, fn) => lib.entries.set(name, new LuaNative(name, fn));

  const frameInfo = (frame) => {
    const proto = frame.proto;
    const name = proto.name || null;
    const isChunk = !name || name === '<chunk>';
    const source = isChunk ? '=? ' : `@${name}`;
    const shortSrc = isChunk ? '[string "..."]' : name;
    return {
      source,
      short_src: shortSrc,
      what: isChunk ? 'main' : 'Lua',
      name: isChunk ? null : name,
      currentline: frame.pc > 0 && proto.code[frame.pc - 1] ? proto.code[frame.pc - 1].line : -1,
      linedefined: proto.code.length ? proto.code[0].line : 0,
      lastlinedefined: proto.code.length ? proto.code[proto.code.length - 1].line : 0,
      func: frame.closure,
      frame,
    };
  };

  def('traceback', (self, args) => {
    const msg = args[0] === undefined || args[0] === null ? '' : vm.tostring(args[0]);
    const lines = [];
    for (let i = vm.frames.length - 1; i >= 0; i -= 1) {
      const info = frameInfo(vm.frames[i]);
      const label = info.name || (info.what === 'main' ? 'main chunk' : 'anonymous');
      lines.push(`\t${info.short_src}:${info.currentline}: in ${label}`);
    }
    const body = lines.join('\n');
    if (msg) return `${msg}\nstack traceback:\n${body}`;
    return `stack traceback:\n${body}`;
  });

  def('getinfo', (self, args) => {
    const a = args[0];
    const t = new LuaTable();
    if (typeof a === 'bigint' || typeof a === 'number') {
      const level = Number(a);
      const idx = vm.frames.length - 1 - (level - 1);
      if (idx < 0 || idx >= vm.frames.length) return multi(null);
      const info = frameInfo(vm.frames[idx]);
      t.entries.set('source', info.source);
      t.entries.set('short_src', info.short_src);
      t.entries.set('what', info.what);
      t.entries.set('currentline', BigInt(info.currentline));
      t.entries.set('name', info.name);
      t.entries.set('linedefined', BigInt(info.linedefined));
      t.entries.set('lastlinedefined', BigInt(info.lastlinedefined));
      t.entries.set('func', info.func);
      t.entries.set('nparams', BigInt(info.frame.proto.params.length));
      t.entries.set('isvararg', !!info.frame.proto.isVararg);
      t.entries.set('nups', BigInt(info.frame.closure.upvalues ? info.frame.closure.upvalues.length : 0));
      return t;
    }
    // function argument: info about the function itself, no current line
    const fn = a;
    if (fn && fn.proto) {
      const proto = fn.proto;
      const name = proto.name || null;
      const isChunk = !name || name === '<chunk>';
      t.entries.set('source', isChunk ? '=? ' : `@${name}`);
      t.entries.set('short_src', isChunk ? '[string "..."]' : name);
      t.entries.set('what', isChunk ? 'main' : 'Lua');
      t.entries.set('name', isChunk ? null : name);
      t.entries.set('currentline', -1n);
      t.entries.set('linedefined', BigInt(proto.code.length ? proto.code[0].line : 0));
      t.entries.set('lastlinedefined', BigInt(proto.code.length ? proto.code[proto.code.length - 1].line : 0));
      t.entries.set('func', fn);
      t.entries.set('nparams', BigInt(proto.params.length));
      t.entries.set('isvararg', !!proto.isVararg);
      t.entries.set('nups', BigInt(closureUpvalueCount(fn)));
      return t;
    }
    if (fn && fn.fn) {
      t.entries.set('source', '=[C]');
      t.entries.set('short_src', '[C]');
      t.entries.set('what', 'C');
      t.entries.set('name', fn.name || null);
      t.entries.set('currentline', -1n);
      t.entries.set('func', fn);
      t.entries.set('nparams', 0n);
      t.entries.set('isvararg', false);
      t.entries.set('nups', 0n);
      return t;
    }
    throw argError(1, 'getinfo', 'function or level expected');
  });

  // ---- debug.sethook / debug.gethook (slice #34) ----
  def('sethook', (self, args) => {
    const fn = args[0];
    if (fn === null || fn === undefined) {
      self.hookFn = null; self.hookMask = ''; self.hookCount = 0; self.inHook = false;
      return multi();
    }
    if (!(fn instanceof LuaClosure || fn instanceof LuaNative)) throw argError(1, 'sethook', 'function expected');
    const mask = args[1] === undefined || args[1] === null ? '' : String(args[1]);
    const count = args[2] === undefined || args[2] === null ? 0 : Number(args[2]);
    self.hookFn = fn;
    self.hookMask = mask + (count > 0 ? 'c' : '');
    self.hookCount = count;
    self.hookCounter = 0;
    self.inHook = false;
    return multi();
  });

  def('gethook', (self, args) => {
    if (!self.hookFn) return multi();
    return multi(self.hookFn, self.hookMask, BigInt(self.hookCount));
  });

  // ---- debug.getlocal / debug.setlocal (slice #21) ----
  const closureUpvalueCount = (fn) => (fn && fn.proto && Array.isArray(fn.proto.upvalues) ? fn.proto.upvalues.length : 0);
  const localSlots = (frame) => {
    const out = [];
    const names = frame.proto.slotNames || [];
    for (let i = 0; i < names.length; i += 1) {
      if (names[i] !== undefined && names[i] !== null) out.push({ slot: i, name: names[i] });
    }
    return out;
  };
  const frameAtLevel = (level, fname) => {
    const lvl = Number(level);
    if (lvl < 0) throw argError(1, fname, 'level out of range');
    if (lvl === 0) return null; // C function itself: handled by callers
    const idx = vm.frames.length - lvl;
    if (idx < 0 || idx >= vm.frames.length) throw argError(1, fname, 'level out of range');
    return vm.frames[idx];
  };
  const getLocalAt = (frame, index, fname) => {
    const n = Number(index);
    if (n === 0) return multi(null, null);
    if (n < 0) {
      const va = frame.varargs || [];
      const i = -n - 1;
      if (i < 0 || i >= va.length) return multi(null);
      return multi('(vararg)', va[i]);
    }
    const slots = localSlots(frame);
    if (n > slots.length) return multi(null);
    const { slot, name } = slots[n - 1];
    return multi(name, frame.regs[slot] ? frame.regs[slot].value : null);
  };

  def('getlocal', (self, args) => {
    const target = args[0];
    let index = args[1];
    if (target instanceof LuaThread) {
      if (args[2] === undefined) throw argError(3, 'getlocal', 'number expected, got no value');
      const lvl = Number(args[1]);
      index = args[2];
      if (!target.frames || target.frames.length < lvl || lvl < 1) throw argError(3, 'getlocal', 'level out of range');
      return getLocalAt(target.frames[target.frames.length - lvl], index, 'getlocal');
    }
    if (typeof target === 'bigint' || typeof target === 'number') {
      const lvl = Number(target);
      if (lvl === 0) {
        // PUC reports a C temporary for the native function's own frame
        return Number(index) === 1 ? multi('(C temporary)', true) : multi(null);
      }
      const frame = frameAtLevel(target, 'getlocal');
      return getLocalAt(frame, index, 'getlocal');
    }
    if (target && target.proto) {
      const n = Number(index);
      const params = target.proto.params || [];
      if (n >= 1 && n <= params.length) return multi(params[n - 1], null);
      const names = target.proto.slotNames || [];
      const slots = [];
      for (let i = 0; i < names.length; i += 1) if (names[i] !== undefined && names[i] !== null) slots.push(names[i]);
      if (n > 0 && n <= slots.length) return multi(slots[n - 1], null);
      return multi(null);
    }
    throw argError(1, 'getlocal', 'function or level expected');
  });

  const upvalueCells = (fn) => {
    if (!fn) return null;
    if (fn.upvalues && Array.isArray(fn.upvalues)) return fn.upvalues;
    return null;
  };
  const upvalueName = (fn, i) => {
    const names = fn && fn.proto && Array.isArray(fn.proto.upvalues) ? fn.proto.upvalues : [];
    return names[i] ? names[i].name : null;
  };

  def('getupvalue', (self, args) => {
    const fn = args[0];
    const index = Number(args[1]);
    const cells = upvalueCells(fn);
    if (!cells) return multi();
    if (!Number.isFinite(index) || index < 1 || index > cells.length) return multi();
    const cell = cells[index - 1];
    const name = upvalueName(fn, index - 1);
    return multi(name === undefined ? null : name, cell && cell.value !== undefined ? cell.value : null);
  });

  def('setupvalue', (self, args) => {
    const fn = args[0];
    const index = Number(args[1]);
    const value = args[2] === undefined ? null : args[2];
    const cells = upvalueCells(fn);
    if (!cells) return multi();
    if (!Number.isFinite(index) || index < 1 || index > cells.length) return multi();
    cells[index - 1].value = value;
    const name = upvalueName(fn, index - 1);
    return multi(name === undefined ? null : name);
  });

  def('upvalueid', (self, args) => {
    const fn = args[0];
    const index = Number(args[1]);
    const cells = upvalueCells(fn);
    if (!cells || !Number.isFinite(index) || index < 1 || index > cells.length) return multi();
    return cells[index - 1];
  });

  def('upvaluejoin', (self, args) => {
    const f1 = args[0];
    const n1 = Number(args[1]);
    const f2 = args[2];
    const n2 = Number(args[3]);
    const c1 = upvalueCells(f1);
    const c2 = upvalueCells(f2);
    if (!c1 || !Number.isFinite(n1) || n1 < 1 || n1 > c1.length) throw argError(2, 'upvaluejoin', 'invalid upvalue index');
    if (!c2 || !Number.isFinite(n2) || n2 < 1 || n2 > c2.length) throw argError(4, 'upvaluejoin', 'invalid upvalue index');
    f1.upvalues[n1 - 1] = c2[n2 - 1];
    return multi();
  });

  def('setlocal', (self, args) => {
    const lvl = Number(args[0]);
    const index = Number(args[1]);
    const value = args[2] === undefined ? null : args[2];
    if (lvl === 0) return null;
    const frame = frameAtLevel(args[0], 'setlocal');
    const n = index;
    if (n < 0) {
      const va = frame.varargs || (frame.varargs = []);
      const vi = -n - 1;
      while (va.length <= vi) va.push(null);
      va[vi] = value;
      return '(vararg)';
    }
    if (n === 0) return null;
    const slots = localSlots(frame);
    if (n > slots.length) return null;
    const { slot, name } = slots[n - 1];
    frame.regs[slot].value = value;
    return name;
  });

  vm.globals.entries.set('debug', lib);
  return lib;
}

export function installIoAndDebug(vm) {
  installIoLibrary(vm);
  installDebugLibrary(vm);
}
