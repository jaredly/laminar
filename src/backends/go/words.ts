/** The Go helper of each unsigned word operation: see `backend/words.ts`. */
import { wordBits } from '../../backend/words.ts';
import type { WordStorage } from '../../scalars.ts';
import type { Statement } from './syntax.ts';

export type WordHelper = { signature: string; body: Statement[] };

export function goWordHelper(kind: WordStorage, op: string, name: string): WordHelper {
    const width = wordBits[kind],
        type = `uint${width}`;
    const define = (parameters: string, body: Statement[]): WordHelper => ({
        signature: `func ${name}(${parameters}) ${type}`,
        body,
    });
    const two = `a ${type}, b ${type}`,
        counted = `a ${type}, count int64`;
    const binary = (spelled: string) => define(two, [`return a ${spelled} b`]);
    // Go panics on a zero divisor and a negative shift count itself, and gives 0 for a
    // shift of the width or more.
    const shifting = (spelled: string) => define(counted, [`return a ${spelled} count`]);
    // The width divides 2^64, so the low bits of a negative count are its floored modulus.
    const rotating = (there: string, back: string) =>
        define(counted, [
            `n := uint(count) & ${width - 1}`,
            `return a ${there} n | a ${back} (${width} - n)`,
        ]);
    const helpers: Record<string, () => WordHelper> = {
        add: () => binary('+'),
        sub: () => binary('-'),
        mul: () => binary('*'),
        div: () => binary('/'),
        rem: () => binary('%'),
        neg: () => define(`a ${type}`, ['return -a']),
        and: () => binary('&'),
        or: () => binary('|'),
        xor: () => binary('^'),
        not: () => define(`a ${type}`, ['return ^a']),
        shl: () => shifting('<<'),
        shr: () => shifting('>>'),
        rotl: () => rotating('<<', '>>'),
        rotr: () => rotating('>>', '<<'),
    };
    return helpers[op]!();
}
