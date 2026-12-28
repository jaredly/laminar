declare const process: { stdout: { write(text: string): void } };

/** `Console.print :: (String) -> ()` */
export function consolePrint(text: string): null {
    process.stdout.write(`${text}\n`);
    return null;
}
