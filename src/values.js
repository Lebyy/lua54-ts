// Lua runtime values. Primitives are native JS: null (nil), boolean, bigint
// (Lua integer), number (Lua float), string. Tables/closures/natives are objects.

export class LuaTable {
  constructor() {
    this.entries = new Map();
    this.metatable = null;
  }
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
  if (v instanceof LuaTable) return 'table';
  if (v instanceof LuaClosure || v instanceof LuaNative) return 'function';
  if (v instanceof LuaThread) return 'thread';
  return 'userdata';
}

export function truthy(v) {
  return v !== null && v !== undefined && v !== false;
}

export function formatNumber(v) {
  if (typeof v === 'bigint') return v.toString();
  if (Number.isNaN(v)) return 'nan';
  if (v === Infinity) return 'inf';
  if (v === -Infinity) return '-inf';
  if (Object.is(v, -0)) return '-0.0';
  if (Number.isInteger(v) && Math.abs(v) < 1e15) return `${v}.0`; // Lua floats: 3.0 prints "3.0"
  return String(v);
}

export function formatValue(v) {
  if (v === null || v === undefined) return 'nil';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'string') return v;
  if (typeof v === 'bigint' || typeof v === 'number') return formatNumber(v);
  if (v instanceof LuaTable) return 'table';
  if (v instanceof LuaClosure || v instanceof LuaNative) return 'function';
  return String(v);
}
