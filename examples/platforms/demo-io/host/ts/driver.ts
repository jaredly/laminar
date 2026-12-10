// Host-owned startup for the ts-node adapter: the host, not Laminar, owns process startup and
// the exit-status policy, exactly as the C and Go hosts own their `main`.
import { platformRun } from '../../laminar_generated/program.js';

declare const process: {
    stderr: { write(text: string): void };
    exitCode: number;
};

try {
    process.exitCode = platformRun();
} catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 70; // an uncaught trap or panic
}
