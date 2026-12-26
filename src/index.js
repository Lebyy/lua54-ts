export { createVM, LuaVM } from './vm.js';
export { compile } from './compiler.js';
export { parse } from './parser.js';
export { tokenize } from './lexer.js';
export { LuaTable, LuaClosure, LuaNative, LuaRuntimeError, formatValue } from './values.js';

import { createVM } from './vm.js';

/** Compile and run a Lua chunk; returns { result, output, vm }. */
export function run(source, options = {}) {
  const vm = createVM(source, options);
  const result = vm.run(options);
  return { result, output: vm.output, vm };
}
