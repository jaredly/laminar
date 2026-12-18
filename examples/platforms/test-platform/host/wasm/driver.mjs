#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { createProgram } from '../../laminar_generated/loader.mjs';
import * as operations from './host.mjs';

const bytes = readFileSync(new URL('../../laminar_generated/program.wasm', import.meta.url));
const program = createProgram(bytes, operations);
try {
    process.exitCode = Number(program.platformRun());
} catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 70;
}
