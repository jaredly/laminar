// Hosted operation implementations for the async ts-node adapter. Checked errors cross the
// boundary as the generated runtime's LaminarThrow value, never as a foreign status code.
import { LaminarThrow } from '../../laminar_generated/program.js';

declare const process: {
    argv: readonly string[];
    stdout: { write(text: string): void };
};

/** `Console.line :: (String) ={OutputError, !Stdout}> ()` */
export function consoleLine(text: string): null {
    if (process.argv.includes('--fail-output'))
        throw new LaminarThrow({ tag: 'OutputFailed', items: [] });
    process.stdout.write(`${text}\n`);
    return null;
}
