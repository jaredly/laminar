// Hosted operation implementations for the ts-node adapter. The generated program imports
// these exports directly; a checked error is thrown as the generated runtime's LaminarThrow.
import { LaminarThrow } from '../../laminar_generated/program.js';
import { LmEnvDescribeArg0, LmEnvLookupResult } from '../../laminar_generated/bindings.js';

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

/**
 * `Env.lookup :: (String) ={!Read}> [Found(String), Missing]`. A union is an object tagged by case
 * name: `{ tag: 'Found', items: [text] }` or `{ tag: 'Missing' }`. Build it with the generated
 * constructors, `LmEnvLookupResult.Found(text)` and `LmEnvLookupResult.Missing()`, which keep the
 * shape exact (a case without data has no `items`). A union result is ordinary data: unlike the
 * checked error of `envGet` it is returned, never thrown. This operation has no checked error, so
 * every unusable name is `Missing`.
 */
export function envLookup(name: string): LmEnvLookupResult {
    if (name === '' || name.includes('=') || name.includes('\0'))
        return LmEnvLookupResult.Missing();
    const value = process.env[name];
    return value === undefined ? LmEnvLookupResult.Missing() : LmEnvLookupResult.Found(value);
}

/**
 * `Env.describe :: ([Found(String), Missing]) ={!Read}> String`. Inspect a union by switching on
 * `tag`: TypeScript narrows `items` to the case's positional payload tuple. Predicates are also
 * generated (`LmEnvDescribeArg0__is.Found(value)`).
 */
export function envDescribe(value: LmEnvDescribeArg0): string {
    switch (value.tag) {
        case 'Found':
            return `Found(${value.items[0]})`;
        case 'Missing':
            return 'Missing';
    }
}
