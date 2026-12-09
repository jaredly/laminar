// Hosted operation implementations for the ts-node adapter. The generated program imports
// these exports directly; a checked error is thrown as the generated runtime's LaminarThrow.

declare const process: { stdout: { write(text: string): void } };

/** `Console.line :: (String) ={OutputError, !Stdout}> ()` */
export function line(text: string): null {
    process.stdout.write(`${text}\n`);
    return null;
}
