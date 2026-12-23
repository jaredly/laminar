/**
 * Owned lenses on the linear backend: `give`, `mut ~` parameters, closures that capture a
 * lens, and what ends them. No pure-mode program has any, so these run dual-mode programs
 * that read nothing shared; backend/linear-owned-lens-programs.ts says how. Each must give
 * what the reference evaluator gives, and the output says when each lens ended. The snapshots
 * are documentation, so review a change to them by reading it.
 */
import { describe, expect, it } from 'bun:test';
import { runJs } from '../src/backends/js/emit.ts';
import { checkSource, compileLinear } from './backend/checked-source.ts';
import type { LinearProgram } from '../src/linear-ir/linear-ir.ts';
import { printLinearProgram } from '../src/linear-ir/print-linear.ts';
import { normalize } from './backend/backends.ts';
import {
    linearOwnedLensProgram,
    linearOwnedLensSamples,
    lowerOwned,
} from './backend/linear-owned-lens-programs.ts';
import { referenceRun } from './backend/reference-run.ts';
import { internalOutputBindings } from './backend/internal-output.ts';
import { definitionDisplayName } from '../src/runtime/fingerprint.ts';

/** Runs lowered IR, and holds it to the reference's result and output, which it returns. */
function differential(program: LinearProgram, source: string): string {
    let output = '';
    const result = runJs(program, { stdout: (text) => (output += text) });
    const reference = referenceRun(
        checkSource(source, { serviceBindings: internalOutputBindings(true) }),
    );
    expect(output).toBe(reference.output);
    expect(normalize(result)).toEqual(normalize(reference.result));
    return output;
}

describe('the owned-lens fixtures', () => {
    for (const sample of linearOwnedLensSamples)
        it(sample.name, () => {
            expect(differential(lowerOwned(sample.source), sample.source)).toBe(sample.output);
        });
});

describe('random programs over owned lenses', () => {
    it('agree with the reference on 200 seeds', () => {
        for (let seed = 0; seed < 200; seed++) {
            const source = linearOwnedLensProgram(seed);
            differential(lowerOwned(source), source);
        }
    }, 60_000);
});

const header = `// laminar: dual
fn connection(mut n) ~{
    lens fd <- n
    try {print("close \${dup(~fd)}")} catch {_ -> ()}
}
fn peek(mut ~conn) { dup(~conn) }
fn end(own ~c) { () }
`;

/** Printed IR. Each program is shown without the three functions of the header above. */
const programs: Record<string, string> = {
    'a lens that never moves ends with its scope': `{
    let c = ~connection(1)
    peek(~c)
}`,
    'a lens moved into a function, which ends it': `{
    let c = ~connection(2)
    c := dup(~c) + 10
    end(~c)
}`,
    'a closure takes the lens, and so must be called': `{
    let c = ~connection(3)
    let mut task = fn () {end(~c)}
    task()
}`,
    'a closure that only borrows its capture still ends it': `{
    let c = ~connection(4)
    let mut task = fn () {peek(~c)}
    task()
}`,
    'a closure that captures a closure that must be called': `{
    let c = ~connection(5)
    let mut outer = fn () {
        let mut inner = fn () {end(~c)}
        inner()
    }
    outer()
}`,
    'two lenses in one closure end in turn': `{
    let a = ~connection(1)
    let b = ~connection(2)
    let mut task = fn () {
        let _ = peek(~a)
        peek(~b)
    }
    task()
}`,
    'an owned parameter lent out again as the result': `fn wrap(own ~c) ~c
{
    let c = ~connection(6)
    let again = ~wrap(~c)
    end(~again)
}`,
    'a closure that keeps an owned parameter after its function returns': `fn make(own ~c) {
    fn () {end(~c)}
}
{
    let mut task = make(~connection(7))
    task()
}`,
    'a lens that one branch moves ends on both': `fn go(mut flag) {
    let a = ~connection(1)
    match flag {
        true -> end(~a)
        false -> ()
    }
}
(go(true), go(false))`,
    'a producer built on another': `fn again(mut n) ~connection(n + 1)
{
    end(~again(1))
}`,
    'a producer whose cleanup ends another lens': `fn two(mut n) ~{
    let inner = ~connection(dup(~n) + 1)
    inner
}
{
    let c = ~two(1)
    end(~c)
}`,
    'a lambda with an owned parameter': `{
    let mut f = fn (own ~x) {end(~x)}
    f(~connection(8))
}`,
};

describe('printed linear IR of owned lenses', () => {
    for (const [name, body] of Object.entries(programs))
        it(name, () => {
            const source = header + body;
            const program = lowerOwned(source);
            const shown = {
                ...program,
                functions: program.functions.filter(
                    (f) => !['connection', 'peek', 'end'].includes(definitionDisplayName(f.name)),
                ),
            };
            expect(`\n${body}\n---\n${printLinearProgram(shown)}\n`).toMatchSnapshot();
            differential(program, source);
        });
});

it('is still rejected from source, as all of dual mode is', () => {
    expect(() =>
        compileLinear(`${header}end(~connection(1))`, {
            serviceBindings: internalOutputBindings(true),
        }),
    ).toThrow('does not support dual mode');
});

it('cannot be written in pure mode', () => {
    for (const [source, code] of [
        ['fn end(mut ~c) { () }\n1', 'dual-only'],
        [
            'fn fresh() ~{lens v <- 2\n    v}\n{\n    let c = ~fresh()\n    let f = fn () { dup(~c) }\n    f()\n}',
            'borrowed-capture',
        ],
    ] as const) {
        let thrown: { code?: string } | undefined;
        try {
            checkSource(source);
        } catch (error) {
            thrown = error as { code?: string };
        }
        expect(thrown?.code).toBe(code);
    }
});
