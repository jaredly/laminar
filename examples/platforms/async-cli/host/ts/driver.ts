// Host-owned startup for the async ts-node adapter. The generated module drives the
// cooperative scheduler inside each exported wrapper, which gives a promise, so this driver only
// owns process startup and the fatal-exit convention.
import { platformRun, setHost } from '../../laminar_generated/program.js';

declare const process: {
    stdout: { write(text: string): void };
    stderr: { write(text: string): void };
    exitCode: number;
};

setHost({ stdout: (text) => process.stdout.write(text) });
try {
    process.exitCode = await platformRun();
} catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 70;
}
