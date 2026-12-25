// Hosted operation implementations for the ts-node adapter. The generated program imports
// these exports directly; a checked error is thrown as the generated runtime's LaminarThrow.
import { LaminarThrow } from '../../laminar_generated/program.js';

declare const process: {
    stdout: { write(text: string): void };
    env: Record<string, string | undefined>;
};

/** `Console.line :: (String) ={OutputError, !Stdout}> ()` */
export function consoleLine(text: string): null {
    process.stdout.write(`${text}\n`);
    return null;
}

let randomState = 2463534242;

/** `Random.nextU32 :: () ={!Draw}> U32`: deterministic xorshift32; a U32 is a JS number. */
export function randomNextU32(): number {
    let x = randomState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    randomState = x >>> 0;
    return randomState;
}

/** A checked `Env.Error`: the case name is the tag, the payload fields are `items`. */
const raise = (tag: 'Invalid' | 'NotFound', text: string): never => {
    throw new LaminarThrow({ tag, items: [text] });
};

/**
 * `Env.get :: (String) ={Error, !Read}> String`. Node decodes the environment as UTF-8 before the
 * host sees it, so unlike the C and Go adapters it cannot report an undecodable value.
 */
export function envGet(name: string): string {
    if (name === '') return raise('Invalid', 'name must not be empty');
    if (name.includes('=') || name.includes('\0'))
        return raise('Invalid', 'name must not contain = or NUL');
    const value = process.env[name];
    if (value === undefined) return raise('NotFound', name);
    return value;
}
