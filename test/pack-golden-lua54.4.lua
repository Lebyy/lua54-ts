local out = {}
local function hex(s)
  return (s:gsub(".", function(ch) return string.format("%02x", string.byte(ch)) end))
end
local function repr(v)
  if type(v) == "string" then return string.format("%q", v) end
  return tostring(v)
end
-- args are given as {fmt, arg1, ...}; a table arg table.unpack is avoided by vararg
local function add(fmt, ...)
  local args, n = {...}, select('#', ...)
  local fmtargs = {}
  for i = 1, n do fmtargs[#fmtargs+1] = repr(args[i]) end
  local ok, res = pcall(string.pack, fmt, ...)
  local hexs = ok and hex(res) or "ERR"
  out[#out+1] = string.format("P\t%d\t%q\t%s\t%s", #out+1, fmt, table.concat(fmtargs, ","), hexs)
  if not ok then out[#out+1] = "PMSG\t" .. tostring(res) end
  local ok2, sz = pcall(string.packsize, fmt)
  out[#out+1] = string.format("S\t%d\t%q\t%s", #out+1, fmt, ok2 and tostring(sz) or "ERR")
  if not ok2 then out[#out+1] = "SMSG\t" .. tostring(sz) end
end

-- integers, signed and unsigned
add("b", 0); add("b", 1); add("b", 127); add("b", -128); add("b", -1)
add("B", 0); add("B", 255)
add("h", 0x1234); add("h", -2); add("H", 65535)
add("l", 0x12345678); add("l", -1); add("L", 0x123456789abcdef0)
add("j", math.mininteger); add("j", math.maxinteger); add("J", -1)
add("i1", -5); add("i2", -300); add("i3", -70000); add("i4", -70000); add("i8", -1); add("i16", -2)
add("I1", 200); add("I2", 60000); add("I4", 4000000000); add("I8", -1); add("I16", 2)
add("T", 0); add("T", 0x12345678)
-- floats
add("f", 1.5); add("f", -0.5); add("d", 1.5); add("d", 0.1); add("n", 3.25)
add("<f", 1.5); add(">f", 1.5); add("<d", 1.5); add(">d", 1.5); add("=d", 1.5)
add("<i2", 0x1234); add(">i2", 0x1234); add("=i2", 0x1234)
add("<i4", 0x01020304); add(">i4", 0x01020304)
-- strings
add("s1", "hi"); add("s4", "hello"); add("s8", "world"); add("s", "abc"); add("s16", "")
add("c3", "ab"); add("c5", "abc"); add("c0", ""); add("z", "hello"); add("z", "")
-- padding / alignment
add("x"); add("xx"); add("bxb", 1, 2); add("bXi4b", 1, 2)
add("!4i4i4", 1, 2); add("!8i4i4", 1, 2); add("!1i4i4", 1, 2); add("i4i4", 1, 2)
add("!8<i4Xi8", 1, 2); add("!8<bXd", 1, 2.5); add("!4<bXi4b", 1, 2)
add("!8<i4bXi8i8", 1, 2, 3); add("!16<i8b", 1, 2)
-- errors
add("i1", 200); add("I1", -1); add("c3", "abcd"); add("z", "a\0b")
add("i17", 1); add("c", "x"); add("q", 1); add("Xc3", "a"); add("X", 1)
add("!3i4", 1); add("i4")
add("!0i4", 1)
print(table.concat(out, "\n"))
