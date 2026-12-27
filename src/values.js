// Lua runtime values. Primitives are native JS: null (nil), boolean, bigint
// (Lua integer), number (Lua float), string. Tables/closures/natives are objects.

export class LuaTable {
  constructor() {
    this.entries = new Map();
    this.metatable = null;
  }
}

export class LuaFile extends LuaTable {
  constructor() { super(); }
}

export class LuaClosure {
  constructor(proto, upvalues) {
    this.proto = proto;
    this.upvalues = upvalues; // array of cells { value }
  }
}

export class LuaNative {
  constructor(name, fn) {
    this.name = name;
    this.fn = fn;
    this.__native = true;
  }
}

// Slice #5: coroutine handle. Owns its own frame stack while suspended.
export class LuaThread {
  constructor(fn) {
    this.fn = fn;
    this.frames = null;       // frame stack, swapped into the VM while running
    this.status = 'suspended'; // suspended | running | normal | dead
    this.yieldFrame = null;    // frame that called yield
    this.yieldWant = 0;        // how many values that call site wants
    this.results = [];
  }
}

export class LuaRuntimeError extends Error {
  constructor(message, { line = null, value } = {}) {
    super(line ? `${message} (line ${line})` : message);
    this.name = 'LuaRuntimeError';
    this.line = line;
    this.luaValue = value;
  }
}

// helper to return multiple values from a native/builtin
export class Multi {
  constructor(values) {
    this.values = values;
  }
}
export const multi = (...values) => new Multi(values);

export function luaType(v) {
  if (v === null || v === undefined) return 'nil';
  if (typeof v === 'boolean') return 'boolean';
  if (typeof v === 'bigint' || typeof v === 'number') return 'number';
  if (typeof v === 'string') return 'string';
  if (v instanceof LuaFile) return 'userdata';
  if (v instanceof LuaTable) return 'table';
  if (v instanceof LuaClosure || v instanceof LuaNative) return 'function';
  if (v instanceof LuaThread) return 'thread';
  return 'userdata';
}

export function truthy(v) {
  return v !== null && v !== undefined && v !== false;
}

function g14(v) {
  if (v === 0) return '0';
  const prec = 14;
  const exp = Math.floor(Math.log10(Math.abs(v)));
  if (exp < -4 || exp >= prec) {
    let t = v.toExponential(prec - 1);
    let [m, e] = t.split('e');
    if (m.includes('.')) m = m.replace(/0+$/, '').replace(/\.$/, '');
    return `${m}e${e}`;
  }
  let t = v.toPrecision(prec);
  if (t.includes('.')) t = t.replace(/0+$/, '').replace(/\.$/, '');
  return t;
}

export function formatNumber(v) {
  if (typeof v === 'bigint') return v.toString();
  if (Number.isNaN(v)) return 'nan';
  if (v === Infinity) return 'inf';
  if (v === -Infinity) return '-inf';
  if (Object.is(v, -0)) return '-0.0';
  const t = g14(v);
  if (!t.includes('.') && !t.includes('e')) return `${t}.0`; // Lua floats: 3.0 prints "3.0"
  return t;
}

export { g14 };

export function formatValue(v) {
  if (v === null || v === undefined) return 'nil';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'string') return v;
  if (typeof v === 'bigint' || typeof v === 'number') return formatNumber(v);
  if (v instanceof LuaFile) return 'userdata';
  if (v instanceof LuaTable) return 'table';
  if (v instanceof LuaClosure || v instanceof LuaNative) return 'function';
  return String(v);
}
