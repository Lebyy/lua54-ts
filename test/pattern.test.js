import test from 'node:test';
import assert from 'node:assert/strict';
import { createVM } from '../src/index.js';
import { LuaRuntimeError } from '../src/values.js';

const vals = (src) => {
  const vm = createVM(src);
  vm.run();
  return vm.results;
};
const err = (src, re) => {
  const vm = createVM(src);
  assert.throws(() => vm.run(), (e) => e instanceof LuaRuntimeError && re.test(e.message));
};

test('find: plain vs pattern, init and captures', () => {
  assert.deepEqual(vals('return string.find("hello world", "o w")'), [5n, 7n]);
  assert.deepEqual(vals('return string.find("hello", "l", 4)'), [4n, 4n]);
  assert.deepEqual(vals('return string.find("hello", "z")'), []);
  assert.deepEqual(vals('return string.find("a.b", ".", 1, true)'), [2n, 2n]);
  assert.deepEqual(vals('return string.find("a.b", ".")'), [1n, 1n]);
  assert.deepEqual(vals('return string.find("key=value", "(%w+)=(%w+)")'), [1n, 9n, 'key', 'value']);
  assert.deepEqual(vals('return string.find("abc", "^b")'), []);
  assert.deepEqual(vals('return string.find("abc", "^a")'), [1n, 1n]);
});

test('find: position captures return 1-based integers', () => {
  assert.deepEqual(vals('return string.find("hello", "()ll()")'), [3n, 4n, 3n, 5n]);
});

test('match: full match, captures, anchored, init', () => {
  assert.deepEqual(vals('return string.match("hello world", "%w+")'), ['hello']);
  assert.deepEqual(vals('return string.match("key=value", "(%w+)=(%w+)")'), ['key', 'value']);
  assert.deepEqual(vals('return string.match("  trim  ", "^%s*(.-)%s*$")'), ['trim']);
  assert.deepEqual(vals('return string.match("abc123", "%a+(%d+)")'), ['123']);
  assert.deepEqual(vals('return string.match("abc", "^b")'), []);
  assert.deepEqual(vals('return string.match("a1b2", "%d", 3)'), ['2']);
});

test('classes, sets, ranges, complements', () => {
  assert.deepEqual(vals('return string.match("a1 _Z", "%a")'), ['a']);
  assert.deepEqual(vals('return string.match("a1 _Z", "%d")'), ['1']);
  assert.deepEqual(vals('return string.match("a1 _Z", "%u")'), ['Z']);
  assert.deepEqual(vals('return string.match("a1 _Z", "%l+")'), ['a']);
  assert.deepEqual(vals('return string.match("a1 _Z", "%s")'), [' ']);
  assert.deepEqual(vals('return string.match("a1 _Z", "%p")'), ['_']);
  assert.deepEqual(vals('return string.match("a1 _Z", "%w+")'), ['a1']);
  assert.deepEqual(vals('return string.match("a1 _Z", "%S+")'), ['a1']);
  assert.deepEqual(vals('return string.match("a1 _Z", "[%d_]+")'), ['1']);
  assert.deepEqual(vals('return string.match("abc123", "[a-c]+")'), ['abc']);
  assert.deepEqual(vals('return string.match("abc123", "[^a-z]+")'), ['123']);
  assert.deepEqual(vals('return string.match("deadBEEF", "%x+")'), ['deadBEEF']);
});

test('quantifiers: greedy, lazy, optional, plus', () => {
  assert.deepEqual(vals('return string.match("<<a><b>>", "<(.*)>")'), ['<a><b>']);
  assert.deepEqual(vals('return string.match("<<a><b>>", "<(.-)>")'), ['<a']);
  assert.deepEqual(vals('return string.match("x>ab<cd", ">(.-)<")'), ['ab']);
  assert.deepEqual(vals('return string.match("<<a><b>>", ">(.-)<")'), ['']);
  assert.deepEqual(vals('return string.match("aaa", "a*")'), ['aaa']);
  assert.deepEqual(vals('return string.match("aaa", "b*")'), ['']);
  assert.deepEqual(vals('return string.match("aaa", "a+")'), ['aaa']);
  assert.deepEqual(vals('return string.match("aaa", "a+$")'), ['aaa']);
  assert.deepEqual(vals('return string.match("color", "colou?r")'), ['color']);
  assert.deepEqual(vals('return string.match("colour", "colou?r")'), ['colour']);
  assert.deepEqual(vals('return string.match("aaa", "a-")'), ['']);
});

test('back-references, %b and %f', () => {
  assert.deepEqual(vals('return string.match("hello hello", "(%w+) %1")'), ['hello']);
  assert.deepEqual(vals('return string.match("a(b(c)d)e", "%b()")'), ['(b(c)d)']);
  assert.deepEqual(vals('return string.match("THE (quick) fox", "%f[%a]%a+")'), ['THE']);
  assert.deepEqual(vals('return string.match("one two", "%f[%w]%w+", 5)'), ['two']);
});

test('gmatch iterates all matches', () => {
  assert.deepEqual(vals(`
    local out = {}
    for word in string.gmatch("one two three", "%a+") do out[#out + 1] = word end
    return table.concat(out, ",")
  `), ['one,two,three']);
  assert.deepEqual(vals(`
    local out = {}
    for k, v in string.gmatch("a=1, b=2", "(%w+)=(%w+)") do out[#out + 1] = k .. ":" .. v end
    return table.concat(out, ";")
  `), ['a:1;b:2']);
  assert.deepEqual(vals(`
    local n = 0
    for _ in string.gmatch("", "x*") do n = n + 1 end
    return n
  `), [1n]);
});

test('gsub: string replacement with %0-%9 and %%, table, function, max count', () => {
  assert.deepEqual(vals('return string.gsub("hello world", "o", "0")'), ['hell0 w0rld', 2n]);
  assert.deepEqual(vals('return string.gsub("hello", "l+", "L")'), ['heLo', 1n]);
  assert.deepEqual(vals('return string.gsub("hello", "l", "L", 1)'), ['heLlo', 1n]);
  assert.deepEqual(vals('return string.gsub("a=1 b=2", "(%w+)=(%w+)", "%2=%1")'), ['1=a 2=b', 2n]);
  assert.deepEqual(vals('return string.gsub("abc", "%w", "[%0]")'), ['[a][b][c]', 3n]);
  assert.deepEqual(vals('return string.gsub("100%", "%%", " percent")'), ['100 percent', 1n]);
  assert.deepEqual(vals('return string.gsub("a b", " ", "%1")'), ['a b', 1n]);
  assert.deepEqual(vals(`
    local map = { one = "1", two = "2" }
    return string.gsub("one two three", "%w+", map)
  `), ['1 2 three', 3n]);
  assert.deepEqual(vals(`
    return string.gsub("1 2 3", "%d", function(d) return tostring(tonumber(d) * 10) end)
  `), ['10 20 30', 3n]);
  assert.deepEqual(vals('return string.gsub("abc", "b", "B")'), ['aBc', 1n]);
  assert.deepEqual(vals('return string.gsub("abc", "z", "Z")'), ['abc', 0n]);
});

test('gsub: function returning nil/false keeps the original text', () => {
  assert.deepEqual(vals('return string.gsub("abc", "%a", function(c) if c == "b" then return "B" end end)'), ['aBc', 3n]);
  assert.deepEqual(vals('return string.gsub("abc", "%a", function() return false end)'), ['abc', 3n]);
});

test('pattern errors are clear Lua errors', () => {
  err('return string.find("abc", "[a")', /malformed pattern/);
  err('return string.find("abc", "%")', /malformed pattern/);
  err('return string.match("abc", "(")', /unfinished capture/);
  err('return string.match("abc", "%1")', /invalid capture index/);
  err('return string.gsub("abc", "a", "%9")', /invalid capture index/);
});

test('patterns work under rewind', () => {
  const vm = createVM(`
    local s = "a1 b2 c3"
    local out, n = string.gsub(s, "%a%d", "[%0]")
    return out, n
  `);
  vm.run();
  assert.equal(vm.result, '[a1] [b2] [c3]');
  assert.equal(vm.results[1], 3n);
  assert.equal(vm.rewind(3), true);
  vm.run();
  assert.equal(vm.result, '[a1] [b2] [c3]');
});
