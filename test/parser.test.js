import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/parser.js';
import { LuaSyntaxError } from '../src/lexer.js';

test('parser: expression precedence', () => {
  const bin = (src) => parse(`return ${src}`).body[0].exprs[0];
  const e = bin('1 + 2 * 3');
  assert.equal(e.op, '+');
  assert.equal(e.right.op, '*');
  const pow = bin('2 ^ 3 ^ 2');
  assert.equal(pow.op, '^');
  assert.equal(pow.right.op, '^'); // right associative
  const neg = bin('-2 ^ 2');
  assert.equal(neg.type, 'Unary');
  assert.equal(neg.op, '-');
  assert.equal(neg.arg.op, '^'); // -(2^2)
  const cmp = bin('a < b and c or d');
  assert.equal(cmp.op, 'or');
  assert.equal(cmp.left.op, 'and');
  const concat = bin('"a" .. "b" .. "c"');
  assert.equal(concat.right.op, '..'); // right associative
});

test('parser: statements and function forms', () => {
  const ast = parse(`
    local x, y = 1, 2
    x, y = y, x
    if x then x = 1 elseif y then x = 2 else x = 3 end
    for i = 1, 10, 2 do x = x + i end
    while x > 0 do x = x - 1 end
    repeat x = x + 1 until x > 3
    function m.n.f(a, b) return a + b end
    function m.n:g(v) return self[v] end
    local function h() return x end
    return h
  `);
  const kinds = ast.body.map((s) => s.type);
  assert.deepEqual(kinds, ['Local', 'Assign', 'If', 'ForNum', 'While', 'Repeat', 'Assign', 'Assign', 'LocalFunction', 'Return']);
  const methodDecl = ast.body[7];
  assert.equal(methodDecl.exprs[0].params[0], 'self');
});

test('parser: table constructors', () => {
  const t = parse('t = {1, 2, a = 3, [k] = 4, "x"}').body[0].exprs[0];
  assert.equal(t.array.length, 3);
  assert.equal(t.fields.length, 2);
  assert.equal(t.fields[0].key.value, 'a');
});

test('parser: goto/labels parse, malformed input errors', () => {
  assert.equal(parse('for k, v in pairs(t) do end').body[0].type, 'ForIn');
  assert.equal(parse('local function f(...) end').body[0].func.isVararg, true);
  assert.equal(parse('goto done').body[0].type, 'Goto');
  assert.equal(parse('::done::').body[0].type, 'Label');
  assert.throws(() => parse('x ='), LuaSyntaxError);
  assert.throws(() => parse('local = 1'), LuaSyntaxError);
});
