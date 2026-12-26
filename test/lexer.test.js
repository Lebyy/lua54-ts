import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, LuaSyntaxError } from '../src/lexer.js';

const vals = (src) => tokenize(src).map((t) => t.value);

test('lexer: integers, floats and hex literals', () => {
  const toks = tokenize('42 3.5 .5 1e3 0xff 0x10 9223372036854775807');
  assert.equal(toks[0].kind, 'int');
  assert.equal(toks[0].value, 42n);
  assert.equal(toks[1].kind, 'float');
  assert.equal(toks[1].value, 3.5);
  assert.equal(toks[2].value, 0.5);
  assert.equal(toks[3].value, 1000);
  assert.equal(toks[4].kind, 'int');
  assert.equal(toks[4].value, 255n);
  assert.equal(toks[4].value, BigInt(0xff));
  assert.equal(toks[6].kind, 'int');
  assert.equal(toks[6].value, 9223372036854775807n);
  const big = tokenize('9223372036854775808')[0];
  assert.equal(big.kind, 'float'); // decimal overflow becomes float in Lua 5.4
});

test('lexer: hex floats', () => {
  const t = tokenize('0x1p4 0x1.8p1 0xA');
  assert.equal(t[0].value, 16);
  assert.equal(t[1].value, 3);
  assert.equal(t[1].kind, 'float');
  assert.equal(t[2].value, 10n);
});

test('lexer: short strings with escapes', () => {
  assert.deepEqual(vals('"a\\nb" \'tab\\t\' "quote\\"" "hex\\x41" "dec\\65" "sk\\z  ip" "\\\\"'), [
    'a\nb', 'tab\t', 'quote"', 'hexA', 'decA', 'skip', '\\', '<eof>',
  ]);
  const long = tokenize('[[line1\nline2]]')[0];
  assert.equal(long.value, 'line1\nline2');
  const eq = tokenize('[=[a]=]')[0];
  assert.equal(eq.value, 'a');
});

test('lexer: comments and line numbers', () => {
  const src = '-- line comment\nlocal x = 1 --[[ long\ncomment ]] return x\ny';
  const toks = tokenize(src);
  const names = toks.filter((t) => t.type === 'name').map((t) => t.value);
  assert.deepEqual(names, ['x', 'x', 'y']);
  assert.equal(toks.find((t) => t.type === 'name' && t.value === 'y').line, 4);
});

test('lexer: operators, keywords and error cases', () => {
  const ops = tokenize('a // b .. c == d ~= e <= f >= g << h >> i ... j').filter((t) => t.type === 'op').map((t) => t.value);
  assert.deepEqual(ops, ['//', '..', '==', '~=', '<=', '>=', '<<', '>>', '...']);
  assert.equal(tokenize('and or not if then end function local return for while do end')[1].type, 'keyword');
  assert.throws(() => tokenize('"unterminated'), LuaSyntaxError);
  assert.throws(() => tokenize('1abc'), /malformed number/);
  assert.throws(() => tokenize('@'), /unexpected character/);
});
