/**
 * Handlers and cleanups are user code, and may themselves use `try`. None of them may run while
 * the generated module's `error` global still holds the error being handled or unwound: a `try`
 * inside would take it for its own. A catch-all arm then gives a wrong answer silently, and a
 * narrower one stops with trap 2. The reference evaluator is the oracle.
 */
import { describe, expect, it } from 'bun:test';
import { normalize } from '../backend/backends.ts';
import { checkedEntry, returned } from '../backend/checked-entry.ts';
import { checkSource, compileWasmSource } from '../backend/checked-source.ts';
import { referenceRun } from '../backend/reference-run.ts';
import { runWasm } from '@/src/backends/wasm/run.ts';

const prelude = `// laminar: dual
fn safe(n) { try { if n > 100 { throw Small(n) } else { "fine" } } catch { _ -> "WRONG" } }
fn narrow(n) { try { if n > 100 { throw Small(n) } else { () } } catch { Small(_) -> () } }
fn boom(now) { if now { throw Worse(9) } else { () } }
fn say(text) { try { print(text) } catch { IoError(_) -> () } }
fn conn(mut n) ~{
    lens fd <- n
    narrow(1)
}
fn loud(mut n) ~{
    lens fd <- n
    say(safe(1))
}
`;

const cases: [name: string, source: string, expected: unknown, output?: string][] = [
    [
        'a try reached from a handler',
        '{ try { if true { throw Worse(9) } else { "none" } } catch { Worse(_) -> safe(1) } }',
        'fine',
    ],
    [
        'a try written in a handler',
        `{ try { if true { throw Worse(9) } else { 0 } } catch {
    Worse(n) -> try { if n > 100 { throw Small(1) } else { n } } catch { _ -> -1 }
} }`,
        9,
    ],
    [
        'a try in a cleanup unwound by a throw',
        `{ try {
    let l = ~conn("c")
    if true { throw Worse(9) } else { () }
} catch { Worse(_) -> () } }`,
        null,
    ],
    [
        'a try in a cleanup unwound by a failed call',
        `{ try {
    let l = ~conn("c")
    boom(true)
} catch { Worse(_) -> () } }`,
        null,
    ],
    [
        'a catch-all try in a cleanup unwound by a throw',
        `{ try {
    let l = ~loud("c")
    if true { throw Worse(9) } else { 0 }
} catch { Worse(n) -> n } }`,
        9,
        'fine\n',
    ],
    [
        'a catch-all try in a cleanup unwound by a failed call',
        `{ try {
    let l = ~loud("c")
    boom(true)
    0
} catch { Worse(n) -> n } }`,
        9,
        'fine\n',
    ],
];

describe('user code run while an error is handled or unwound', () => {
    for (const [name, body, expected, output = ''] of cases)
        it(name, () => {
            const source = checkedEntry(prelude + body);
            const reference = referenceRun(checkSource(source));
            expect(normalize(reference.result)).toEqual(returned(expected));
            expect(reference.output).toBe(output);
            const wasm = runWasm(compileWasmSource(source).bytes);
            expect(wasm.results).toEqual([returned(expected)]);
            expect(wasm.output).toBe(output);
        });
});

describe('an uncaught error whose cleanup contains a try', () => {
    for (const [name, raise] of [
        ['throw', 'if true { throw Worse(9) } else { () }'],
        ['failed call', 'boom(true)'],
    ])
        it(`runs the cleanup, then traps with code 4 (${name})`, () => {
            const compiled = compileWasmSource(
                `${prelude}{\n    let l = ~loud("c")\n    ${raise}\n}`,
                {
                    typeErrors: 'defer',
                },
            );
            const written: string[] = [];
            expect(() => runWasm(compiled.bytes, { stdout: (text) => written.push(text) })).toThrow(
                /Laminar trap 4/,
            );
            expect(written.join('')).toBe('fine\n');
        });
});
