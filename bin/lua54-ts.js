#!/usr/bin/env node
// Run a Lua file: lua54-ts script.lua [--trace]
import fs from 'node:fs';
import { createVM } from '../src/index.js';

const args = process.argv.slice(2);
const trace = args.includes('--trace');
const file = args.find((a) => !a.startsWith('--'));
if (!file) {
  console.error('usage: lua54-ts <file.lua> [--trace]');
  process.exit(2);
}
const source = fs.readFileSync(file, 'utf8');
const vm = createVM(source, { name: file });
if (trace) {
  while (!vm.done) {
    const info = vm.step();
    console.log(`${String(info.steps).padStart(4)} ${info.op.padEnd(10)} line ${String(info.line).padStart(3)} depth ${info.depth}`);
  }
} else {
  try {
    vm.run();
  } catch (e) {
    for (const line of vm.output) console.log(line);
    console.error(e.message);
    process.exit(1);
  }
}
for (const line of vm.output) console.log(line);
