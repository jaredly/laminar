// Hosted operation implementations for the ts-node adapter. The generated program imports
// these exports directly; a checked error is thrown as the generated runtime's LaminarThrow.
import { LaminarThrow } from '../../laminar_generated/program.js';

// The adapter build has no Node type declarations, so describe just what is used.
declare const process: {
    stdout: { write(text: string): void };
    getBuiltinModule(name: 'node:fs'): {
        readFileSync(path: string): Uint8Array;
        writeFileSync(path: string, text: string): void;
    };
};
const { readFileSync, writeFileSync } = process.getBuiltinModule('node:fs');

/** `Console.line :: (String) ={OutputError, !Stdout}> ()` */
export function consoleLine(text: string): null {
    process.stdout.write(`${text}\n`);
    return null;
}

const raise = (tag: string, text: string): never => {
    throw new LaminarThrow({ tag, items: [text] });
};

/**
 * `Fs.readFile :: (String) ={Error, !Read}> String`. `NotFound` carries the path; `Unreadable`
 * carries the reason (a directory, a permission failure or content that is not valid UTF-8).
 */
export function fsReadFile(path: string): string {
    let bytes: Uint8Array;
    try {
        bytes = readFileSync(path);
    } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === 'ENOENT') return raise('NotFound', path);
        return raise('Unreadable', code ?? 'read failed');
    }
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return raise('Unreadable', 'content is not valid UTF-8');
    }
}

/** `Privileged.writeFile :: (String, String) ={Error, !Write}> ()`: bound, never exposed. */
export function privilegedWriteFile(path: string, text: string): null {
    try {
        writeFileSync(path, text);
    } catch (error) {
        return raise('WriteFailed', (error as { code?: string }).code ?? 'write failed');
    }
    return null;
}
