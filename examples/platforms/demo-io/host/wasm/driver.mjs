#!/usr/bin/env node
// Host-owned startup for the wasm-direct-node adapter: the host, not Laminar, owns process
// startup and the exit-status policy, exactly as the C, Go and TypeScript hosts own theirs.
import { readFileSync } from 'node:fs';
import { createProgram } from '../../laminar_generated/loader.mjs';
import * as operations from './host.mjs';

const bytes = readFileSync(new URL('../../laminar_generated/program.wasm', import.meta.url));
const program = createProgram(bytes, operations);
try {
    // `platformRun` returns the Driver.run exit code (0, 64, 65, 74) as an Int (bigint).
    process.exitCode = Number(program.platformRun());
} catch (error) {
    // A host fault, invalid value, lifecycle refusal or guest trap is not a checked error.
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 70;
}
