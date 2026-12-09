// Host-owned startup for the ts-node adapter: the host, not Laminar, owns process startup and
// the exit-status policy, exactly as the C and Go hosts own their `main`.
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
    process.exitCode = 70; // an uncaught trap or panic
}
