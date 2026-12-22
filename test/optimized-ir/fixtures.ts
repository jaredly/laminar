import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const example = (name: string) =>
    readFileSync(join(import.meta.dir, '../../examples', name), 'utf8');
const plain = example('pure/1-plain-fns.lm');
const lens = example('pure/2-little-lens.lm');

export const witnesses = [
    { name: 'plain', source: plain, result: [25, 15] },
    { name: 'lens', source: lens, result: 4 },
    {
        name: 'plain-renamed',
        source: plain.replace(/\b(add5|width|fib|x|n)\b/g, (name) => `renamed_${name}`),
        result: [25, 15],
    },
    {
        name: 'lens-renamed',
        source: lens.replace(/\b(inc|x)\b/g, (name) => `renamed_${name}`),
        result: 4,
    },
    { name: 'generic', source: example('generic.lm'), result: [42, true] },
];

/** Program body only: imports/runtime assembly are verified separately. These are
 * observations, never a transform or a universal optimization budget. */
export function programMetrics(code: string) {
    const count = (pattern: RegExp) => [...code.matchAll(pattern)].length;
    return {
        lines: code.trimEnd().split('\n').length,
        locals: count(/\b(?:const|let)\s+[A-Za-z_$]/g),
        iifes: count(/\}\)\(\)/g),
        casts: count(/\bas\s+/g),
        arrows: count(/=>/g),
    };
}
