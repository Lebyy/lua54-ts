// Lua 5.4 subset → stack bytecode. Locals live in per-frame cells (so upvalues
// can share them), operands on a per-frame stack. One instruction per source
// step, with line info for inspect().

import { parse, LuaSyntaxError } from './parser.js';

class FuncState {
  constructor(parent, name, params = [], isVararg = false) {
    this.parent = parent;
    this.labels = new Map();   // name -> code index
    this.gotos = [];           // { name, pc, line, depth, locals }
    this.blockStack = [];      // active blocks for scope validation
    this.proto = {
      name: name || null,
      params: [...params],
      isVararg: !!isVararg,
      code: [],
      consts: [],
      nslots: 0,
      slotNames: [],
      slotStart: [],
      slotEnd: [],
      upvalues: [],
    };
    this.locals = [];
    this.depth = 0;
    this.nextSlot = 0;
    this.maxSlot = 0;
    this.constMap = new Map();
    this.loopStack = [];
    this.tbc = [];
    for (const p of params) this.declareLocal(p);
  }

  allocSlot(name = null) {
    const slot = this.nextSlot++;
    if (this.nextSlot > this.maxSlot) this.maxSlot = this.nextSlot;
    if (name !== null) this.proto.slotNames[slot] = name;
    return slot;
  }

  declareLocal(name, attrib = null) {
    const slot = this.allocSlot(name);
    if (this.proto.slotStart[slot] === undefined) this.proto.slotStart[slot] = this.proto.code.length;
    this.proto.slotEnd[slot] = Infinity;
    this.locals.push({ name, slot, depth: this.depth, attrib });
    return slot;
  }

  findLocal(name) {
    for (let i = this.locals.length - 1; i >= 0; i -= 1) {
      if (this.locals[i].name === name) return this.locals[i];
    }
    return null;
  }

  addUpvalue(name, spec) {
    const existing = this.proto.upvalues.findIndex((u) => u.name === name);
    if (existing !== -1) return existing;
    this.proto.upvalues.push({ name, ...spec });
    return this.proto.upvalues.length - 1;
  }

  emit(op, a = 0, b = 0, line = 0) {
    this.proto.code.push({ op, a, b, line });
    return this.proto.code.length - 1;
  }

  addConst(entry) {
    const key = entry.kind === 'proto' ? null : `${entry.kind}:${String(entry.value)}`;
    if (key !== null && this.constMap.has(key)) return this.constMap.get(key);
    const index = this.proto.consts.length;
    this.proto.consts.push(entry);
    if (key !== null) this.constMap.set(key, index);
    return index;
  }

  enterBlock() { this.depth += 1; }

  leaveBlock() {
    const d = this.depth;
    for (let i = this.tbc.length - 1; i >= 0; i -= 1) {
      if (this.tbc[i].depth >= d) {
        this.emit('CLOSE', this.tbc[i].slot, 0, this.tbc[i].line);
        this.tbc.splice(i, 1);
      }
    }
    while (this.locals.length && this.locals[this.locals.length - 1].depth >= this.depth) {
      const loc = this.locals.pop();
      if (this.proto.slotEnd[loc.slot] === Infinity) this.proto.slotEnd[loc.slot] = this.proto.code.length;
    }
    this.depth -= 1;
  }
}

export function compile(source, { chunkName = '<chunk>' } = {}) {
  const ast = parse(source);
  const fs = new FuncState(null, chunkName, [], ast.isVararg);
  compileBlock(fs, ast.body);
  fs.emit('RET', 0, 0, 0);
  resolveGotos(fs);
  fs.proto.nslots = Math.max(fs.maxSlot, fs.nextSlot, fs.proto.params.length);
  return fs.proto;
}

// Resolve `goto` targets and reject jumps into the scope of a local that is
// not visible at the goto. A label's visibility is the set of locals active
// where it is declared; a backward jump is always safe because the locals at
// the label already existed when control passed the label the first time.
function resolveGotos(fs) {
  for (const g of fs.gotos) {
    const label = fs.labels.get(g.name);
    if (label === undefined) throw new LuaSyntaxError(`no visible label '${g.name}' for goto`, g.line);
    fs.proto.code[g.pc].a = label.pc;
    // A forward jump must not enter the scope of a local declared between the
    // goto and the label: that local would be read before it was assigned.
    if (label.pc > g.pc) {
      const visible = new Set(g.locals.map((l) => l.name));
      for (const name of label.locals) {
        if (!visible.has(name)) {
          throw new LuaSyntaxError(`jumps into the scope of local '${name}'`, g.line);
        }
      }
    }
  }
}

function resolveUpvalue(fs, name) {
  if (!fs.parent) return null;
  const local = fs.parent.findLocal(name);
  if (local) return fs.addUpvalue(name, { fromLocalSlot: local.slot, attrib: local.attrib || null });
  const up = resolveUpvalue(fs.parent, name);
  if (up !== null) return fs.addUpvalue(name, { fromUpvalue: up, attrib: fs.parent.proto.upvalues[up] ? fs.parent.proto.upvalues[up].attrib : null });
  return null;
}

function resolveVar(fs, name) {
  const local = fs.findLocal(name);
  if (local) return { kind: 'local', slot: local.slot, attrib: local.attrib };
  const up = resolveUpvalue(fs, name);
  if (up !== null) {
    const desc = fs.proto.upvalues[up];
    return { kind: 'upvalue', index: up, attrib: desc ? desc.attrib : null };
  }
  return { kind: 'global' };
}

function constInt(fs, n) {
  return fs.addConst({ kind: 'int', value: BigInt(n) });
}

function compileBlock(fs, stmts) {
  for (const stmt of stmts) compileStmt(fs, stmt);
}

function evalExprsToTemps(fs, exprs, need, line) {
  const temps = [];
  for (let i = 0; i < need; i += 1) temps.push(fs.allocSlot());
  const m = exprs.length;
  if (m === 0) {
    for (let i = 0; i < need; i += 1) {
      fs.emit('NIL', 0, 0, line);
      fs.emit('SETLOCAL', temps[i], 0, line);
    }
    return temps;
  }
  for (let i = 0; i < m - 1; i += 1) {
    compileExpr(fs, exprs[i]);
    if (i < need) fs.emit('SETLOCAL', temps[i], 0, line);
    else fs.emit('POP', 0, 0, line);
  }
  const last = exprs[m - 1];
  const tailWant = need - (m - 1);
  if (tailWant > 0) {
    if (isMultiExpr(last)) {
      compileMultiExpr(fs, last, -1, line);
      fs.emit('ADJUST', tailWant, 0, line);
      for (let idx = need - 1; idx >= m - 1; idx -= 1) fs.emit('SETLOCAL', temps[idx], 0, line);
    } else {
      compileExpr(fs, last);
      fs.emit('SETLOCAL', temps[m - 1], 0, line);
      for (let idx = m; idx < need; idx += 1) {
        fs.emit('NIL', 0, 0, line);
        fs.emit('SETLOCAL', temps[idx], 0, line);
      }
    }
  } else {
    compileExpr(fs, last);
    fs.emit('POP', 0, 0, line);
  }
  return temps;
}

function isMultiExpr(e) {
  return !!e && (e.type === 'Call' || e.type === 'MethodCall' || e.type === 'Vararg');
}

// Compile an expression that can expand to several values (call or `...`).
// want = -1 keeps all values on the stack and records the count in
// frame.pendingCount; want >= 0 adjusts the stack to exactly that many.
function compileMultiExpr(fs, expr, want, line) {
  if (expr.type === 'Vararg') {
    fs.emit('VARARG', 0, 0, expr.line || line);
    if (want >= 0) fs.emit('ADJUST', want, 0, expr.line || line);
    return;
  }
  compileCallExpr(fs, expr, want);
}

function compileCallExpr(fs, expr, nres) {
  const line = expr.line || 0;
  if (expr.type === 'Call') {
    compileExpr(fs, expr.fn);
    let argc = expr.args.length;
    for (let i = 0; i < expr.args.length; i += 1) {
      const arg = expr.args[i];
      if (i === expr.args.length - 1 && isMultiExpr(arg)) {
        compileMultiExpr(fs, arg, -1, line);
        // negative argc = pendingCount + (-argc - 1) fixed arguments
        argc = -(i + 1);
      } else {
        compileExpr(fs, arg);
      }
    }
    fs.emit('CALL', argc, nres, line);
    return;
  }
  if (expr.type === 'MethodCall') {
    compileExpr(fs, expr.object);
    fs.emit('DUP', 0, 0, line);
    fs.emit('CONST', fs.addConst({ kind: 'string', value: expr.method }), 0, line);
    fs.emit('GETTABLE', 0, 0, line); // stack: [object, function]
    fs.emit('SWAP', 0, 0, line); // -> [function, object(self)]
    let argc = expr.args.length + 1;
    for (let i = 0; i < expr.args.length; i += 1) {
      const arg = expr.args[i];
      if (i === expr.args.length - 1 && isMultiExpr(arg)) {
        compileMultiExpr(fs, arg, -1, line);
        argc = -(i + 2); // pendingCount plus self and the earlier args
      } else {
        compileExpr(fs, arg);
      }
    }
    fs.emit('CALL', argc, nres, line);
    return;
  }
  throw new LuaSyntaxError('call expected', line);
}

function compileStmt(fs, stmt) {
  const line = stmt.line || 0;
  switch (stmt.type) {
    case 'Local': {
      const temps = evalExprsToTemps(fs, stmt.exprs, stmt.names.length, line);
      for (let i = 0; i < stmt.names.length; i += 1) {
        const slot = fs.declareLocal(stmt.names[i], stmt.attribs ? stmt.attribs[i] : null);
        fs.emit('GETLOCAL', temps[i], 0, line);
        fs.emit('SETLOCAL', slot, 0, line);
        if (stmt.attribs && stmt.attribs[i] === 'close') {
          fs.emit('TBC', slot, 0, line);
          fs.tbc.push({ slot, depth: fs.depth, line });
        }
      }
      break;
    }
    case 'LocalFunction': {
      const slot = fs.declareLocal(stmt.name);
      const proto = compileFunction(fs, stmt.func, stmt.name);
      fs.emit('CLOSURE', fs.addConst({ kind: 'proto', value: proto }), 0, line);
      fs.emit('SETLOCAL', slot, 0, line);
      break;
    }
    case 'Assign': {
      const temps = evalExprsToTemps(fs, stmt.exprs, stmt.targets.length, line);
      for (let i = 0; i < stmt.targets.length; i += 1) {
        storeTarget(fs, stmt.targets[i], () => fs.emit('GETLOCAL', temps[i], 0, line), line);
      }
      break;
    }
    case 'CallStmt': {
      compileCallExpr(fs, stmt.expr, 0);
      break;
    }
    case 'Do': {
      fs.enterBlock();
      compileBlock(fs, stmt.body.body);
      fs.leaveBlock();
      break;
    }
    case 'If': {
      const endJumps = [];
      let hadElseOrFinal = false;
      for (let ci = 0; ci < stmt.clauses.length; ci += 1) {
        const clause = stmt.clauses[ci];
        compileExpr(fs, clause.cond);
        const jf = fs.emit('JMPFALSE', -1, 0, clause.cond.line || line);
        fs.enterBlock();
        compileBlock(fs, clause.body.body);
        fs.leaveBlock();
        const last = ci === stmt.clauses.length - 1 && !stmt.elseBody;
        if (!last) {
          endJumps.push(fs.emit('JMP', -1, 0, line));
        } else {
          hadElseOrFinal = true;
        }
        fs.proto.code[jf].a = fs.proto.code.length;
      }
      if (stmt.elseBody) {
        fs.enterBlock();
        compileBlock(fs, stmt.elseBody.body);
        fs.leaveBlock();
      }
      const end = fs.proto.code.length;
      for (const j of endJumps) fs.proto.code[j].a = end;
      void hadElseOrFinal;
      break;
    }
    case 'While': {
      const start = fs.proto.code.length;
      compileExpr(fs, stmt.cond);
      const exit = fs.emit('JMPFALSE', -1, 0, stmt.cond.line || line);
      fs.loopStack.push({ breaks: [] });
      fs.enterBlock();
      compileBlock(fs, stmt.body.body);
      fs.leaveBlock();
      fs.emit('JMP', start, 0, line);
      const end = fs.proto.code.length;
      fs.proto.code[exit].a = end;
      for (const br of fs.loopStack.pop().breaks) fs.proto.code[br].a = end;
      break;
    }
    case 'Repeat': {
      fs.loopStack.push({ breaks: [] });
      fs.enterBlock();
      const start = fs.proto.code.length;
      compileBlock(fs, stmt.body.body);
      compileExpr(fs, stmt.cond);
      fs.emit('JMPFALSE', start, 0, stmt.cond.line || line);
      fs.leaveBlock();
      const end = fs.proto.code.length;
      for (const br of fs.loopStack.pop().breaks) fs.proto.code[br].a = end;
      break;
    }
    case 'ForNum': {
      const fSlot = fs.allocSlot();
      const limSlot = fs.allocSlot();
      const stepSlot = fs.allocSlot();
      compileExpr(fs, stmt.start);
      fs.emit('SETLOCAL', fSlot, 0, line);
      compileExpr(fs, stmt.stop);
      fs.emit('SETLOCAL', limSlot, 0, line);
      if (stmt.step) compileExpr(fs, stmt.step);
      else { fs.emit('CONST', constInt(fs, 1), 0, line); }
      fs.emit('SETLOCAL', stepSlot, 0, line);

      const cond = fs.proto.code.length;
      fs.emit('GETLOCAL', stepSlot, 0, line);
      fs.emit('CONST', constInt(fs, 0), 0, line);
      fs.emit('LT', 0, 0, line); // step < 0 ?
      const jToPos = fs.emit('JMPFALSE', -1, 0, line);
      // negative step: exit when f < lim
      fs.emit('GETLOCAL', fSlot, 0, line);
      fs.emit('GETLOCAL', limSlot, 0, line);
      fs.emit('LT', 0, 0, line);
      const exitA = fs.emit('JMPTRUE', -1, 0, line);
      const toBodyA = fs.emit('JMP', -1, 0, line);
      // positive step: exit when lim < f
      const pos = fs.proto.code.length;
      fs.proto.code[jToPos].a = pos;
      fs.emit('GETLOCAL', limSlot, 0, line);
      fs.emit('GETLOCAL', fSlot, 0, line);
      fs.emit('LT', 0, 0, line);
      const exitB = fs.emit('JMPTRUE', -1, 0, line);

      const body = fs.proto.code.length;
      fs.proto.code[toBodyA].a = body;
      fs.loopStack.push({ breaks: [] });
      fs.enterBlock();
      const varSlot = fs.declareLocal(stmt.varName);
      fs.emit('LOCALNEW', varSlot, 0, line); // Lua 5.4: fresh loop variable per iteration
      fs.emit('GETLOCAL', fSlot, 0, line);
      fs.emit('SETLOCAL', varSlot, 0, line);
      compileBlock(fs, stmt.body.body);
      fs.leaveBlock();

      fs.emit('GETLOCAL', fSlot, 0, line);
      fs.emit('GETLOCAL', stepSlot, 0, line);
      fs.emit('ADD', 0, 0, line);
      fs.emit('SETLOCAL', fSlot, 0, line);
      fs.emit('JMP', cond, 0, line);

      const end = fs.proto.code.length;
      fs.proto.code[exitA].a = end;
      fs.proto.code[exitB].a = end;
      for (const br of fs.loopStack.pop().breaks) fs.proto.code[br].a = end;
      break;
    }
    case 'ForIn': {
      // iterator protocol: f, s, ctrl = explist; while true do k... = f(s, ctrl) ...
      const fSlot = fs.allocSlot();
      const sSlot = fs.allocSlot();
      const cSlot = fs.allocSlot();
      const temps = evalExprsToTemps(fs, stmt.exprs, 3, line);
      fs.emit('GETLOCAL', temps[0], 0, line);
      fs.emit('SETLOCAL', fSlot, 0, line);
      fs.emit('GETLOCAL', temps[1], 0, line);
      fs.emit('SETLOCAL', sSlot, 0, line);
      fs.emit('GETLOCAL', temps[2], 0, line);
      fs.emit('SETLOCAL', cSlot, 0, line);

      const cond = fs.proto.code.length;
      fs.emit('GETLOCAL', fSlot, 0, line);
      fs.emit('GETLOCAL', sSlot, 0, line);
      fs.emit('GETLOCAL', cSlot, 0, line);
      fs.emit('CALL', 2, -1, line);
      fs.emit('ADJUST', stmt.names.length, 0, line);
      const varSlots = [];
      for (let i = 0; i < stmt.names.length; i += 1) varSlots.push(fs.allocSlot());
      for (let i = stmt.names.length - 1; i >= 0; i -= 1) fs.emit('SETLOCAL', varSlots[i], 0, line);
      fs.emit('GETLOCAL', varSlots[0], 0, line);
      fs.emit('JMPFALSE', -1, 0, line);
      const exitA = fs.proto.code.length - 1;
      // update control variable from the first result
      fs.emit('GETLOCAL', varSlots[0], 0, line);
      fs.emit('SETLOCAL', cSlot, 0, line);

      fs.loopStack.push({ breaks: [] });
      fs.enterBlock();
      const locals = [];
      for (const name of stmt.names) {
        const slot = fs.declareLocal(name);
        locals.push(slot);
      }
      for (let i = 0; i < locals.length; i += 1) {
        fs.emit('GETLOCAL', varSlots[i], 0, line);
        fs.emit('SETLOCAL', locals[i], 0, line);
      }
      compileBlock(fs, stmt.body.body);
      fs.leaveBlock();

      fs.emit('JMP', cond, 0, line);
      const end = fs.proto.code.length;
      fs.proto.code[exitA].a = end;
      for (const br of fs.loopStack.pop().breaks) fs.proto.code[br].a = end;
      break;
    }
    case 'Return': {
      for (let i = fs.tbc.length - 1; i >= 0; i -= 1) {
        fs.emit('CLOSE', fs.tbc[i].slot, 0, line);
      }
      fs.tbc = [];
      if (stmt.exprs.length === 0) {
        fs.emit('RET', 0, 0, line);
      } else if (isMultiExpr(stmt.exprs[stmt.exprs.length - 1])) {
        for (let i = 0; i < stmt.exprs.length - 1; i += 1) compileExpr(fs, stmt.exprs[i]);
        compileMultiExpr(fs, stmt.exprs[stmt.exprs.length - 1], -1, line);
        fs.emit('RET', -1, 0, line);
      } else {
        for (const expr of stmt.exprs) compileExpr(fs, expr);
        fs.emit('RET', stmt.exprs.length, 0, line);
      }
      break;
    }
    case 'Label': {
      if (fs.labels.has(stmt.name)) throw new LuaSyntaxError(`label '${stmt.name}' already defined`, line);
      fs.labels.set(stmt.name, {
        pc: fs.proto.code.length,
        locals: fs.locals.map((l) => l.name),
      });
      break;
    }
    case 'Goto': {
      fs.gotos.push({
        name: stmt.name, pc: fs.emit('JMP', -1, 0, line), line,
        depth: fs.depth, locals: fs.locals.map((l) => ({ name: l.name, depth: l.depth })),
      });
      break;
    }
    case 'Break': {
      const loop = fs.loopStack[fs.loopStack.length - 1];
      if (!loop) throw new LuaSyntaxError('break outside loop', line);
      loop.breaks.push(fs.emit('JMP', -1, 0, line));
      break;
    }
    default:
      throw new LuaSyntaxError(`unsupported statement ${stmt.type}`, line);
  }
}

function storeTarget(fs, target, emitValue, line) {
  if (target.type === 'Name') {
    const res = resolveVar(fs, target.name);
    if (res.kind === 'local') {
      if (res.attrib === 'const') throw new LuaSyntaxError(`attempt to assign to const variable '${target.name}'`, target.line || line);
      emitValue();
      fs.emit('SETLOCAL', res.slot, 0, line);
    } else if (res.kind === 'upvalue') {
      if (res.attrib === 'const') throw new LuaSyntaxError(`attempt to assign to const variable '${target.name}'`, target.line || line);
      emitValue();
      fs.emit('SETUPVAL', res.index, 0, line);
    } else {
      emitValue();
      fs.emit('SETGLOBAL', fs.addConst({ kind: 'string', value: target.name }), 0, line);
    }
    return;
  }
  if (target.type === 'Index') {
    compileExpr(fs, target.table);
    compileExpr(fs, target.key);
    emitValue();
    fs.emit('SETTABLE', 0, 0, line);
    fs.emit('POP', 0, 0, line);
    return;
  }
  throw new LuaSyntaxError('cannot assign to this expression', target.line || line);
}

function compileFunction(parent, fnNode, nameHint) {
  const fs = new FuncState(parent, fnNode.name || nameHint || null, fnNode.params, fnNode.isVararg);
  compileBlock(fs, fnNode.body.body);
  for (let i = fs.tbc.length - 1; i >= 0; i -= 1) fs.emit('CLOSE', fs.tbc[i].slot, 0, fnNode.line || 0);
  fs.tbc = [];
  fs.emit('RET', 0, 0, fnNode.line || 0);
  resolveGotos(fs);
  fs.proto.nslots = Math.max(fs.maxSlot, fs.nextSlot, fnNode.params.length);
  return fs.proto;
}

const BIN_OPS = {
  '+': 'ADD', '-': 'SUB', '*': 'MUL', '/': 'DIV', '//': 'IDIV', '%': 'MOD', '^': 'POW',
  '..': 'CAT', '==': 'EQ', '~=': 'NE', '<': 'LT', '<=': 'LE', '>': 'GT', '>=': 'GE',
  '&': 'BAND', '|': 'BOR', '~': 'BXOR', '<<': 'SHL', '>>': 'SHR',
};

function compileExpr(fs, expr) {
  const line = expr.line || 0;
  switch (expr.type) {
    case 'Nil': fs.emit('NIL', 0, 0, line); break;
    case 'True': fs.emit('TRUE', 0, 0, line); break;
    case 'False': fs.emit('FALSE', 0, 0, line); break;
    case 'Number':
      fs.emit('CONST', fs.addConst({ kind: expr.kind, value: expr.value }), 0, line);
      break;
    case 'String':
      fs.emit('CONST', fs.addConst({ kind: 'string', value: expr.value }), 0, line);
      break;
    case 'Name': {
      const res = resolveVar(fs, expr.name);
      if (res.kind === 'local') fs.emit('GETLOCAL', res.slot, 0, line);
      else if (res.kind === 'upvalue') fs.emit('GETUPVAL', res.index, 0, line);
      else fs.emit('GETGLOBAL', fs.addConst({ kind: 'string', value: expr.name }), 0, line);
      break;
    }
    case 'Paren': compileExpr(fs, expr.expr); break;
    case 'Unary': {
      compileExpr(fs, expr.arg);
      const map = { '-': 'UNM', not: 'NOT', '#': 'LEN', '~': 'BNOT' };
      fs.emit(map[expr.op], 0, 0, line);
      break;
    }
    case 'Binary': {
      if (expr.op === 'and' || expr.op === 'or') {
        compileExpr(fs, expr.left);
        fs.emit('DUP', 0, 0, line);
        const j = fs.emit(expr.op === 'and' ? 'JMPFALSE' : 'JMPTRUE', -1, 0, line);
        fs.emit('POP', 0, 0, line);
        compileExpr(fs, expr.right);
        fs.proto.code[j].a = fs.proto.code.length;
        break;
      }
      compileExpr(fs, expr.left);
      compileExpr(fs, expr.right);
      fs.emit(BIN_OPS[expr.op], 0, 0, line);
      break;
    }
    case 'Table': {
      fs.emit('NEWTABLE', 0, 0, line);
      for (let i = 0; i < expr.array.length; i += 1) {
        const item = expr.array[i];
        if (i === expr.array.length - 1 && isMultiExpr(item)) {
          compileMultiExpr(fs, item, -1, line);
          fs.emit('TAPPEND', i + 1, 0, item.line || line);
        } else {
          fs.emit('CONST', constInt(fs, i + 1), 0, line);
          compileExpr(fs, item);
          fs.emit('SETTABLE', 0, 0, item.line || line); // leaves table
        }
      }
      for (const field of expr.fields) {
        if (field.key.type === 'String') {
          compileExpr(fs, field.value);
          fs.emit('SETTABLE_K', fs.addConst({ kind: 'string', value: field.key.value }), 0, line);
        } else {
          compileExpr(fs, field.key);
          compileExpr(fs, field.value);
          fs.emit('SETTABLE', 0, 0, line);
        }
      }
      break;
    }
    case 'Function': {
      const proto = compileFunction(fs, expr, null);
      fs.emit('CLOSURE', fs.addConst({ kind: 'proto', value: proto }), 0, line);
      break;
    }
    case 'Index': {
      compileExpr(fs, expr.table);
      compileExpr(fs, expr.key);
      fs.emit('GETTABLE', 0, 0, line);
      break;
    }
    case 'Call':
    case 'MethodCall':
      compileCallExpr(fs, expr, 1);
      break;
    case 'Vararg':
      fs.emit('VARARG', 0, 0, line);
      fs.emit('ADJUST', 1, 0, line);
      break;
    default:
      throw new LuaSyntaxError(`unsupported expression ${expr.type}`, line);
  }
}
