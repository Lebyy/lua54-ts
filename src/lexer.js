// Lua 5.4 lexer — subset. Numbers, strings, keywords, operators, comments.
// Long strings/comments ([=[ ... ]=]) are supported; labels/goto tokens are lexed
// but not compiled.

export class LuaSyntaxError extends Error {
  constructor(message, line) {
    super(line ? `${message} (line ${line})` : message);
    this.name = 'LuaSyntaxError';
    this.line = line;
  }
}

export const KEYWORDS = new Set([
  'and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function',
  'goto', 'if', 'in', 'local', 'nil', 'not', 'or', 'repeat', 'return', 'then',
  'true', 'until', 'while',
]);

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

function makeNumberLiteral(text, line) {
  if (/^0[xX]/.test(text)) {
    const hexFloat = /^0[xX]([0-9a-fA-F]+)(?:\.([0-9a-fA-F]*))?(?:[pP]([+-]?\d+))?$/.exec(text);
    if (!hexFloat) throw new LuaSyntaxError(`malformed number near '${text}'`, line);
    const [, whole, frac = '', exp = '0'] = hexFloat;
    if (frac === '' && !/[pP]/.test(text)) {
      const n = BigInt(text);
      if (n >= INT64_MIN && n <= INT64_MAX) return { type: 'number', kind: 'int', value: n, line };
      return { type: 'number', kind: 'float', value: Number(n), line };
    }
    let value = 0;
    for (const ch of whole) value = value * 16 + parseInt(ch, 16);
    let scale = 1 / 16;
    for (const ch of frac) { value += parseInt(ch, 16) * scale; scale /= 16; }
    value *= 2 ** Number(exp);
    return { type: 'number', kind: 'float', value, line };
  }
  if (/^[0-9]+$/.test(text)) {
    const n = BigInt(text);
    if (n <= INT64_MAX) return { type: 'number', kind: 'int', value: n, line };
    return { type: 'number', kind: 'float', value: Number(text), line };
  }
  const value = Number(text);
  if (Number.isNaN(value)) throw new LuaSyntaxError(`malformed number near '${text}'`, line);
  return { type: 'number', kind: 'float', value, line };
}

export function tokenize(source) {
  const tokens = [];
  let i = 0;
  let line = 1;
  const len = source.length;

  const isDigit = (c) => c >= '0' && c <= '9';
  const isHex = (c) => isDigit(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
  const isNameStart = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_';
  const isName = (c) => isNameStart(c) || isDigit(c);

  function longBracketLevel(pos) {
    // returns level if source at pos starts a [=*[ bracket, else -1
    if (source[pos] !== '[') return -1;
    let j = pos + 1;
    while (source[j] === '=') j += 1;
    if (source[j] === '[') return j - (pos + 1);
    return -1;
  }

  function readLongString(pos) {
    // pos points at first '['; returns { value, end } and updates line count
    const level = longBracketLevel(pos);
    const open = pos + level + 2;
    let close = source.indexOf(`]${'='.repeat(level)}]`, open);
    if (close === -1) throw new LuaSyntaxError('unfinished long string', line);
    let content = source.slice(open, close);
    if (content.startsWith('\r\n')) content = content.slice(2);
    else if (content.startsWith('\n')) content = content.slice(1);
    const newlines = (source.slice(pos, close + level + 2).match(/\n/g) || []).length;
    line += newlines;
    return { end: close + level + 2, content };
  }

  while (i < len) {
    const c = source[i];

    if (c === '\n') { line += 1; i += 1; continue; }
    if (c === ' ' || c === '\t' || c === '\r' || c === '\v' || c === '\f') { i += 1; continue; }

    // comments
    if (c === '-' && source[i + 1] === '-') {
      i += 2;
      if (source[i] === '[' && longBracketLevel(i) !== -1) {
        const { end, content } = readLongString(i);
        void content;
        i = end;
        continue;
      }
      while (i < len && source[i] !== '\n') i += 1;
      continue;
    }

    // long strings
    if (c === '[' && longBracketLevel(i) !== -1) {
      const startLine = line;
      const { end, content } = readLongString(i);
      tokens.push({ type: 'string', value: content, line: startLine });
      i = end;
      continue;
    }

    // quoted strings
    if (c === '"' || c === "'") {
      const startLine = line;
      const quote = c;
      i += 1;
      let out = '';
      let closed = false;
      while (i < len) {
        const ch = source[i];
        if (ch === quote) { i += 1; closed = true; break; }
        if (ch === '\n') throw new LuaSyntaxError('unfinished string', startLine);
        if (ch === '\\') {
          i += 1;
          const esc = source[i];
          const simple = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', '"': '"', "'": "'" };
          if (esc in simple) { out += simple[esc]; i += 1; continue; }
          if (esc === '\n') { out += '\n'; line += 1; i += 1; continue; }
          if (esc === 'z') {
            i += 1;
            while (i < len && /\s/.test(source[i])) { if (source[i] === '\n') line += 1; i += 1; }
            continue;
          }
          if (esc === 'x') {
            const hex = source.slice(i + 1, i + 3);
            if (!/^[0-9a-fA-F]{2}$/.test(hex)) throw new LuaSyntaxError('hexadecimal digit expected', line);
            out += String.fromCharCode(parseInt(hex, 16));
            i += 3;
            continue;
          }
          if (esc === 'u') {
            const m = /^\{([0-9a-fA-F]+)\}/.exec(source.slice(i + 1));
            if (!m) throw new LuaSyntaxError('hexadecimal digit expected', line);
            const cp = parseInt(m[1], 16);
            if (cp > 0x7fffffff) throw new LuaSyntaxError('UTF-8 value too large', line);
            out += String.fromCodePoint(cp);
            i += 1 + m[0].length;
            continue;
          }
          if (isDigit(esc)) {
            const digits = /^\d{1,3}/.exec(source.slice(i))[0];
            const code = Number(digits);
            if (code > 255) throw new LuaSyntaxError('decimal escape too large', line);
            out += String.fromCharCode(code);
            i += digits.length;
            continue;
          }
          throw new LuaSyntaxError(`invalid escape sequence '\\${esc}'`, line);
        }
        out += ch;
        i += 1;
      }
      if (!closed) throw new LuaSyntaxError('unfinished string', startLine);
      tokens.push({ type: 'string', value: out, line: startLine });
      continue;
    }

    // numbers
    if (isDigit(c) || (c === '.' && isDigit(source[i + 1]))) {
      const startLine = line;
      const rest = source.slice(i);
      let m;
      if (/^0[xX]/.test(rest)) {
        m = /^0[xX][0-9a-fA-F]*(?:\.[0-9a-fA-F]*)?(?:[pP][+-]?\d+)?/.exec(rest);
      } else {
        m = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(rest);
      }
      let text = m[0];
      // Lua: a number literal may not be directly followed by a name char
      if (isNameStart(source[i + text.length] || '')) {
        throw new LuaSyntaxError(`malformed number near '${text}'`, startLine);
      }
      if (/^0[xX]$/.test(text)) throw new LuaSyntaxError('malformed number', startLine);
      tokens.push(makeNumberLiteral(text, startLine));
      i += text.length;
      continue;
    }

    // names / keywords
    if (isNameStart(c)) {
      let j = i + 1;
      while (j < len && isName(source[j])) j += 1;
      const word = source.slice(i, j);
      if (KEYWORDS.has(word)) tokens.push({ type: 'keyword', value: word, line });
      else tokens.push({ type: 'name', value: word, line });
      i = j;
      continue;
    }

    // operators
    const three = source.slice(i, i + 3);
    if (three === '...') { tokens.push({ type: 'op', value: '...', line }); i += 3; continue; }
    const two = source.slice(i, i + 2);
    if (['//', '..', '==', '~=', '<=', '>=', '<<', '>>', '::'].includes(two)) {
      tokens.push({ type: 'op', value: two, line });
      i += 2;
      continue;
    }
    if ('+-*/%^#&~|<>=(){}[];:,.' .includes(c)) {
      tokens.push({ type: 'op', value: c, line });
      i += 1;
      continue;
    }
    throw new LuaSyntaxError(`unexpected character '${c}'`, line);
  }

  tokens.push({ type: 'eof', value: '<eof>', line });
  return tokens;
}
