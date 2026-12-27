// Slice #2: the `string` and `table` libraries, plus pairs/ipairs/next.
// Everything here is plain JS over the VM's existing value model (strings are
// JS strings, so byte offsets are UTF-8 byte offsets computed on demand).

import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { LuaTable, LuaClosure, LuaNative, LuaRuntimeError, LuaThread, Multi, multi, luaType } from './values.js';
import * as pat from './pattern.js';

/* ------------------------------------------------------------ helpers */

function argError(n, name, message) {
  return new LuaRuntimeError(`bad argument #${n} to '${name}' (${message})`);
}

function checkString(args, i, name) {
  const v = args[i];
  if (typeof v === 'string') return v;
  if (typeof v === 'bigint' || typeof v === 'number') return String(v);
  throw argError(i + 1, name, 'string expected, got ' + luaType(v));
}

function checkTable(args, i, name) {
  const v = args[i];
  if (v instanceof LuaTable) return v;
  throw argError(i + 1, name, 'table expected, got ' + luaType(v));
}

function checkNumber(args, i, name) {
  const v = args[i];
  if (typeof v === 'bigint' || typeof v === 'number') return v;
  throw argError(i + 1, name, 'number expected, got ' + luaType(v));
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

const isCont = (c) => c !== null && c !== undefined && c !== false;

/* --------------------------------------------------- string <-> bytes */

// Strings are JS strings, so indices and lengths are UTF-16 code units.
// char(0..255) and byte() round-trip for every code unit; non-BMP characters
// count as two units. Documented in the README limits.
function toBytes(s) {
  const out = new Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}

function fromBytes(bytes) {
  return String.fromCharCode(...bytes);
}

// 1-based Lua byte index → 0-based byte offset, clamped like Lua's posrelat.
function byteStart(i, len, name) {
  if (i === 0) return 0;
  if (i < 0) return Math.max(len + i, 0);
  return Math.min(i - 1, len);
}

/* --------------------------------------------------------- string lib */

export function installStringLibrary(vm) {
  const lib = new LuaTable();
  const def = (name, fn) => lib.entries.set(name, new LuaNative(name, fn));

  def('len', (self, args) => BigInt(toBytes(checkString(args, 0, 'len')).length));

  def('sub', (self, args) => {
    const s = checkString(args, 0, 'sub');
    const bytes = toBytes(s);
    const len = bytes.length;
    const i = checkInt(args, 1, 'sub');
    const j = checkInt(args, 2, 'sub', -1);
    const from = byteStart(i, len, 'sub');
    let to = j < 0 ? len + j : Math.min(j - 1, len - 1);
    if (from > to || from >= len) return '';
    to = Math.min(to, len - 1);
    return fromBytes(bytes.slice(from, to + 1));
  });

  def('upper', (self, args) => checkString(args, 0, 'upper').toUpperCase());
  def('lower', (self, args) => checkString(args, 0, 'lower').toLowerCase());

  def('rep', (self, args) => {
    const s = checkString(args, 0, 'rep');
    const n = checkInt(args, 1, 'rep');
    if (n <= 0) return '';
    const sep = args[2] === undefined ? '' : checkString(args, 2, 'rep');
    return Array.from({ length: n }, () => s).join(sep);
  });

  def('reverse', (self, args) => fromBytes(toBytes(checkString(args, 0, 'reverse')).reverse()));

  def('byte', (self, args) => {
    const bytes = toBytes(checkString(args, 0, 'byte'));
    const len = bytes.length;
    const i = checkInt(args, 1, 'byte', 1);
    const j = checkInt(args, 2, 'byte', i);
    const from = byteStart(i, len, 'byte');
    const to = Math.min(j < 0 ? len + j : j - 1, len - 1);
    const out = [];
    for (let k = from; k <= to; k += 1) out.push(BigInt(bytes[k]));
    if (out.length === 0) return multi();
    if (out.length === 1) return out[0];
    return multi(...out);
  });

  def('char', (self, args) => {
    const bytes = args.map((v, idx) => {
      const n = checkInt(args, idx, 'char');
      if (n < 0 || n > 255) throw argError(idx + 1, 'char', 'value out of range');
      return n;
    });
    return fromBytes(bytes);
  });

  def('format', (self, args) => {
    const fmt = checkString(args, 0, 'format');
    let out = '';
    let argi = 1;
    let i = 0;
    while (i < fmt.length) {
      const ch = fmt[i];
      if (ch !== '%') { out += ch; i += 1; continue; }
      if (fmt[i + 1] === '%') { out += '%'; i += 2; continue; }
      const m = /^%([-+ #0]*)(\d*)(?:\.(\d+))?([diouxXeEfFgGaAqsc])/.exec(fmt.slice(i));
      if (!m) throw new LuaRuntimeError(`invalid conversion '%${fmt.slice(i + 1, i + 2)}' to 'format'`);
      const [, flags, widthText, precisionText, conv] = m;
      const width = widthText ? Number(widthText) : 0;
      const precision = precisionText === undefined ? undefined : Number(precisionText);
      const hasMods = flags !== '' || widthText !== '' || precisionText !== undefined;
      if (conv === 'q' && hasMods) throw new LuaRuntimeError("specifier '%q' cannot have modifiers");
      if (argi >= args.length) throw argError(argi, 'format', 'no value');
      const v = args[argi];
      argi += 1;
      i += m[0].length;

      const num = () => {
        if (typeof v === 'bigint' || typeof v === 'number') return v;
        if (typeof v === 'string') {
          const n = Number(v);
          if (!Number.isNaN(n)) return n;
        }
        throw argError(argi, 'format', `number expected, got ${luaType(v)}`);
      };
      const int64 = () => {
        const n = num();
        if (typeof n === 'bigint') return n;
        if (Number.isInteger(n) && n >= -9223372036854775808 && n < 9223372036854775808) return BigInt(n);
        throw argError(argi, 'format', 'number has no integer representation');
      };

      switch (conv) {
        case 'd': case 'i': {
          let text = int64().toString();
          let sign = '';
          if (text.startsWith('-')) { sign = '-'; text = text.slice(1); }
          else if (flags.includes('+')) sign = '+';
          else if (flags.includes(' ')) sign = ' ';
          if (precision !== undefined) {
            if (precision === 0 && text === '0') text = '';
            text = text.padStart(precision, '0');
          }
          out += padNumber(sign, text, flags, width);
          break;
        }
        case 'u': {
          const text = BigInt.asUintN(64, int64()).toString();
          out += padNumber('', precision !== undefined ? text.padStart(precision, '0') : text, flags, width);
          break;
        }
        case 'o': {
          let text = BigInt.asUintN(64, int64()).toString(8);
          if (precision !== undefined) text = text.padStart(precision, '0');
          if (flags.includes('#') && text !== '0' && !text.startsWith('0')) text = '0' + text;
          out += padNumber('', text, flags, width);
          break;
        }
        case 'x': case 'X': {
          let text = BigInt.asUintN(64, int64()).toString(16);
          if (conv === 'X') text = text.toUpperCase();
          if (precision !== undefined) text = text.padStart(precision, '0');
          let prefix = '';
          if (flags.includes('#') && text !== '0') prefix = conv === 'X' ? '0X' : '0x';
          out += padNumber(prefix, text, flags, width);
          break;
        }
        case 'c': {
          const n = int64();
          out += padNumber('', String.fromCharCode(Number(BigInt.asUintN(8, n))), flags, width);
          break;
        }
        case 's': {
          let text = v === null || v === undefined ? 'nil' : vm.tostring(v);
          if (precision !== undefined) text = text.slice(0, precision);
          out += pad(text, flags, width);
          break;
        }
        case 'q': {
          out += formatQ(v, vm);
          break;
        }
        default: {
          // %f %F %e %E %g %G %a %A
          const n = num();
          const isFloat = typeof n === 'number';
          const x = isFloat ? n : Number(n);
          const sign = x < 0 || Object.is(x, -0) ? '-' : (flags.includes('+') ? '+' : (flags.includes(' ') ? ' ' : ''));
          const ax = Math.abs(x);
          const prec = precision === undefined ? 6 : precision;
          let body;
          if (conv === 'f' || conv === 'F') {
            body = isFinite(ax) ? ax.toFixed(prec) : (isNaN(ax) ? 'nan' : 'inf');
            if (flags.includes('#') && !body.includes('.') && isFinite(ax)) body += '.';
          } else if (conv === 'e' || conv === 'E') {
            body = isFinite(ax) ? expForm(ax, prec) : (isNaN(ax) ? 'nan' : 'inf');
            if (conv === 'E') body = body.toUpperCase();
            if (flags.includes('#') && !body.includes('.') && isFinite(ax)) body = body.replace(/e/i, '.e');
          } else if (conv === 'g' || conv === 'G') {
            body = isFinite(ax) ? gForm(ax, prec, flags.includes('#')) : (isNaN(ax) ? 'nan' : 'inf');
            if (conv === 'G') body = body.toUpperCase();
          } else {
            body = isFinite(ax) ? hexFloat(ax, precision) : (isNaN(ax) ? 'nan' : 'inf');
            if (conv === 'A') body = body.toUpperCase();
            if (isFinite(ax) && flags.includes('#')) body = body.replace('p', '.p').replace('0x0.p', '0x0.p');
          }
          if (!isFinite(ax)) { body = isNaN(ax) ? (conv === 'E' || conv === 'G' || conv === 'A' ? 'NAN' : 'nan') : (conv === 'E' || conv === 'G' || conv === 'A' ? 'INF' : 'inf'); }
          const upper = conv === 'E' || conv === 'G' || conv === 'A' || conv === 'F';
          if (upper) body = body.toUpperCase();
          if (isFinite(ax)) {
            out += padNumber(sign, body, flags, width);
          } else {
            const text = (sign === '-' ? '-' : sign) + body;
            out += pad(text, flags, width);
          }
        }
      }
    }
    return out;
  });

  const patternErr = (e) => {
    if (e instanceof pat.LuaPatternError) throw new LuaRuntimeError(`malformed pattern (${e.message})`);
    throw e;
  };

  def('find', (self, args) => {
    const s = checkString(args, 0, 'find');
    const p = checkString(args, 1, 'find');
    const init = checkInt(args, 2, 'find', 1);
    const plain = args[3] !== undefined && args[3] !== null && isCont(args[3]);
    let m;
    try { m = pat.find(s, p, init, plain); } catch (e) { patternErr(e); }
    if (!m) return multi();
    const caps = pat.captureValues(s, m);
    return multi(BigInt(m.start + 1), BigInt(m.end), ...caps);
  });

  def('match', (self, args) => {
    const s = checkString(args, 0, 'match');
    const p = checkString(args, 1, 'match');
    const init = checkInt(args, 2, 'match', 1);
    let m;
    try { m = pat.find(s, p, init, false); } catch (e) { patternErr(e); }
    if (!m) return multi();
    if (m.captures.length === 0) return s.slice(m.start, m.end);
    return multi(...pat.captureValues(s, m));
  });

  def('gmatch', (self, args) => {
    const s = checkString(args, 0, 'gmatch');
    const p = checkString(args, 1, 'gmatch');
    let pos = 0;
    let lastmatch = -1;
    const anchored = p.startsWith('^');
    const iter = new LuaNative('gmatch_iter', () => {
      while (pos <= s.length) {
        if (anchored) return multi();
        let r;
        try { r = pat.nextMatch(s, p, pos); } catch (e) { patternErr(e); }
        if (!r) return multi();
        const m = r.m;
        if (m.end <= lastmatch) { pos = m.start + 1; continue; }
        lastmatch = m.end;
        pos = m.end;
        if (m.captures.length === 0) return s.slice(m.start, m.end);
        return multi(...pat.captureValues(s, m));
      }
      return multi();
    });
    return iter;
  });

  def('gsub', (self, args) => {
    const s = checkString(args, 0, 'gsub');
    const p = checkString(args, 1, 'gsub');
    const repl = args[2];
    const maxN = args[3] === undefined ? Infinity : checkInt(args, 3, 'gsub');
    const apply = (m, caps) => {
      let value;
      if (typeof repl === 'string' || typeof repl === 'bigint' || typeof repl === 'number') {
        value = expandReplacement(String(repl), s, m);
      } else if (repl instanceof LuaTable) {
        const key = caps.length ? caps[0] : s.slice(m.start, m.end);
        const got = self.getTable(repl, key);
        value = got === null || got === undefined || got === false ? s.slice(m.start, m.end) : self.tostring(got);
      } else if (repl instanceof LuaClosure || repl instanceof LuaNative) {
        const got = self.callSync(repl, m.captures.length ? caps : [s.slice(m.start, m.end)]);
        value = got === null || got === undefined || got === false ? s.slice(m.start, m.end) : self.tostring(got);
      } else {
        throw argError(3, 'gsub', 'string/function/table expected, got ' + luaType(repl));
      }
      return value;
    };
    let out = '';
    let pos = 0;
    let lastmatch = -1;
    let count = 0;
    for (;;) {
      if (count >= maxN) break;
      let r;
      const anchored = p.startsWith('^');
      if (anchored && pos > 0) break;
      try { r = pat.nextMatch(s, p, pos); } catch (e) {
        if (/unfinished capture/.test(e.message)) { r = { m: { start: pos, end: pos, captures: [] } }; }
        else patternErr(e);
      }
      if (!r) break;
      const { m } = r;
      if (m.end > lastmatch) {
        const caps = pat.captureValues(s, m);
        out += s.slice(lastmatch < 0 ? 0 : lastmatch, m.start);
        out += apply(m, caps);
        lastmatch = m.end;
        count += 1;
        pos = m.end;
      } else {
        // empty match right after the previous match: copy one char and move on
        pos = m.end + 1;
      }
      if (pos > s.length) break;
    }
    out += s.slice(lastmatch < 0 ? 0 : lastmatch);
    return multi(out, BigInt(count));
  });

  // ---- string.pack / string.packsize (PUC Lua 5.4 semantics) ----
  const packBadArgX = (isPacksize, msg = "invalid next option for option 'X'", name) => {
    throw argError(1, name || (isPacksize ? 'string.packsize' : 'string.pack'), msg);
  };
  const packBadArg = (n, msg, name = 'string.pack') => {
    throw argError(n, name, msg);
  };
  const packParse = (st, msg, isPacksize) => {
    throw new LuaRuntimeError(msg);
  };
  const toByteList = (s) => {
    const out = [];
    for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i) & 0xff);
    return out;
  };
  const fromByteList = (arr) => {
    let s = '';
    for (const b of arr) s += String.fromCharCode(b & 0xff);
    return s;
  };
  const packReadNum = (st, df) => {
    let a = 0;
    let any = false;
    while (st.i < st.s.length) {
      const c = st.s.charCodeAt(st.i);
      if (c < 48 || c > 57) break;
      a = a * 10 + (c - 48);
      st.i++;
      any = true;
    }
    return any ? a : df;
  };
  const PACK_NATIVE_LITTLE = true;
  const PACK_MAXINTSIZE = 16;
  const packNumLimit = (st, df, isPacksize) => {
    const sz = packReadNum(st, df);
    if (sz <= 0 || sz > PACK_MAXINTSIZE) packParse(st, `integral size (${sz}) out of limits [1,${PACK_MAXINTSIZE}]`, isPacksize);
    return sz;
  };
  const packGetOption = (st, isPacksize) => {
    const c = st.s[st.i++];
    switch (c) {
      case 'b': return { opt: 'int', size: 1 };
      case 'B': return { opt: 'uint', size: 1 };
      case 'h': return { opt: 'int', size: 2 };
      case 'H': return { opt: 'uint', size: 2 };
      case 'l': case 'j': return { opt: 'int', size: 8 };
      case 'L': case 'J': case 'T': return { opt: 'uint', size: 8 };
      case 'f': return { opt: 'float', size: 4 };
      case 'd': case 'n': return { opt: 'double', size: 8 };
      case 'i': return { opt: 'int', size: packNumLimit(st, 4, isPacksize) };
      case 'I': return { opt: 'uint', size: packNumLimit(st, 4, isPacksize) };
      case 's': return { opt: 'string', size: packNumLimit(st, 8, isPacksize) };
      case 'c': {
        const sz = packReadNum(st, -1);
        if (sz === -1) packParse(st, "missing size for format option 'c'", isPacksize);
        return { opt: 'char', size: sz };
      }
      case 'z': return { opt: 'zstr', size: 0 };
      case 'x': return { opt: 'padding', size: 1 };
      case 'X': return { opt: 'paddalign', size: 0 };
      case ' ': return { opt: 'nop', size: 0 };
      case '<': st.little = true; return { opt: 'nop', size: 0 };
      case '>': st.little = false; return { opt: 'nop', size: 0 };
      case '=': st.little = PACK_NATIVE_LITTLE; return { opt: 'nop', size: 0 };
      case '!': st.maxalign = packNumLimit(st, 8, isPacksize); return { opt: 'nop', size: 0 };
      default: packParse(st, `invalid format option '${c}'`, isPacksize);
    }
  };
  const packDetails = (st, totalsize, isPacksize, fname) => {
    const nm = fname || (isPacksize ? 'string.packsize' : 'string.pack');
    const first = packGetOption(st, isPacksize);
    let opt = first.opt;
    let size = first.size;
    let align = size;
    if (opt === 'paddalign') {
      if (st.i >= st.s.length) packBadArgX(isPacksize, undefined, nm);
      const nx = packGetOption(st, isPacksize);
      if (nx.opt === 'char' || nx.opt === 'nop' || nx.size === 0) packBadArgX(isPacksize, undefined, nm);
      align = nx.size;
    }
    let ntoalign = 0;
    if (align > 1 && opt !== 'char') {
      if (align > st.maxalign) align = st.maxalign;
      if (align > 1) {
        if ((align & (align - 1)) !== 0) packBadArgX(isPacksize, 'format asks for alignment not power of 2', nm);
        ntoalign = (align - (totalsize % align)) % align;
      }
    }
    return { opt, size, ntoalign };
  };
  const packIntChunks = (out, nInput, little, size, neg) => {
    const mask = (1n << 64n) - 1n;
    let n = nInput & mask;
    const bytes = new Array(size).fill(0);
    for (let i = 0; i < Math.min(size, 8); i++) {
      bytes[little ? i : size - 1 - i] = Number(n & 0xffn);
      n >>= 8n;
    }
    if (neg && size > 8) {
      for (let i = 8; i < size; i++) bytes[little ? i : size - 1 - i] = 0xff;
    }
    for (const b of bytes) out.push(b);
  };
  const packIntegerArg = (args, ai) => {
    const v = args[ai];
    if (v === undefined || v === null) packBadArg(ai + 1, 'number expected, got nil');
    if (typeof v === 'bigint') return v;
    if (typeof v === 'number') {
      if (!Number.isInteger(v)) packBadArg(ai + 1, 'number has no integer representation');
      return BigInt(v);
    }
    if (typeof v === 'string') {
      const t = v.trim();
      if (/^[-+]?\d+$/.test(t)) return BigInt(t);
      if (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(t)) {
        const f = Number(t);
        if (Number.isInteger(f)) return BigInt(f);
        packBadArg(ai + 1, 'number has no integer representation');
      }
      packBadArg(ai + 1, 'number expected, got string');
    }
    packBadArg(ai + 1, `number expected, got ${luaType(v)}`);
  };
  const packFloatArg = (args, ai) => {
    const v = args[ai];
    if (v === undefined || v === null) packBadArg(ai + 1, 'number expected, got nil');
    if (typeof v === 'bigint') return Number(v);
    if (typeof v === 'number') return v;
    if (typeof v === 'string') {
      const f = Number(v.trim());
      if (!Number.isNaN(f)) return f;
    }
    packBadArg(ai + 1, `number expected, got ${luaType(v)}`);
  };
  const packFloatChunks = (out, v, little, size) => {
    const dv = new DataView(new ArrayBuffer(8));
    if (size === 4) {
      dv.setFloat32(0, v, little);
      for (let i = 0; i < 4; i++) out.push(dv.getUint8(i));
    } else {
      dv.setFloat64(0, v, little);
      for (let i = 0; i < 8; i++) out.push(dv.getUint8(i));
    }
  };

  def('pack', (self, args) => {
    const fmt = checkString(args, 0, 'pack');
    const st = { s: fmt, i: 0, little: true, maxalign: 1 };
    const out = [];
    let totalsize = 0;
    let arg = 1;
    while (st.i < st.s.length) {
      const d = packDetails(st, totalsize, false);
      totalsize += d.ntoalign + d.size;
      for (let k = 0; k < d.ntoalign; k++) out.push(0);
      if (d.opt === 'nop' || d.opt === 'paddalign') continue;
      if (d.opt === 'padding') { out.push(0); continue; }
      const ai = arg;
      arg++;
      switch (d.opt) {
        case 'int': {
          const n = packIntegerArg(args, ai);
          if (d.size < 8) {
            const lim = 1n << BigInt(d.size * 8 - 1);
            if (n < -lim || n >= lim) packBadArg(ai + 1, 'integer overflow');
          }
          packIntChunks(out, n, st.little, d.size, n < 0n);
          break;
        }
        case 'uint': {
          const n = packIntegerArg(args, ai);
          const u = n & ((1n << 64n) - 1n);
          if (d.size < 8 && u >= (1n << BigInt(d.size * 8))) packBadArg(ai + 1, 'unsigned overflow');
          packIntChunks(out, n, st.little, d.size, false);
          break;
        }
        case 'float':
          packFloatChunks(out, packFloatArg(args, ai), st.little, 4);
          break;
        case 'double':
          packFloatChunks(out, packFloatArg(args, ai), st.little, 8);
          break;
        case 'string': {
          const s = checkString(args, ai, 'pack');
          const bytes = toByteList(s);
          const len = bytes.length;
          if (d.size < 8 && len >= (2 ** (d.size * 8))) packBadArg(ai + 1, 'string length does not fit in given size');
          packIntChunks(out, BigInt(len), st.little, d.size, false);
          for (const b of bytes) out.push(b);
          break;
        }
        case 'zstr': {
          const s = checkString(args, ai, 'pack');
          const bytes = toByteList(s);
          if (bytes.some((b) => b === 0)) packBadArg(ai + 1, 'string contains zeros');
          for (const b of bytes) out.push(b);
          out.push(0);
          break;
        }
        case 'char': {
          const s = checkString(args, ai, 'pack');
          const bytes = toByteList(s);
          if (bytes.length > d.size) packBadArg(ai + 1, 'string longer than given size');
          for (const b of bytes) out.push(b);
          for (let k = bytes.length; k < d.size; k++) out.push(0);
          break;
        }
      }
    }
    return fromByteList(out);
  });

  def('packsize', (self, args) => {
    const fmt = checkString(args, 0, 'packsize');
    const st = { s: fmt, i: 0, little: true, maxalign: 1 };
    let total = 0;
    while (st.i < st.s.length) {
      const d = packDetails(st, total, true);
      if (d.opt === 'string' || d.opt === 'zstr') throw argError(1, 'string.packsize', 'variable-length format');
      total += d.ntoalign + d.size;
    }
    return BigInt(total);
  });

  // ---- string.unpack (PUC Lua 5.4 semantics) ----
  const unpackReadIntBytes = (bytes, start, size, little, unsigned) => {
    // returns signed 64-bit BigInt; errors if a size > 8 value does not fit
    const n = Math.min(size, 8);
    let acc = 0n;
    for (let i = n - 1; i >= 0; i--) {
      acc = (acc << 8n) | BigInt(bytes[start + (little ? i : size - 1 - i)]);
    }
    let v;
    if (size >= 8) v = BigInt.asIntN(64, acc);
    else v = unsigned ? BigInt.asUintN(size * 8, acc) : BigInt.asIntN(size * 8, acc);
    if (size > 8) {
      // extra leading bytes must be zero (or sign-extension for signed values)
      for (let i = 8; i < size; i++) {
        const b = bytes[start + (little ? i : size - 1 - i)];
        if (b !== 0 && b !== 0xff) throw new LuaRuntimeError('integer does not fit into Lua Integer');
      }
      if (v < 0n || bytes[start + (little ? 8 : size - 9)] === 0xff) {
        let anyFF = false;
        for (let i = 8; i < size; i++) if (bytes[start + (little ? i : size - 1 - i)] === 0xff) anyFF = true;
        if (!anyFF) { /* high bytes zero but sign bit set: value is legitimately negative low-64 */ }
      }
    }
    return v;
  };

  def('unpack', (self, args) => {
    const fmt = checkString(args, 0, 'unpack');
    const data = checkString(args, 1, 'unpack');
    const bytes = toByteList(data);
    const ld = bytes.length;
    let pos1 = 1;
    if (args[2] !== undefined && args[2] !== null) {
      let p;
      if (typeof args[2] === 'bigint') p = args[2];
      else if (typeof args[2] === 'number') { if (!Number.isInteger(args[2])) throw argError(3, 'string.unpack', 'number has no integer representation'); p = BigInt(args[2]); }
      else throw argError(3, 'string.unpack', 'number expected, got ' + luaType(args[2]));
      let pi = Number(p);
      if (pi < 0) pi = ld + pi + 1;
      if (pi < 1) pi = 1;
      pos1 = pi;
    }
    if (pos1 < 1 || pos1 > ld + 1) throw argError(3, 'string.unpack', 'initial position out of string');
    let pos = pos1 - 1;
    const st = { s: fmt, i: 0, little: true, maxalign: 1 };
    const out = [];
    const short = () => { throw argError(2, 'string.unpack', 'data string too short'); };
    while (st.i < st.s.length) {
      const d = packDetails(st, pos, false, 'string.unpack');
      const opt = d.opt;
      if (opt === 'nop') continue;
      if (pos + d.ntoalign + d.size > ld) short();
      pos += d.ntoalign;
      if (opt === 'paddalign') continue;
      if (opt === 'padding') { pos += 1; continue; }
      switch (opt) {
        case 'int':
        case 'uint': {
          out.push(unpackReadIntBytes(bytes, pos, d.size, st.little, opt === 'uint'));
          pos += d.size;
          break;
        }
        case 'float': {
          const dv = new DataView(new ArrayBuffer(8));
          for (let k = 0; k < 4; k++) dv.setUint8(k, bytes[pos + k]);
          out.push(dv.getFloat32(0, st.little));
          pos += 4;
          break;
        }
        case 'double': {
          const dv = new DataView(new ArrayBuffer(8));
          for (let k = 0; k < 8; k++) dv.setUint8(k, bytes[pos + k]);
          out.push(dv.getFloat64(0, st.little));
          pos += 8;
          break;
        }
        case 'string': {
          const lenBig = unpackReadIntBytes(bytes, pos, d.size, st.little);
          const len = Number(BigInt.asUintN(64, lenBig));
          pos += d.size;
          if (len < 0 || pos + len > ld) short();
          out.push(fromByteList(bytes.slice(pos, pos + len)));
          pos += len;
          break;
        }
        case 'char': {
          out.push(fromByteList(bytes.slice(pos, pos + d.size)));
          pos += d.size;
          break;
        }
        case 'zstr': {
          let end = pos;
          while (end < ld && bytes[end] !== 0) end++;
          if (end >= ld) throw argError(2, 'string.unpack', "unfinished string for format 'z'");
          out.push(fromByteList(bytes.slice(pos, end)));
          pos = end + 1;
          break;
        }
      }
    }
    out.push(BigInt(pos + 1));
    return multi(...out);
  });

  // ---- require / package (slice #37) ----
  const packageTbl = new LuaTable();
  const loadedTbl = new LuaTable();
  const preloadTbl = new LuaTable();
  const searchersTbl = new LuaTable();
  packageTbl.entries.set('loaded', loadedTbl);
  packageTbl.entries.set('preload', preloadTbl);
  packageTbl.entries.set('searchers', searchersTbl);
  packageTbl.entries.set('path', './?.lua');
  packageTbl.entries.set('cpath', '/usr/local/lib/lua/5.4/?.so;/usr/lib/lua/5.4/?.so;/usr/local/lib/lua/5.4/loadall.so;./?.so');
  packageTbl.entries.set('loadlib', new LuaNative('loadlib', (self, args) => {
    const libname = args[0];
    if (typeof libname !== 'string') throw argError(1, 'package.loadlib', 'string expected, got ' + luaType(libname));
    const funcname = args[1];
    if (typeof funcname !== 'string') throw argError(2, 'package.loadlib', 'string expected, got ' + luaType(funcname));
    // No native C loader: always report "open" with PUC's message shape.
    let isElf = false;
    let exists = false;
    try {
      exists = fs.statSync(libname).isFile();
      if (exists) {
        const fd = fs.openSync(libname, 'r');
        const head = Buffer.alloc(4);
        fs.readSync(fd, head, 0, 4, 0);
        fs.closeSync(fd);
        isElf = head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46;
      }
    } catch (e) { exists = false; isElf = false; }
    if (!exists) return multi(null, `cannot open ${libname}`, 'open');
    if (isElf) {
      return multi(null, `error loading module '${funcname}' from file '${libname}':\n\tundefined symbol: ${funcname} (C loading not supported by this VM)`, 'init');
    }
    return multi(null, `error loading module '${funcname}' from file '${libname}':\n\tdlopen failed (C loading not supported by this VM)`, 'open');
  }));
  packageTbl.entries.set('searchpath', new LuaNative('searchpath', (self, args) => {
    const name = args[0];
    if (typeof name !== 'string') throw argError(1, 'searchpath', 'string expected, got ' + luaType(name));
    const pathArg = args[1] === undefined || args[1] === null ? String(packageTbl.entries.get('path') || '') : String(args[1]);
    const sep = args[2] === undefined || args[2] === null ? '.' : String(args[2]);
    const rep = args[3] === undefined || args[3] === null ? '/' : String(args[3]);
    const modName = sep === '' ? name : name.split(sep).join(rep);
    const tried = [];
    for (const piece of pathArg.split(';')) {
      const file = piece.replace(/\?/g, modName);
      try { fs.statSync(file); return multi(file, null); }
      catch (e) { tried.push(`no file '${file}'`); }
    }
    return multi(null, tried.join('\n\t'));
  }));

  // Searchers are called by require in order; each returns a loader (+ data)
  // or a string describing where it looked.
  const preloadSearcher = new LuaNative('preload_searcher', (self, args) => {
    const name = String(args[0]);
    const pre = preloadTbl.entries.get(name);
    if (pre instanceof LuaClosure || pre instanceof LuaNative) return multi(pre, ':preload:');
    return `\n\tno field package.preload['${name}']`;
  });
  const luaSearcher = new LuaNative('lua_searcher', (self, args) => {
    const name = String(args[0]);
    const pkgPath = String(packageTbl.entries.get('path') || '');
    const tried = [];
    for (const piece of pkgPath.split(';')) {
      const file = piece.replace(/\?/g, name.replace(/\./g, '/'));
      let src;
      try { src = fs.readFileSync(file, 'utf8'); } catch (e) { tried.push(`no file '${file}'`); continue; }
      const [fn, err] = self.loadChunk(src, `@${file}`, null, null);
      if (err !== null) throw new LuaRuntimeError(`error loading module '${name}' from file '${file}':\n\t${err}`);
      return multi(fn, file);
    }
    return tried.map((t) => `\n\t${t}`).join('');
  });
  searchersTbl.entries.set(1n, preloadSearcher);
  searchersTbl.entries.set(2n, luaSearcher);
  loadedTbl.entries.set('string', vm.globals.entries.get('string'));
  loadedTbl.entries.set('table', vm.globals.entries.get('table'));
  loadedTbl.entries.set('math', vm.globals.entries.get('math'));
  loadedTbl.entries.set('io', vm.globals.entries.get('io'));
  loadedTbl.entries.set('os', vm.globals.entries.get('os'));
  loadedTbl.entries.set('debug', vm.globals.entries.get('debug'));
  loadedTbl.entries.set('utf8', vm.globals.entries.get('utf8'));
  loadedTbl.entries.set('coroutine', vm.globals.entries.get('coroutine'));
  loadedTbl.entries.set('package', packageTbl);
  vm.globals.entries.set('package', packageTbl);

  const loadingModules = new Set();
  vm.globals.entries.set('require', new LuaNative('require', (self, args) => {
    const name = args[0] === undefined || args[0] === null ? null : String(args[0]);
    if (name === null) throw argError(1, 'require', 'string expected, got nil');
    const cached = loadedTbl.entries.get(name);
    if (cached !== undefined) return cached;
    if (loadingModules.has(name)) throw new LuaRuntimeError('C stack overflow');
    const messages = [];
    const n = Number(searchersTbl.entries.get('n') || 0);
    // iterate searchers in numeric order
    const keys = [];
    for (const k of searchersTbl.entries.keys()) if (typeof k === 'bigint' && k > 0n) keys.push(k);
    keys.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    for (const k of keys) {
      const searcher = searchersTbl.entries.get(k);
      if (!(searcher instanceof LuaClosure || searcher instanceof LuaNative)) continue;
      let res;
      try { res = self.callSyncRaw(searcher, [name]); }
      catch (e) { throw e; }
      if (res instanceof Multi) {
        const loader = res.values[0];
        const extra = res.values[1] === undefined ? null : res.values[1];
        if (typeof loader === 'function' || loader instanceof LuaClosure || loader instanceof LuaNative) {
          loadingModules.add(name);
          let out;
          try { out = self.callSyncRaw(loader, [name, extra]); }
          finally { loadingModules.delete(name); }
          const first = out instanceof Multi ? out.values[0] : out;
          const v = first === undefined || first === null ? true : first;
          loadedTbl.entries.set(name, v);
          return v;
        }
        if (typeof loader === 'string') { messages.push(loader); continue; }
        throw new LuaRuntimeError(`module '${name}' not found`);
      }
      if (typeof res === 'string') messages.push(res);
    }
    throw new LuaRuntimeError(`module '${name}' not found:${messages.join('')}`);
  }));

  // ---- loadfile / dofile (slice #36) ----
  const loadFileChunk = (self, path, mode, env) => {
    let src;
    try { src = fs.readFileSync(path, 'utf8'); }
    catch (e) {
      return [null, `cannot open ${path}: ${e.code === 'ENOENT' ? 'No such file or directory' : e.message}`];
    }
    return self.loadChunk(src, `@${path}`, mode, env);
  };
  vm.globals.entries.set('loadfile', new LuaNative('loadfile', (self, args) => {
    const path = args[0] === undefined || args[0] === null ? null : String(args[0]);
    if (path === null) throw argError(1, 'loadfile', 'string expected, got nil');
    const [fn, err] = loadFileChunk(self, path, args[1], args[2] === undefined ? null : args[2]);
    if (err !== null) return multi(null, err);
    return fn;
  }));
  vm.globals.entries.set('dofile', new LuaNative('dofile', (self, args) => {
    const path = args[0] === undefined || args[0] === null ? null : String(args[0]);
    if (path === null) throw argError(1, 'dofile', 'string expected, got nil');
    const [fn, err] = loadFileChunk(self, path, null, null);
    if (err !== null) throw new LuaRuntimeError(err);
    const out = fn.fn(self, []);
    if (out instanceof Multi) return out;
    return multi(out);
  }));

  // ---- load (slice #35) ----
  vm.globals.entries.set('load', new LuaNative('load', (self, args) => {
    const chunk = args[0];
    if (typeof chunk !== 'string') throw argError(1, 'load', 'string expected, got ' + luaType(chunk));
    const chunkname = args[1];
    const mode = args[2];
    const env = args[3] === undefined ? null : args[3];
    const [fn, err] = self.loadChunk(chunk, chunkname, mode, env);
    if (err !== null) return multi(null, err);
    return fn;
  }));

  // ---- collectgarbage (slice #28) ----
  vm.globals.entries.set('collectgarbage', new LuaNative('collectgarbage', (self, args) => {
    const opt = args[0] === undefined || args[0] === null ? 'collect' : String(args[0]);
    switch (opt) {
      case 'collect': self.gcCollect(); return 0n;
      case 'count': {
        let n = 0;
        const seen = new Set();
        const count = (v) => {
          if (v === null || v === undefined || typeof v !== 'object') return;
          if (seen.has(v)) return;
          seen.add(v);
          n += 1;
          if (v instanceof LuaTable) for (const [k, val] of v.entries) { count(k); count(val); }
        };
        count(self.globals);
        return Number(n) * 0.25 + 20;
      }
      case 'isrunning': return self.gcRunning;
      case 'stop': self.gcRunning = false; return 0n;
      case 'restart': self.gcRunning = true; return 0n;
      case 'step': return false;
      case 'incremental': { const prev = self.gcMode || 'generational'; self.gcMode = 'incremental'; return prev; }
      case 'generational': { const prev = self.gcMode || 'generational'; self.gcMode = 'generational'; return prev; }
      default: throw argError(1, 'collectgarbage', `invalid option '${opt}'`);
    }
  }));

  vm.globals.entries.set('string', lib);
  return lib;
}

function expandReplacement(repl, s, m) {
  let out = '';
  for (let i = 0; i < repl.length; i += 1) {
    const ch = repl[i];
    if (ch !== '%') { out += ch; continue; }
    const nx = repl[i + 1];
    if (nx === undefined) throw new LuaRuntimeError("invalid use of '%' in replacement string");
    if (nx === '%') { out += '%'; i += 1; continue; }
    if (nx >= '0' && nx <= '9') {
      if (nx === '0') { out += s.slice(m.start, m.end); i += 1; continue; }
      if (m.captures.length === 0 && nx === '1') { out += s.slice(m.start, m.end); i += 1; continue; }
      const cap = m.captures[Number(nx) - 1];
      if (!cap) throw new LuaRuntimeError(`invalid capture index %${nx}`);
      out += cap.pos ? String(cap.start + 1) : s.slice(cap.start, cap.end);
      i += 1;
      continue;
    }
    out += nx;
    i += 1;
  }
  return out;
}


/* ------------------------------------------------------ format helpers */

// Pad a number with its sign/prefix: zero padding goes after the sign.
function padNumber(sign, digits, flags, width) {
  const text = sign + digits;
  if (!width || text.length >= width) return text;
  if (flags.includes('-')) return text.padEnd(width, ' ');
  if (flags.includes('0')) return sign + digits.padStart(width - sign.length, '0');
  return text.padStart(width, ' ');
}

// %e: exponent with at least two digits, like C/Lua
function expForm(x, prec) {
  const [mant, exp] = x.toExponential(prec).split('e');
  const n = Number(exp);
  const sign = n < 0 ? '-' : '+';
  return `${mant}e${sign}${String(Math.abs(n)).padStart(2, '0')}`;
}

// %g: shortest of %e and %f with trailing zeros removed unless '#'
function gForm(x, prec, alt) {
  const p = prec === 0 ? 1 : prec;
  if (x === 0) return alt ? (0).toFixed(p - 1) : '0';
  const exp = Math.floor(Math.log10(x));
  if (exp < -4 || exp >= p) {
    let text = expForm(x, p - 1);
    if (!alt) text = text.replace(/(\.\d*?)0+(e)/, '$1$2').replace(/\.(e)/, '$1');
    return text;
  }
  let text = x.toFixed(Math.max(0, p - 1 - exp));
  if (!alt && text.includes('.')) text = text.replace(/0+$/, '').replace(/\.$/, '');
  return text;
}

// %a: C99 hex float; default precision is enough digits for the value
function hexFloat(x, prec) {
  if (x === 0) return '0x0p+0';
  const e = Math.floor(Math.log2(x));
  let m = x / 2 ** e; // in [1, 2)
  let frac = (m - Math.floor(m)).toString(16).slice(2);
  if (prec === undefined) { frac = frac.slice(0, 13).replace(/0+$/, ''); }
  else frac = frac.padEnd(prec, '0').slice(0, prec);
  const whole = Math.floor(m).toString(16);
  const expSign = e < 0 ? '-' : '+';
  const expText = String(Math.abs(e)).padStart(1, '0');
  return `0x${whole}${frac ? `.${frac}` : ''}p${expSign}${expText}`;
}

// %q: a Lua-readable literal for the value
// PUC Lua's %q for floats uses %a style: 0x1.8p+0 / -0x0p+0
function hexFloatQ(v) {
  if (Object.is(v, -0)) return '-0x0p+0';
  if (v === 0) return '0x0p+0';
  const neg = v < 0;
  const dv = new DataView(new ArrayBuffer(8));
  dv.setFloat64(0, Math.abs(v));
  const hi = dv.getUint32(0);
  const lo = dv.getUint32(4);
  const expBits = (hi >>> 20) & 0x7ff;
  let mantHi = hi & 0xfffff;
  let exp;
  let lead;
  if (expBits === 0) {
    // subnormal
    exp = -1022;
    lead = 0;
  } else {
    exp = expBits - 1023;
    lead = 1;
    // mantissa bits: hi 20 bits + lo 32 bits
  }
  let bits = (BigInt(mantHi) << 32n) | BigInt(lo);
  let digits = '';
  for (let i = 0; i < 13; i++) {
    digits += Number((bits >> 48n) & 0xfn).toString(16);
    bits = (bits << 4n) & ((1n << 52n) - 1n);
  }
  digits = digits.slice(0, 13);
  digits = digits.replace(/0+$/, '');
  const sign = neg ? '-' : '';
  if (!digits) return `${sign}0x${lead}p${exp >= 0 ? '+' : '-'}${Math.abs(exp)}`;
  return `${sign}0x${lead}.${digits}p${exp >= 0 ? '+' : '-'}${Math.abs(exp)}`;
}

function formatQ(v, vm) {
  if (v === null || v === undefined) return 'nil';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'string') return quote(v);
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number') {
    if (Number.isNaN(v)) return '(0/0)';
    if (v === Infinity) return '1e9999';
    if (v === -Infinity) return '-1e9999';
    return hexFloatQ(v);
  }
  return vm.tostring(v);
}

function pad(text, flags, width) {
  const w = Number(width || 0);
  if (text.length >= w) return text;
  if (flags.includes('-')) return text.padEnd(w, ' ');
  return text.padStart(w, ' ');
}

function quote(s) {
  let out = '"';
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    const code = s.charCodeAt(i);
    if (c === '\\' || c === '"') out += '\\' + c;
    else if (c === '\n') out += '\\\n';
    else if (code < 32 || code === 127) {
      const nx = s[i + 1];
      if (nx !== undefined && nx >= '0' && nx <= '9') out += '\\' + String(code).padStart(3, '0');
      else out += '\\' + String(code);
      // full 3-digit form is always safe
    } else out += c;
  }
  return out + '"';
}

/* ---------------------------------------------------------- table lib */

export function installTableLibrary(vm) {
  const lib = new LuaTable();
  const def = (name, fn) => lib.entries.set(name, new LuaNative(name, fn));

  // Lua length operator: the border of a sequence (consecutive keys from 1).
  const seqLen = (t) => {
    let n = 0;
    while (t.entries.has(BigInt(n + 1))) n += 1;
    return n;
  };

  def('insert', (self, args) => {
    const t = checkTable(args, 0, 'insert');
    const n = seqLen(t);
    if (args.length === 2) {
      t.entries.set(BigInt(n + 1), args[1]);
    } else if (args.length === 3) {
      const pos = checkInt(args, 1, 'insert');
      if (pos < 1 || pos > n + 1) throw argError(2, 'insert', 'position out of bounds');
      for (let i = n; i >= pos; i -= 1) t.entries.set(BigInt(i + 1), t.entries.get(BigInt(i)));
      t.entries.set(BigInt(pos), args[2]);
    } else {
      throw new LuaRuntimeError("wrong number of arguments to 'insert'");
    }
    return null;
  });

  def('remove', (self, args) => {
    const t = checkTable(args, 0, 'remove');
    const n = seqLen(t);
    const pos = checkInt(args, 1, 'remove', n);
    if (pos < 1 || pos > n) return null;
    const removed = t.entries.get(BigInt(pos));
    for (let i = pos; i < n; i += 1) t.entries.set(BigInt(i), t.entries.get(BigInt(i + 1)));
    t.entries.delete(BigInt(n));
    return removed === undefined ? null : removed;
  });

  def('concat', (self, args) => {
    const t = checkTable(args, 0, 'concat');
    const sep = args[1] === undefined ? '' : checkString(args, 1, 'concat');
    const i = checkInt(args, 2, 'concat', 1);
    const j = checkInt(args, 3, 'concat', seqLen(t));
    const parts = [];
    for (let k = i; k <= j; k += 1) {
      const v = t.entries.get(BigInt(k));
      if (typeof v === 'string') parts.push(v);
      else if (typeof v === 'bigint' || typeof v === 'number') parts.push(String(v));
      else throw new LuaRuntimeError(`invalid value (${luaType(v ?? null)}) at index ${k} in table for 'concat'`);
    }
    return parts.join(sep);
  });

  def('sort', (self, args) => {
    const t = checkTable(args, 0, 'sort');
    const cmp = args[1];
    const n = seqLen(t);
    const items = [];
    for (let k = 1; k <= n; k += 1) items.push(t.entries.get(BigInt(k)));
    if (n <= 1) return null;
    const less = (a, b) => {
      if (cmp === undefined || cmp === null) return vm.less(a, b);
      const r = vm.callSync(cmp, [a, b]);
      return isCont(r);
    };
    const badOrder = () => new LuaRuntimeError('invalid order function for sorting');

    // stable bottom-up merge sort; an inconsistent comparator is detected
    // when both less(a,b) and less(b,a) hold, or when the result is unsorted
    const src = items.slice();
    const dst = new Array(n);
    for (let width = 1; width < n; width *= 2) {
      for (let lo = 0; lo < n; lo += 2 * width) {
        const mid = Math.min(lo + width, n);
        const hi = Math.min(lo + 2 * width, n);
        let i = lo;
        let j = mid;
        let k = lo;
        while (i < mid && j < hi) {
          const rightFirst = less(src[j], src[i]);
          if (rightFirst && less(src[i], src[j])) throw badOrder();
          if (rightFirst) dst[k++] = src[j++];
          else dst[k++] = src[i++];
        }
        while (i < mid) dst[k++] = src[i++];
        while (j < hi) dst[k++] = src[j++];
      }
      for (let x = 0; x < n; x += 1) src[x] = dst[x];
    }
    for (let x = 1; x < n; x += 1) {
      if (less(src[x], src[x - 1])) throw badOrder();
    }
    for (let k = 0; k < n; k += 1) t.entries.set(BigInt(k + 1), src[k]);
    return null;
  });

  def('unpack', (self, args) => {
    const t = checkTable(args, 0, 'unpack');
    const i = checkInt(args, 1, 'unpack', 1);
    const j = checkInt(args, 2, 'unpack', seqLen(t));
    const out = [];
    for (let k = i; k <= j; k += 1) out.push(t.entries.get(BigInt(k)) ?? null);
    if (out.length === 1) return out[0];
    return multi(...out);
  });

  def('pack', (self, args) => {
    const t = new LuaTable();
    for (let i = 0; i < args.length; i += 1) t.entries.set(BigInt(i + 1), args[i] === undefined ? null : args[i]);
    t.entries.set('n', BigInt(args.length));
    return t;
  });

  def('move', (self, args) => {
    const a1 = checkTable(args, 0, 'move');
    // Lua 5.4: negative indices count from the end of the table (len + 1 + i)
    const len1 = seqLen(a1);
    const fix = (i) => (i < 0 ? len1 + 1 + i : i);
    const f = fix(checkInt(args, 1, 'move'));
    const e = fix(checkInt(args, 2, 'move'));
    const tpos = checkInt(args, 3, 'move');
    const a2 = args[4] === undefined || args[4] === null ? a1 : checkTable(args, 4, 'move');
    if (e >= f) {
      const n = e - f + 1;
      if (tpos > f && tpos <= e && a1 === a2) {
        // overlapping ranges in the same table: copy backwards
        for (let k = n - 1; k >= 0; k -= 1) {
          const v = a1.entries.get(BigInt(f + k));
          if (v === undefined) a2.entries.delete(BigInt(tpos + k));
          else a2.entries.set(BigInt(tpos + k), v);
        }
      } else {
        const buf = [];
        for (let k = 0; k < n; k += 1) buf.push(a1.entries.get(BigInt(f + k)));
        for (let k = 0; k < n; k += 1) {
          const v = buf[k];
          if (v === undefined) a2.entries.delete(BigInt(tpos + k));
          else a2.entries.set(BigInt(tpos + k), v);
        }
      }
    }
    return a2;
  });

  vm.globals.entries.set('table', lib);
  return lib;
}

/* ------------------------------------------- pairs / ipairs / next */

export function installIterators(vm) {
  const nextFn = (self, args) => {
    const t = checkTable(args, 0, 'next');
    const key = args[1] === undefined ? null : args[1];
    const keys = Array.from(t.entries.keys());
    if (key === null) {
      if (keys.length === 0) return multi();
      return multi(keys[0], t.entries.get(keys[0]));
    }
    const k = self.normalizeKey(key);
    const idx = keys.findIndex((x) => x === k);
    if (idx < 0) throw new LuaRuntimeError("invalid key to 'next'");
    if (idx + 1 >= keys.length) return multi();
    const nk = keys[idx + 1];
    return multi(nk, t.entries.get(nk));
  };
  vm.globals.entries.set('next', new LuaNative('next', nextFn));

  vm.globals.entries.set('pairs', new LuaNative('pairs', (self, args) => {
    const t = checkTable(args, 0, 'pairs');
    return multi(self.globals.entries.get('next'), t, null);
  }));

  vm.globals.entries.set('ipairs', new LuaNative('ipairs', (self, args) => {
    const t = checkTable(args, 0, 'ipairs');
    const iter = new LuaNative('ipairs_iter', (s, a) => {
      const i = BigInt(Number(a[1] ?? 0) + 1);
      const v = t.entries.get(i);
      if (v === undefined || v === null) return multi();
      return multi(i, v);
    });
    return multi(iter, t, 0n);
  }));
}

export function installCoroutineLibrary(vm) {
  const lib = new LuaTable();
  const def = (name, fn) => lib.entries.set(name, new LuaNative(name, fn));

  def('create', (self, args) => {
    const fn = args[0];
    if (!(fn instanceof LuaClosure || fn instanceof LuaNative)) throw argError(1, 'create', 'function expected');
    return new LuaThread(fn);
  });

  def('resume', (self, args) => {
    const co = args[0];
    if (!(co instanceof LuaThread)) throw argError(1, 'resume', 'thread expected');
    const out = self.resumeThread(co, args.slice(1));
    if (out[0]) return multi(true, ...out.slice(1));
    return multi(false, out[1]);
  });

  def('yield', (self, args) => {
    if (self.coroutineDepth === 0 || self.activeThreads.length === 0) {
      throw new LuaRuntimeError('attempt to yield from outside a coroutine');
    }
    const co = self.activeThreads[self.activeThreads.length - 1];
    self.yielded = { values: args, want: self.currentWant, frame: self.frames[self.frames.length - 1] };
    return null;
  });

  def('status', (self, args) => {
    const co = args[0];
    if (!(co instanceof LuaThread)) throw argError(1, 'status', 'thread expected');
    if (co.status === 'running') return 'running';
    if (co.status === 'dead') return 'dead';
    if (self.activeThreads.includes(co)) return 'normal';
    return 'suspended';
  });

  def('wrap', (self, args) => {
    const fn = args[0];
    if (!(fn instanceof LuaClosure || fn instanceof LuaNative)) throw argError(1, 'wrap', 'function expected');
    const co = new LuaThread(fn);
    return new LuaNative('wrap', (vm2, wargs) => {
      const out = vm2.resumeThread(co, wargs);
      if (!out[0]) throw new LuaRuntimeError(out[1]);
      return multi(...out.slice(1));
    });
  });

  def('close', (self, args) => {
    const co = args[0];
    if (co === null || co === undefined) throw new LuaRuntimeError('cannot close a running coroutine');
    if (!(co instanceof LuaThread)) throw argError(1, 'close', 'thread expected');
    const out = self.closeThread(co);
    if (out[0]) return multi(true);
    return multi(false, out[1]);
  });

  def('isyieldable', (self) => self.coroutineDepth > 0);
  def('running', (self) => {
    if (self.activeThreads.length === 0) return multi(null, true);
    return multi(self.activeThreads[self.activeThreads.length - 1], false);
  });

  vm.globals.entries.set('coroutine', lib);
  return lib;
}

export function installStdlib(vm) {
  installStringLibrary(vm);
  installTableLibrary(vm);
  installIterators(vm);
  installMathLibrary(vm);
  installSelect(vm);
  installCoroutineLibrary(vm);
  installUtf8AndOs(vm);
  // package.loaded mirrors the preloaded standard libraries (after they exist)
  const pkg = vm.globals.entries.get('package');
  if (pkg instanceof LuaTable) {
    const loaded = pkg.entries.get('loaded');
    if (loaded instanceof LuaTable) {
      for (const name of ['string', 'table', 'math', 'io', 'os', 'debug', 'utf8', 'coroutine', 'package']) {
        const mod = vm.globals.entries.get(name);
        if (mod !== undefined) loaded.entries.set(name, mod);
      }
    }
  }
}

/* ----------------------------------------------------------- math lib */

const toBigInt = (v) => (typeof v === 'bigint' ? v : typeof v === 'number' && Number.isInteger(v) ? BigInt(v) : null);

export function installMathLibrary(vm) {
  const lib = new LuaTable();
  const def = (name, fn) => lib.entries.set(name, new LuaNative(name, fn));

  const num = (args, i, name) => {
    const v = args[i];
    if (typeof v === 'bigint' || typeof v === 'number') return v;
    throw argError(i + 1, name, 'number expected, got ' + luaType(v));
  };
  const asFloat = (v) => (typeof v === 'bigint' ? Number(v) : v);

  def('abs', (self, args) => {
    const v = num(args, 0, 'abs');
    return typeof v === 'bigint' ? (v < 0n ? -v : v) : Math.abs(v);
  });
  def('floor', (self, args) => {
    const v = num(args, 0, 'floor');
    return typeof v === 'bigint' ? v : BigInt(Math.floor(v));
  });
  def('ceil', (self, args) => {
    const v = num(args, 0, 'ceil');
    return typeof v === 'bigint' ? v : BigInt(Math.ceil(v));
  });
  def('sqrt', (self, args) => Math.sqrt(asFloat(num(args, 0, 'sqrt'))));
  def('max', (self, args) => {
    if (args.length === 0) throw argError(1, 'max', 'value expected');
    let best = num(args, 0, 'max');
    for (let i = 1; i < args.length; i += 1) if (vm.less(best, num(args, i, 'max'))) best = args[i];
    return best;
  });
  def('min', (self, args) => {
    if (args.length === 0) throw argError(1, 'min', 'value expected');
    let best = num(args, 0, 'min');
    for (let i = 1; i < args.length; i += 1) if (vm.less(num(args, i, 'min'), best)) best = args[i];
    return best;
  });
  def('fmod', (self, args) => {
    const a = asFloat(num(args, 0, 'fmod'));
    const b = asFloat(num(args, 1, 'fmod'));
    if (b === 0) return Number.isNaN(a) ? NaN : a;
    return a - Math.trunc(a / b) * b; // C fmod: remainder with the sign of a
  });
  def('modf', (self, args) => {
    const v = asFloat(num(args, 0, 'modf'));
    if (!Number.isFinite(v)) return multi(v, 0);
    const intPart = Math.trunc(v);
    return multi(typeof args[0] === 'bigint' ? args[0] : intPart, v - intPart);
  });
  def('tointeger', (self, args) => {
    const v = args[0];
    if (typeof v === 'bigint') return v;
    if (typeof v === 'number' && Number.isInteger(v)) return BigInt(v);
    return null;
  });
  def('type', (self, args) => {
    const v = args[0];
    if (typeof v === 'bigint') return 'integer';
    if (typeof v === 'number') return 'float';
    return null;
  });

  // Pseudo-random generator: PUC Lua 5.4's xoshiro256** (lmathlib.c).
  // State is four unsigned 64-bit words; `setseed` mirrors lua's
  // {n1, 0xff, n2, 0} initial state followed by 16 discarded outputs, so
  // math.randomseed(n) yields the same sequence as lua 5.4.
  const M64 = (1n << 64n) - 1n;
  const rotl64 = (x, n) => ((x << BigInt(n)) | (x >> BigInt(64 - n))) & M64;
  const nextRandRaw = (s) => {
    const s0 = s[0];
    const s1 = s[1];
    const s2 = s[2] ^ s0;
    const s3 = s[3] ^ s1;
    const res = rotl64((s1 * 5n) & M64, 7) * 9n & M64;
    s[0] = (s0 ^ s3) & M64;
    s[1] = (s1 ^ s2) & M64;
    s[2] = (s2 ^ ((s1 << 17n) & M64)) & M64;
    s[3] = rotl64(s3, 45);
    return res;
  };
  const toSigned = (u) => (u >= (1n << 63n) ? u - (1n << 64n) : u);
  const asU64 = (v) => {
    const n = typeof v === 'bigint' ? v : Math.trunc(Number(v));
    return BigInt(n) & M64;
  };
  const randState = [0n, 0xffn, 0n, 0n];
  const nextRand = () => nextRandRaw(randState);
  const setSeed = (n1, n2) => {
    randState[0] = asU64(n1);
    randState[1] = 0xffn; // avoid a zero state
    randState[2] = asU64(n2);
    randState[3] = 0n;
    for (let i = 0; i < 16; i += 1) nextRand(); // discard initial values to "spread" seed
  };
  setSeed(0n, 0n);
  // Project 'ran' into [0, n] (lmathlib.c project): mask to the smallest
  // Mersenne number >= n, redrawing on rejection.
  const project = (ran, n) => {
    if ((n & (n + 1n)) === 0n) return ran & n; // n + 1 is a power of 2: no bias
    let lim = n;
    lim = (lim | (lim >> 1n)) & M64;
    lim = (lim | (lim >> 2n)) & M64;
    lim = (lim | (lim >> 4n)) & M64;
    lim = (lim | (lim >> 8n)) & M64;
    lim = (lim | (lim >> 16n)) & M64;
    lim = (lim | (lim >> 32n)) & M64;
    let r = ran & lim;
    while (r > n) r = nextRand() & lim;
    return r;
  };
  def('randomseed', (self, args) => {
    let n1;
    let n2;
    if (args.length === 0) {
      n1 = BigInt(Date.now());
      n2 = asU64(BigInt(Math.floor(Math.random() * 0x100000000)) << 32n);
    } else {
      n1 = checkInt(args, 0, 'randomseed') === undefined ? 0n : BigInt(checkInt(args, 0, 'randomseed'));
      n2 = args.length > 1 ? BigInt(checkInt(args, 1, 'randomseed', 0)) : 0n;
    }
    setSeed(n1, n2);
    return multi(n1, n2);
  });
  def('random', (self, args) => {
    const rv = nextRand();
    if (args.length === 0) return Number(rv >> 11n) * (0.5 / 2 ** 52); // I2d: top 53 bits
    let low = 1n;
    let up;
    if (args.length === 1) {
      up = BigInt(checkInt(args, 0, 'random'));
      if (up === 0n) return toSigned(rv); // full-range integer
    } else if (args.length === 2) {
      low = BigInt(checkInt(args, 0, 'random'));
      up = BigInt(checkInt(args, 1, 'random'));
    } else {
      throw new LuaRuntimeError("wrong number of arguments");
    }
    if (low > up) throw argError(1, 'random', 'interval is empty');
    return project(rv, up - low) + low;
  });

  lib.entries.set('pi', Math.PI);
  lib.entries.set('huge', Infinity);
  lib.entries.set('maxinteger', 2n ** 63n - 1n);
  lib.entries.set('mininteger', -(2n ** 63n));
  vm.globals.entries.set('math', lib);
  return lib;
}

export function installSelect(vm) {
  vm.globals.entries.set('select', new LuaNative('select', (self, args) => {
    const first = args[0];
    const rest = args.slice(1);
    if (first === '#') return BigInt(rest.length);
    const n = Number(first);
    if (typeof first !== 'number' && typeof first !== 'bigint') throw argError(1, 'select', 'number expected');
    if (n === 0) throw argError(1, 'select', 'index out of range');
    if (n > 0) return multi(...rest.slice(n - 1));
    return multi(...rest.slice(rest.length + n));
  }));
}

/* ----------------------------------------------------------- utf8 lib */

// Lua's utf8.* works on UTF-8 bytes. JS strings are UTF-16, so we encode to
// a byte array, walk it, and map byte offsets back to JS string indices.
// JS strings are UTF-16, so a lone surrogate is the only way a string can hold
// something that is not valid UTF-8. Encode it as a bare continuation byte so
// the byte walker reports "invalid UTF-8 code" at that position (Lua's error).
function utf8Encode(s) {
  const out = [];
  for (let i = 0; i < s.length; i += 1) {
    const cu = s.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        const cp = 0x10000 + ((cu - 0xd800) << 10) + (next - 0xdc00);
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
        i += 1;
        continue;
      }
      out.push(0x80); // lone high surrogate: invalid on its own
      continue;
    }
    if (cu >= 0xdc00 && cu <= 0xdfff) { out.push(0x80); continue; }
    if (cu < 0x80) out.push(cu);
    else if (cu < 0x800) out.push(0xc0 | (cu >> 6), 0x80 | (cu & 0x3f));
    else out.push(0xe0 | (cu >> 12), 0x80 | ((cu >> 6) & 0x3f), 0x80 | (cu & 0x3f));
  }
  return Uint8Array.from(out);
}

// decode one UTF-8 sequence at byte offset i: { cp, size } or null if invalid
function utf8Seq(bytes, i) {
  const b0 = bytes[i];
  if (b0 === undefined) return null;
  if (b0 < 0x80) return { cp: b0, size: 1 };
  if (b0 >= 0xc2 && b0 <= 0xdf) {
    const b1 = bytes[i + 1];
    if (b1 === undefined || (b1 & 0xc0) !== 0x80) return null;
    return { cp: ((b0 & 0x1f) << 6) | (b1 & 0x3f), size: 2 };
  }
  if (b0 >= 0xe0 && b0 <= 0xef) {
    const b1 = bytes[i + 1]; const b2 = bytes[i + 2];
    if (b1 === undefined || b2 === undefined || (b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) return null;
    if (b0 === 0xe0 && b1 < 0xa0) return null;      // overlong
    if (b0 === 0xed && b1 >= 0xa0) return null;      // surrogate
    return { cp: ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f), size: 3 };
  }
  if (b0 >= 0xf0 && b0 <= 0xf4) {
    const b1 = bytes[i + 1]; const b2 = bytes[i + 2]; const b3 = bytes[i + 3];
    if (b1 === undefined || b2 === undefined || b3 === undefined) return null;
    if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) return null;
    if (b0 === 0xf0 && b1 < 0x90) return null;      // overlong
    if (b0 === 0xf4 && b1 >= 0x90) return null;      // > U+10FFFF
    return { cp: ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f), size: 4 };
  }
  return null;
}

// byte offset -> JS string index (byte offsets are UTF-8)
function byteToCharIndex(s, byteOff) {
  let bytes = 0;
  let i = 0;
  while (i < s.length && bytes < byteOff) {
    const cp = s.codePointAt(i);
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    i += cp > 0xffff ? 2 : 1;
  }
  return i;
}

export function installUtf8Library(vm) {
  const lib = new LuaTable();
  const def = (name, fn) => lib.entries.set(name, new LuaNative(name, fn));
  const invalid = (pos) => new LuaRuntimeError(`invalid UTF-8 code at position ${pos}`);

  const utf8Bounds = (name, i, j, len) => {
    if (i < 1 || i > len + 1) throw argError(2, name, 'initial position out of bounds');
    if (j < 0 || j > len) throw argError(3, name, 'final position out of bounds');
  };
  def('len', (self, args) => {
    const s = checkString(args, 0, 'len');
    const bytes = utf8Encode(s);
    const len = bytes.length;
    let i = checkInt(args, 1, 'len', 1);
    let j = checkInt(args, 2, 'len', -1);
    if (i < 0) i = len + i + 1;
    if (j < 0) j = len + j + 1;
    utf8Bounds('utf8.len', i, j, len);
    let count = 0;
    let pos = i - 1;
    while (pos < j) {
      const seq = utf8Seq(bytes, pos);
      if (!seq) return multi(null, BigInt(pos + 1));
      pos += seq.size;
      count += 1;
    }
    return BigInt(count);
  });

  def('char', (self, args) => {
    const cps = [];
    for (let i = 0; i < args.length; i += 1) {
      const n = checkInt(args, i, 'char');
      if (n < 0 || n > 0x7fffffff) throw argError(i + 1, 'char', 'value out of range');
      cps.push(n);
    }
    let out = '';
    for (const cp of cps) {
      if (cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) { out += String.fromCodePoint(cp); continue; }
      if (cp < 0x10000) { out += String.fromCharCode(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)); continue; }
      const bytes = cp < 0x200000 ? [0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)]
        : cp < 0x4000000 ? [0xf8 | (cp >> 24), 0x80 | ((cp >> 18) & 0x3f), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)]
        : [0xfc | (cp >> 30), 0x80 | ((cp >> 24) & 0x3f), 0x80 | ((cp >> 18) & 0x3f), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)];
      for (const bb of bytes) out += String.fromCharCode(bb);
    }
    return out;
  });

  def('codepoint', (self, args) => {
    const s = checkString(args, 0, 'codepoint');
    const bytes = utf8Encode(s);
    const len = bytes.length;
    let i = checkInt(args, 1, 'codepoint', 1);
    let j = checkInt(args, 2, 'codepoint', i);
    if (i < 0) i = len + i + 1;
    if (j < 0) j = len + j + 1;
    if (i < 1) throw argError(2, 'codepoint', 'out of bounds');
    if (j > len) throw argError(3, 'codepoint', 'out of bounds');
    if (i > j) return multi();
    const out = [];
    let pos = i - 1;
    while (pos < j) {
      const seq = utf8Seq(bytes, pos);
      if (!seq) throw invalid(pos + 1);
      out.push(BigInt(seq.cp));
      pos += seq.size;
    }
    if (out.length === 1) return out[0];
    return multi(...out);
  });

  def('codes', (self, args) => {
    const s = checkString(args, 0, 'codes');
    const bytes = utf8Encode(s);
    if (bytes.length > 0) {
      // validate lazily like PUC: only on iteration
    }
    const iter = new LuaNative('codes_iter', (vm2, a) => {
      const str = checkString(a, 0, 'codes');
      const prev = a[1];
      const buf = utf8Encode(str);
      let pos;
      if (prev === undefined || prev === null) {
        pos = 0;
      } else {
        const prevPos = Number(prev) - 1;
        const seqPrev = utf8Seq(buf, prevPos);
        if (!seqPrev) throw invalid(prevPos + 1);
        pos = prevPos + seqPrev.size;
      }
      if (pos >= buf.length) return multi();
      const seq = utf8Seq(buf, pos);
      if (!seq) throw invalid(pos + 1);
      return multi(BigInt(pos + 1), BigInt(seq.cp));
    });
    return multi(iter, s, null);
  });

  def('offset', (self, args) => {
    const s = checkString(args, 0, 'offset');
    const bytes = utf8Encode(s);
    const len = bytes.length;
    let n = checkInt(args, 1, 'offset');
    let start;
    if (args[2] === undefined || args[2] === null) {
      start = n >= 0 ? 1 : len + 1;
    } else {
      let i = checkInt(args, 2, 'offset');
      start = i < 0 ? len + i + 1 : i;
    }
    if (start < 1 || start > len + 1) throw argError(3, 'offset', 'position out of bounds');
    const isCont = (p) => p <= len && (bytes[p - 1] & 0xc0) === 0x80;
    if (n === 0) {
      while (start > 1 && isCont(start)) start -= 1;
      return BigInt(start);
    }
    if (n > 0) {
      if (isCont(start)) throw argError(3, 'offset', 'initial position is a continuation byte');
      let pos = start;
      while (n > 1 && pos <= len) {
        pos += 1;
        while (isCont(pos)) pos += 1;
        n -= 1;
      }
      return n === 1 ? BigInt(pos) : null;
    }
    if (isCont(start)) throw argError(3, 'offset', 'initial position is a continuation byte');
    let pos = start;
    while (n < 0 && pos > 1) {
      pos -= 1;
      while (isCont(pos)) pos -= 1;
      n += 1;
    }
    return n === 0 ? BigInt(pos) : null;
  });

  lib.entries.set('charpattern', '[\0-\x7F\xC2-\xFD][\x80-\xBF]*');

  vm.globals.entries.set('utf8', lib);
  return lib;
}

/* ------------------------------------------------------------- os lib */

export function installOsLibrary(vm) {
  const lib = new LuaTable();
  const def = (name, fn) => lib.entries.set(name, new LuaNative(name, fn));

  def('time', (self, args) => {
    const t = args[0];
    if (t === undefined || t === null) return BigInt(Math.floor(Date.now() / 1000));
    if (!(t instanceof LuaTable)) throw argError(1, 'time', 'table expected');
    const get = (k, d) => {
      const v = t.entries.get(k);
      return v === undefined || v === null ? d : Number(v);
    };
    const year = get('year', 1970);
    const month = get('month', 1);
    const day = get('day', 1);
    const hour = get('hour', 12);
    const min = get('min', 0);
    const sec = get('sec', 0);
    const d = new Date(year, month - 1, day, hour, min, sec);
    return BigInt(Math.floor(d.getTime() / 1000));
  });

  def('clock', (self) => {
    const t = process.hrtime.bigint();
    return Number(t) / 1e9;
  });

  def('date', (self, args) => {
    const fmt = args[0] === undefined || args[0] === null ? '%c' : checkString(args, 0, 'date');
    const time = args[1] === undefined || args[1] === null ? Math.floor(Date.now() / 1000) : Number(checkNumber(args, 1, 'date'));
    const utc = fmt.startsWith('!');
    const f = utc ? fmt.slice(1) : fmt;
    const d = new Date(time * 1000);
    const get = {
      Y: utc ? d.getUTCFullYear() : d.getFullYear(),
      mo: (utc ? d.getUTCMonth() : d.getMonth()) + 1,
      da: utc ? d.getUTCDate() : d.getDate(),
      h: utc ? d.getUTCHours() : d.getHours(),
      mi: utc ? d.getUTCMinutes() : d.getMinutes(),
      se: utc ? d.getUTCSeconds() : d.getSeconds(),
      wd: utc ? d.getUTCDay() : d.getDay(),
    };
    const p2 = (n) => String(n).padStart(2, '0');
    if (f === '*t') {
      const t = new LuaTable();
      t.entries.set('year', BigInt(get.Y));
      t.entries.set('month', BigInt(get.mo));
      t.entries.set('day', BigInt(get.da));
      t.entries.set('hour', BigInt(get.h));
      t.entries.set('min', BigInt(get.mi));
      t.entries.set('sec', BigInt(get.se));
      t.entries.set('wday', BigInt(get.wd + 1));
      t.entries.set('yday', BigInt(Math.floor((Date.UTC(get.Y, get.mo - 1, get.da) - Date.UTC(get.Y, 0, 0)) / 86400000)));
      t.entries.set('isdst', utc ? false : (d.getTimezoneOffset() < new Date(get.Y, 0, 1).getTimezoneOffset()));
      return t;
    }
    const map = {
      Y: String(get.Y),
      y: p2(get.Y % 100),
      m: p2(get.mo),
      d: p2(get.da),
      H: p2(get.h),
      M: p2(get.mi),
      S: p2(get.se),
      c: `${get.Y}-${p2(get.mo)}-${p2(get.da)} ${p2(get.h)}:${p2(get.mi)}:${p2(get.se)}`,
      x: `${p2(get.mo)}/${p2(get.da)}/${p2(get.Y % 100)}`,
      X: `${p2(get.h)}:${p2(get.mi)}:${p2(get.se)}`,
      a: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][get.wd],
      b: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][get.mo - 1],
      j: String(Math.floor((Date.UTC(get.Y, get.mo - 1, get.da) - Date.UTC(get.Y, 0, 0)) / 86400000)).padStart(3, '0'),
      p: get.h < 12 ? 'AM' : 'PM',
      '%': '%',
    };
    return f.replace(/%([A-Za-z%])/g, (m, c) => (map[c] !== undefined ? map[c] : m));
  });

  def('getenv', (self, args) => {
    const name = checkString(args, 0, 'getenv');
    const v = process.env[name];
    return v === undefined ? null : v;
  });

  def('difftime', (self, args) => Number(checkNumber(args, 0, 'difftime')) - Number(checkNumber(args, 1, 'difftime')));

  const errTriple = (e) => multi(null, `${e.code ? e.code + ': ' : ''}${e.message || String(e)}`, e.code ? BigInt(e.errno ?? 0) : 0n);

  def('remove', (self, args) => {
    const path = checkString(args, 0, 'remove');
    try {
      const st = fs.statSync(path);
      if (st.isDirectory()) fs.rmdirSync(path); else fs.unlinkSync(path);
      return true;
    } catch (e) {
      return errTriple(e);
    }
  });

  def('rename', (self, args) => {
    const from = checkString(args, 0, 'rename');
    const to = checkString(args, 1, 'rename');
    try { fs.renameSync(from, to); return true; } catch (e) { return errTriple(e); }
  });

  def('tmpname', (self) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lua54-ts-'));
    return path.join(dir, 'tmpfile');
  });

  def('execute', (self, args) => {
    // PUC 5.4: os.execute([cmd]) returns true (status 0), or nil + "exit"/"signal" + code.
    if (args[0] === undefined || args[0] === null) return true;
    const cmd = String(args[0]);
    const res = spawnSync('/bin/sh', ['-c', cmd], { stdio: 'inherit' });
    if (res.error) return multi(null, 'exit', 1);
    if (res.signal) return multi(null, 'signal', 0);
    const status = res.status === null ? 1 : res.status;
    if (status === 0) return true;
    return multi(null, 'exit', BigInt(status));
  });

  def('exit', (self, args) => {
    let code = 0;
    let close = true;
    if (args[0] === true || args[0] === false) { close = args[0]; if (args[1] !== undefined) code = Number(args[1]); }
    else if (args[0] !== undefined && args[0] !== null) code = Number(args[0]);
    self.exitCode = code;
    self.exited = true;
    self.done = true;
    self.results = [];
    self.result = null;
    return null;
  });

  vm.globals.entries.set('os', lib);
  return lib;
}

export function installUtf8AndOs(vm) {
  installUtf8Library(vm);
  installOsLibrary(vm);
}
