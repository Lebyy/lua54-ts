// Lua 5.4 parser — recursive descent + Pratt expressions.
// Slice #6: generic `for`, varargs and goto/labels are in.

import { tokenize, LuaSyntaxError } from './lexer.js';

const BINARY_PREC = {
  or: [1, 1],
  and: [2, 2],
  '<': [3, 3], '>': [3, 3], '<=': [3, 3], '>=': [3, 3], '~=': [3, 3], '==': [3, 3],
  '|': [4, 4],
  '~': [5, 5],
  '&': [6, 6],
  '<<': [7, 7], '>>': [7, 7],
  '..': [9, 8],
  '+': [10, 10], '-': [10, 10],
  '*': [11, 11], '/': [11, 11], '//': [11, 11], '%': [11, 11],
  '^': [14, 13],
};
const UNARY_PREC = 12;
const UNARY_OPS = new Set(['not', '-', '#', '~']);

export function parse(source) {
  const tokens = tokenize(source);
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  const check = (type, value) => {
    const t = tokens[pos];
    if (!t || t.type !== type) return false;
    return value === undefined || t.value === value;
  };
  const accept = (type, value) => {
    if (check(type, value)) return tokens[pos++];
    return null;
  };
  const expect = (type, value) => {
    if (check(type, value)) return tokens[pos++];
    const t = peek();
    throw new LuaSyntaxError(`expected ${value === undefined ? type : `'${value}'`} near '${t.value}'`, t.line);
  };

  const isKeyword = (kw) => check('keyword', kw);
  const isOp = (op) => check('op', op);
  const acceptKeyword = (kw) => (isKeyword(kw) ? tokens[pos++] : null);
  const acceptOp = (op) => (isOp(op) ? tokens[pos++] : null);
  const expectOp = (op) => expect('op', op);

  function parseBlock() {
    const body = [];
    while (!check('eof')) {
      const t = peek();
      if (t.type === 'keyword' && ['end', 'else', 'elseif', 'until'].includes(t.value)) break;
      const stmt = parseStatement();
      if (stmt) body.push(stmt);
      if (stmt && stmt.type === 'Return') break;
    }
    return { type: 'Block', body };
  }

  function parseStatement() {
    const t = peek();
    if (t.type === 'op' && t.value === ';') { next(); return null; }
    if (t.type === 'keyword') {
      switch (t.value) {
        case 'local': {
          next();
          if (isKeyword('function')) {
            next();
            const name = expect('name').value;
            const func = parseFunctionBody(null, t.line);
            return { type: 'LocalFunction', name, func, line: t.line };
          }
          const names = [];
          const attribs = [];
          const parseName = () => {
            names.push(expect('name').value);
            let attrib = null;
            if (isOp('<')) {
              next();
              attrib = expect('name').value;
              expectOp('>');
              if (attrib !== 'close' && attrib !== 'const') throw new LuaSyntaxError(`unknown attribute '${attrib}'`, t.line);
            }
            attribs.push(attrib);
          };
          parseName();
          while (acceptOp(',')) parseName();
          let exprs = [];
          if (acceptOp('=')) exprs = parseExprList();
          return { type: 'Local', names, attribs, exprs, line: t.line };
        }
        case 'function': {
          next();
          let target = { type: 'Name', name: expect('name').value, line: t.line };
          while (acceptOp('.')) {
            const prop = expect('name').value;
            target = { type: 'Index', table: target, key: { type: 'String', value: prop, line: t.line }, line: t.line };
          }
          let methodName = null;
          if (acceptOp(':')) {
            methodName = expect('name').value;
            target = { type: 'Index', table: target, key: { type: 'String', value: methodName, line: t.line }, line: t.line };
          }
          const func = parseFunctionBody(methodName, t.line);
          return { type: 'Assign', targets: [target], exprs: [func], line: t.line };
        }
        case 'if': return parseIf();
        case 'while': {
          next();
          const cond = parseExpr();
          expect('keyword', 'do');
          const body = parseBlock();
          expect('keyword', 'end');
          return { type: 'While', cond, body, line: t.line };
        }
        case 'do': {
          next();
          const body = parseBlock();
          expect('keyword', 'end');
          return { type: 'Do', body, line: t.line };
        }
        case 'repeat': {
          next();
          const body = parseBlock();
          expect('keyword', 'until');
          const cond = parseExpr();
          return { type: 'Repeat', body, cond, line: t.line };
        }
        case 'for': {
          next();
          const first = expect('name').value;
          if (!isKeyword('in') && !check('op', ',')) {
            // numeric for: for i = start, stop[, step] do ... end
            const varName = first;
            expectOp('=');
          const start = parseExpr();
          expectOp(',');
          const stop = parseExpr();
          let step = null;
          if (acceptOp(',')) step = parseExpr();
            expect('keyword', 'do');
            const body = parseBlock();
            expect('keyword', 'end');
            return { type: 'ForNum', varName, start, stop, step, body, line: t.line };
          }
          const names = [first];
          while (acceptOp(',')) names.push(expect('name').value);
          expect('keyword', 'in');
          const exprs = parseExprList();
          expect('keyword', 'do');
          const body = parseBlock();
          expect('keyword', 'end');
          return { type: 'ForIn', names, exprs, body, line: t.line };
        }
        case 'return': {
          next();
          let exprs = [];
          if (!check('eof') && !(peek().type === 'keyword' && ['end', 'else', 'elseif', 'until'].includes(peek().value)) && !isOp(';')) {
            exprs = parseExprList();
          }
          acceptOp(';');
          return { type: 'Return', exprs, line: t.line };
        }
        case 'break': next(); return { type: 'Break', line: t.line };
        case 'goto': {
          next();
          const name = expect('name').value;
          return { type: 'Goto', name, line: t.line };
        }
        default: break;
      }
    }
    if (isOp('::')) {
      next();
      const name = expect('name').value;
      expectOp('::');
      return { type: 'Label', name, line: t.line };
    }

    // expression statement: call or assignment
    const first = parsePrefixExpr();
    if (isOp('=') || isOp(',')) {
      const targets = [first];
      while (acceptOp(',')) targets.push(parsePrefixExpr());
      expectOp('=');
      const exprs = parseExprList();
      return { type: 'Assign', targets, exprs, line: t.line };
    }
    if (first.type !== 'Call' && first.type !== 'MethodCall') throw new LuaSyntaxError('syntax error: expression is not a statement', t.line);
    return { type: 'CallStmt', expr: first, line: t.line };
  }

  function parseIf() {
    const startLine = peek().line;
    next(); // if
    const clauses = [];
    const cond = parseExpr();
    expect('keyword', 'then');
    clauses.push({ cond, body: parseBlock() });
    while (acceptKeyword('elseif')) {
      const c = parseExpr();
      expect('keyword', 'then');
      clauses.push({ cond: c, body: parseBlock() });
    }
    let elseBody = null;
    if (acceptKeyword('else')) elseBody = parseBlock();
    expect('keyword', 'end');
    return { type: 'If', clauses, elseBody, line: startLine };
  }

  function parseExprList() {
    const exprs = [parseExpr()];
    while (acceptOp(',')) exprs.push(parseExpr());
    return exprs;
  }

  const varargStack = [true]; // the main chunk is vararg

  function parseFunctionBody(methodName, line) {
    expectOp('(');
    const params = [];
    let isVararg = false;
    if (methodName) params.push('self');
    if (!isOp(')')) {
      for (;;) {
        if (isOp('...')) { next(); isVararg = true; break; }
        params.push(expect('name').value);
        if (!acceptOp(',')) break;
      }
    }
    expectOp(')');
    varargStack.push(isVararg);
    const body = parseBlock();
    varargStack.pop();
    expect('keyword', 'end');
    return { type: 'Function', params, isVararg, body, name: methodName || null, line };
  }

  function parseExpr(limit = 0) {
    let left;
    const t = peek();
    if ((t.type === 'op' || t.type === 'keyword') && UNARY_OPS.has(t.value)) {
      next();
      const arg = parseExpr(UNARY_PREC);
      left = { type: 'Unary', op: t.value, arg, line: t.line };
    } else {
      left = parseSimple();
    }
    for (;;) {
      const op = peek();
      const opText = op.type === 'op' || op.type === 'keyword' ? op.value : null;
      const prec = opText !== null ? BINARY_PREC[opText] : undefined;
      if (!prec || prec[0] <= limit) break;
      next();
      const right = parseExpr(prec[1]);
      left = { type: 'Binary', op: opText, left, right, line: op.line };
    }
    return left;
  }

  function parseSimple() {
    const t = peek();
    if (t.type === 'number') { next(); return { type: 'Number', kind: t.kind, value: t.value, line: t.line }; }
    if (t.type === 'string') { next(); return { type: 'String', value: t.value, line: t.line }; }
    if (t.type === 'keyword') {
      if (t.value === 'nil') { next(); return { type: 'Nil', line: t.line }; }
      if (t.value === 'true') { next(); return { type: 'True', line: t.line }; }
      if (t.value === 'false') { next(); return { type: 'False', line: t.line }; }
      if (t.value === 'function') {
        next();
        return parseFunctionBody(null, t.line);
      }
    }
    if (isOp('...')) {
      if (!varargStack[varargStack.length - 1]) throw new LuaSyntaxError("cannot use '...' outside a vararg function", t.line);
      next();
      return { type: 'Vararg', line: t.line };
    }
    if (isOp('{')) return parseTable();
    return parsePrefixExpr();
  }

  function parseTable() {
    const start = expectOp('{');
    const array = [];
    const fields = [];
    while (!isOp('}')) {
      if (isOp('[')) {
        next();
        const key = parseExpr();
        expectOp(']');
        expectOp('=');
        const value = parseExpr();
        fields.push({ key, value });
      } else if (peek().type === 'name' && tokens[pos + 1] && tokens[pos + 1].type === 'op' && tokens[pos + 1].value === '=') {
        const name = next().value;
        next(); // =
        const value = parseExpr();
        fields.push({ key: { type: 'String', value: name, line: start.line }, value });
      } else {
        array.push(parseExpr());
      }
      if (!acceptOp(',') && !acceptOp(';')) break;
    }
    expectOp('}');
    return { type: 'Table', array, fields, line: start.line };
  }

  function parsePrefixExpr() {
    let expr;
    const t = peek();
    if (t.type === 'name') {
      next();
      expr = { type: 'Name', name: t.value, line: t.line };
    } else if (isOp('(')) {
      next();
      const inner = parseExpr();
      expectOp(')');
      expr = { type: 'Paren', expr: inner, line: t.line };
    } else {
      throw new LuaSyntaxError(`unexpected symbol near '${t.value}'`, t.line);
    }
    for (;;) {
      if (isOp('.')) {
        next();
        const prop = expect('name').value;
        expr = { type: 'Index', table: expr, key: { type: 'String', value: prop, line: t.line }, line: t.line };
      } else if (isOp('[')) {
        next();
        const key = parseExpr();
        expectOp(']');
        expr = { type: 'Index', table: expr, key, line: t.line };
      } else if (isOp(':')) {
        next();
        const method = expect('name').value;
        const args = parseCallArgs();
        expr = { type: 'MethodCall', object: expr, method, args, line: t.line };
      } else if (isOp('(') || isOp('{') || peek().type === 'string') {
        const args = parseCallArgs();
        expr = { type: 'Call', fn: expr, args, line: t.line };
      } else {
        break;
      }
    }
    return expr;
  }

  function parseCallArgs() {
    const t = peek();
    if (isOp('(')) {
      next();
      const args = [];
      if (!isOp(')')) {
        args.push(parseExpr());
        while (acceptOp(',')) args.push(parseExpr());
      }
      expectOp(')');
      return args;
    }
    if (isOp('{')) return [parseTable()];
    if (t.type === 'string') { next(); return [{ type: 'String', value: t.value, line: t.line }]; }
    throw new LuaSyntaxError(`function arguments expected near '${t.value}'`, t.line);
  }

  const chunk = parseBlock();
  expect('eof');
  return { type: 'Chunk', body: chunk.body, isVararg: true };
}

export { LuaSyntaxError };
