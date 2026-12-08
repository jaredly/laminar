// Host-owned startup for the stage-0 spike ts-node adapter. Exit policy mirrors the C and Go
// hosts: a fatal outcome is 70, and any handle still live after a successful run is 71.
import { platformRun } from '../../laminar_generated/program.js';
import { state } from './host.js';

declare const process: {
    stderr: { write(text: string): void };
    exitCode: number;
};

let code = 0;
let fatal = false;
try {
    code = platformRun();
} catch (error) {
    fatal = true;
    process.stderr.write(`fatal: ${error instanceof Error ? error.message : String(error)}\n`);
}
process.stderr.write(`leaks: db=${state.dbs.size} stmt=${state.stmts.size}\n`);
const leaked = state.dbs.size > 0 || state.stmts.size > 0;
process.exitCode = fatal ? 70 : leaked && code === 0 ? 71 : code;
