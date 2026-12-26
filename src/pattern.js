// Slice #4: Lua 5.4 pattern matching for string.find/match/gmatch/gsub.
// Indices are UTF-16 code units, consistent with the rest of the string
// library. Supports classes (%a %c %d %g %l %p %s %u %w %x %z and their
// uppercase complements), sets [...], ranges, quantifiers * + - ?,
// anchors ^ $, captures (including position captures), back-references
// %1-%9, %b and %f.

export class LuaPatternError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LuaPatternError';
  }
}

function classMatch(c, cl) {
  const lower = cl.toLowerCase();
  let res;
  switch (lower) {
    case 'a': res = /[A-Za-z]/.test(c); break;
    case 'c': res = c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127; break;
    case 'd': res = c >= '0' && c <= '9'; break;
    case 'g': res = c >= '!' && c <= '~'; break;
    case 'l': res = c >= 'a' && c <= 'z'; break;
    case 'p': res = /[!"#$%&'()*+,\-./:;<=>?@\[\\\]^_`{|}~]/.test(c); break;
    case 's': res = /\s/.test(c); break;
    case 'u': res = c >= 'A' && c <= 'Z'; break;
    case 'w': res = /[A-Za-z0-9]/.test(c); break;
    case 'x': res = /[0-9A-Fa-f]/.test(c); break;
    case 'z': res = c === '\0'; break;
    default: return c === cl;
  }
  return cl === lower ? res : !res;
}

function parseSet(p, pi) {
  let i = pi + 1;
  let neg = false;
  if (p[i] === '^') { neg = true; i += 1; }
  const tests = [];
  let first = true;
  while (i < p.length) {
    const ch = p[i];
    if (ch === ']' && !first) break;
    first = false;
    if (ch === '%' && i + 1 < p.length) {
      const cl = p[i + 1];
      tests.push((c) => classMatch(c, cl));
      i += 2;
    } else if (p[i + 1] === '-' && p[i + 2] !== undefined && p[i + 2] !== ']') {
      const lo = ch;
      const hi = p[i + 2];
      tests.push((c) => c >= lo && c <= hi);
      i += 3;
    } else {
      tests.push((c) => c === ch);
      i += 1;
    }
  }
  if (i >= p.length) throw new LuaPatternError("malformed pattern (missing ']')");
  const end = i + 1;
  const test = (c) => {
    const hit = tests.some((t) => t(c));
    return neg ? !hit : hit;
  };
  return { test, end };
}

function itemAt(s, si, p, pi) {
  const pc = p[pi];
  if (pc === '.') return { next: si < s.length ? si + 1 : -1, end: pi + 1 };
  if (pc === '[') {
    const set = parseSet(p, pi);
    return { next: si < s.length && set.test(s[si]) ? si + 1 : -1, end: set.end };
  }
  if (pc === '%') {
    const cl = p[pi + 1];
    if (cl === undefined) throw new LuaPatternError("malformed pattern (ends with '%')");
    return { next: si < s.length && classMatch(s[si], cl) ? si + 1 : -1, end: pi + 2 };
  }
  return { next: si < s.length && s[si] === pc ? si + 1 : -1, end: pi + 1 };
}

function maxExpand(s, si, p, ip, nextPi, caps) {
  const positions = [si];
  let cur = si;
  for (;;) {
    const it = itemAt(s, cur, p, ip);
    if (it.next < 0) break;
    cur = it.next;
    positions.push(cur);
  }
  for (let k = positions.length - 1; k >= 0; k -= 1) {
    const saved = caps.length;
    const r = doMatch(s, positions[k], p, nextPi, caps);
    if (r >= 0) return r;
    caps.length = saved;
  }
  return -1;
}

function minExpand(s, si, p, ip, nextPi, caps) {
  let cur = si;
  for (;;) {
    const saved = caps.length;
    const r = doMatch(s, cur, p, nextPi, caps);
    if (r >= 0) return r;
    caps.length = saved;
    const it = itemAt(s, cur, p, ip);
    if (it.next < 0) return -1;
    cur = it.next;
  }
}

function doMatch(s, si, p, pi, caps) {
  if (pi >= p.length) return si;
  const pc = p[pi];

  if (pc === '(') {
    if (p[pi + 1] === ')') {
      caps.push({ start: si, end: si, pos: true });
      const r = doMatch(s, si, p, pi + 2, caps);
      if (r < 0) caps.pop();
      return r;
    }
    caps.push({ start: si, end: -1, pos: false });
    const r = doMatch(s, si, p, pi + 1, caps);
    if (r < 0) caps.pop();
    return r;
  }
  if (pc === ')') {
    let level = caps.length - 1;
    while (level >= 0 && caps[level].end !== -1) level -= 1;
    if (level < 0) throw new LuaPatternError('invalid pattern capture');
    caps[level].end = si;
    const r = doMatch(s, si, p, pi + 1, caps);
    if (r < 0) caps[level].end = -1;
    return r;
  }
  if (pc === '$' && pi + 1 === p.length) return si === s.length ? si : -1;

  if (pc === '%') {
    const nx = p[pi + 1];
    if (nx === undefined) throw new LuaPatternError("malformed pattern (ends with '%')");
    if (nx === 'b') {
      if (p.length < pi + 4) throw new LuaPatternError("malformed pattern (missing arguments to '%b')");
      const open = p[pi + 2];
      const close = p[pi + 3];
      if (s[si] !== open) return -1;
      let depth = 1;
      let j = si + 1;
      while (j < s.length) {
        if (s[j] === close) { depth -= 1; if (depth === 0) break; }
        else if (s[j] === open) depth += 1;
        j += 1;
      }
      if (depth !== 0) return -1;
      return doMatch(s, j + 1, p, pi + 4, caps);
    }
    if (nx === 'f') {
      if (p[pi + 2] !== '[') throw new LuaPatternError("missing '[' after '%f' in pattern");
      const set = parseSet(p, pi + 2);
      const prev = si > 0 ? s[si - 1] : '\0';
      const cur = si < s.length ? s[si] : '\0';
      if (!set.test(prev) && set.test(cur)) return doMatch(s, si, p, set.end, caps);
      return -1;
    }
    if (nx >= '1' && nx <= '9') {
      const idx = Number(nx) - 1;
      const cap = caps[idx];
      if (!cap || cap.end === -1) throw new LuaPatternError(`invalid capture index %${nx}`);
      const text = s.slice(cap.start, cap.end);
      if (s.startsWith(text, si)) return doMatch(s, si + text.length, p, pi + 2, caps);
      return -1;
    }
  }

  const it = itemAt(s, si, p, pi);
  const q = p[it.end];
  if (q === '?') {
    if (it.next >= 0) {
      const saved = caps.length;
      const r = doMatch(s, it.next, p, it.end + 1, caps);
      if (r >= 0) return r;
      caps.length = saved;
    }
    return doMatch(s, si, p, it.end + 1, caps);
  }
  if (q === '*') return maxExpand(s, si, p, pi, it.end + 1, caps);
  if (q === '+') {
    if (it.next < 0) return -1;
    return maxExpand(s, it.next, p, pi, it.end + 1, caps);
  }
  if (q === '-') return minExpand(s, si, p, pi, it.end + 1, caps);
  if (it.next < 0) return -1;
  return doMatch(s, it.next, p, it.end, caps);
}

/** 0-based scan; returns { start, end, captures } or null. */
export function find(s, p, init = 1, plain = false) {
  let start = init < 0 ? s.length + init : init - 1;
  if (start < 0) start = 0;
  if (start > s.length) return null;
  if (plain) {
    const idx = s.indexOf(p, start);
    if (idx < 0) return null;
    return { start: idx, end: idx + p.length, captures: [] };
  }
  const anchored = p.startsWith('^');
  const pat = anchored ? p.slice(1) : p;
  let si = start;
  for (;;) {
    const caps = [];
    const e = doMatch(s, si, pat, 0, caps);
    if (e >= 0) {
      if (caps.some((c) => c.end === -1)) throw new LuaPatternError('unfinished capture');
      return { start: si, end: e, captures: caps };
    }
    if (anchored || si >= s.length) return null;
    si += 1;
  }
}

/** Captured values from a match; positions become 1-based integers. */
export function captureValues(s, m) {
  return m.captures.map((c) => (c.pos ? BigInt(c.start + 1) : s.slice(c.start, c.end)));
}

/** Iterate matches starting at 0-based `pos`; returns { m, nextPos } or null. */
export function nextMatch(s, p, pos) {
  const m = find(s, p, pos + 1, false);
  if (!m) return null;
  const nextPos = m.end === m.start ? m.end + 1 : m.end;
  return { m, nextPos };
}
