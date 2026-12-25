// Hosted operation implementations for the ts-node adapter. The generated program imports
// these exports directly; a checked error is thrown as the generated runtime's LaminarThrow,
// so no foreign ABI or error code is involved.
import { LaminarThrow } from '../../laminar_generated/program.js';

declare const process: {
    argv: readonly string[];
    stdout: { write(text: string): void };
};

/** `Console.line :: (String) ={OutputError, !Stdout}> ()` */
export function consoleLine(text: string): null {
    const failOutput = process.argv.includes('--fail-output');
    if (failOutput) throw new LaminarThrow({ tag: 'OutputFailed', items: [] });
    process.stdout.write(`${text}\n`);
    return null;
}
