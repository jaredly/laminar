// Host-owned startup for the ts-node adapter. The generated module supplies the checked
// application wrapper and a module-local host configuration; this file owns process startup
// and exit-status policy, exactly as the C and Go hosts own their `main`.
import { platformRun, setHost } from '../../laminar_generated/program.js';

declare const process: {
    stdout: { write(text: string): void };
    stderr: { write(text: string): void };
    exitCode: number;
};

setHost({ stdout: (text) => process.stdout.write(text) });
try {
    process.exitCode = platformRun();
} catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    // The platform product convention reports an uncaught trap or panic as 70.
    process.exitCode = 70;
}
