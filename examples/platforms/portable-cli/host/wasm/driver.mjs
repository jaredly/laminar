#!/usr/bin/env node
// Host-owned startup for the wasm-direct-node adapter. The generated loader supplies the checked
// application wrapper; this file owns process startup and exit-status policy, exactly as the C,
// Go and TypeScript hosts own theirs. Node is needed to execute this host, not to build it.
import { readFileSync } from 'node:fs';
import { createProgram } from '../../laminar_generated/loader.mjs';
import * as operations from './host.mjs';

const bytes = readFileSync(new URL('../../laminar_generated/program.wasm', import.meta.url));
const program = createProgram(bytes, operations);
try {
    process.exitCode = Number(program.platformRun());
} catch (error) {
    // A host fault, invalid value, lifecycle refusal or guest trap is not a checked error.
    // The platform product convention reports an unexpected failure as 70.
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 70;
}
