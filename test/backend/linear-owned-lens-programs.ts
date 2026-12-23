/**
 * Owned lenses (`own ~x`) require dual syntax. Linear lowering accepts them when there are no
 * shared reads or read-only lenses, so the fixtures use owned parameters and copy repeated reads explicitly.
 */
import { checkSource } from '@/src/compiler.ts';
import { lowerLinearProgram } from '@/src/linear-ir/lower-linear.ts';
import type { LinearProgram } from '@/src/linear-ir/linear-ir.ts';
import { verifyLinearProgram } from '@/src/linear-ir/verify-linear.ts';
import { ownedLensProgram } from './owned-lens-programs.ts';
import { ownedLensSamples } from './owned-lens-samples.ts';
import { legacySelection } from '../platforms/legacy-host.ts';

/** Check and lower a program that has owned lenses and no shared reads, and verify it. */
export function lowerOwned(source: string): LinearProgram {
    const program = lowerLinearProgram(
        checkSource(source, { platformSelection: legacySelection() }),
    );
    verifyLinearProgram(program);
    return program;
}

/** Each must be found, so that a change to a fixture cannot leave a rewrite doing nothing. */
const rewrite = (source: string, changes: [from: string, to: string][]): string =>
    changes.reduce((text, [from, to]) => {
        if (!text.includes(from)) throw Error(`A fixture no longer contains ${from}`);
        return text.replaceAll(from, to);
    }, source);

/** Makes each plain parameter of a function declared at the start of a line `mut`. */
const ownedParameters = (source: string): string =>
    source.replace(/^fn (\w+)\(([^()]*)\)/gm, (_, name: string, parameters: string) => {
        const all = parameters
            .split(',')
            .map((p) => p.trim())
            .filter(Boolean)
            .map((p) => (/^(mut |own |~)/.test(p) ? p : `mut ${p}`));
        return `fn ${name}(${all.join(', ')})`;
    });

/** What one sample needs besides. */
const special: Record<string, [string, string][]> = {
    'a lens over a pair moves whole': [
        ['(n, n + 1)', '(dup(~n), n + 1)'],
        ['match p {(a, b)', 'match ~p {(a, b)'],
    ],
    'each pass of a recursion has its own lens': [
        ['if n == 0', 'if dup(~n) == 0'],
        ['connection(n))', 'connection(dup(~n)))'],
    ],
    'a recursive holder ends it once': [['if n == 0', 'if dup(~n) == 0']],
};

/** The shared ordering fixtures, whose expected output says when each lens ended. */
export const linearOwnedLensSamples = ownedLensSamples.map(({ name, source, output }) => {
    let text = ownedParameters(source);
    // Reading an owned value moves it, so what a string only shows is copied.
    text = text.replace(/\$\{(label|v|a|b)\}/g, '${dup(~$1)}');
    return { name, output, source: rewrite(text, special[name] ?? []) };
});

/** A random program over owned lenses, which `ownedLensProgram` describes. */
export function linearOwnedLensProgram(seed: number): string {
    // Its line is printed from a parameter, which it may then move.
    const source = ownedLensProgram(seed).replace(
        'fn recordOutput(text)',
        'fn recordOutput(mut text)',
    );
    return source.replace(
        'fn drain(n, own ~c) { if n == 0',
        'fn drain(mut n, own ~c) { if dup(~n) == 0',
    );
}
